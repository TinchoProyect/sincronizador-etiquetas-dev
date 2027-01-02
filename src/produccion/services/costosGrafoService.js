'use strict';

/**
 * Motor Unificado de Costos y Precios sobre el Grafo Completo LAMDA (Etapa 2)
 * ---------------------------------------------------------------------------
 * Modela determinísticamente en memoria (Snapshot -> Subgrafo Impactado -> Simulación -> Aplicación)
 * las 7 capas del circuito real de costos:
 *   LDN 1 (Bulto Cerrado Directo)
 *   -> LDN 4 (Tostaderos / UP Simple)
 *   -> LDN 3 (Mixes & Pre-Mezclas FORMULA_INTERNA -> Puentes Elaborados)
 *   -> LDN 5 (Barritas UNIDADES_POR_TANDA)
 *   -> LDN 6 (Granolas Doble Mezcla + Merma Horno + Post-Horno)
 *   -> LDN 2 (Fraccionados Mono/Mix/Elaborado + Packs Multi-Unidad)
 *   -> LDN 8 (Combos Compuestos)
 *   -> Listas Comerciales B2B (public.bunker_lista_articulos)
 *   -> Canal Nodos Escalón 1 (nodos_articulos_catalogo) y Escalón 2 (nodos_ofertas_gestor)
 *
 * Blindajes sellados:
 *  1. Un Bulto LDN 1 compartido por 2+ ingredientes de distinta calidad (p.ej. PRx10 -> #35/#59,
 *     AGRX10Q -> #74/#117) jamás iguala calidades ni propaga a ciegas sin selección explícita.
 *  2. simularCascada es 100% solo lectura; aplicarCascada preserva margen_gestor_pct y recalcula
 *     precio_venta_vecino, ganancia_unitaria_gestor y alerta_cambio_costo = true.
 *  3. Cualquier insumo activo con costo <= $0,00 (p.ej. #156 en HDMCX5 o #183 en CRx5) dispara
 *     alerta_costo_cero y bloquea únicamente su rama sin frenar ni pisar el resto del grafo.
 *  4. Recetas huérfanas sin fila en public.bunker_articulos se omiten limpiamente sin errores.
 */

const defaultPool = require('../config/database');
const historialPreciosService = require('./historialPreciosService');
const { triggerB2BSync } = require('../../actualizaPrecios/b2bAutoSyncTrigger');
const {
    construirTextoBusquedaArticulo,
    construirTextoBusquedaIngrediente
} = require('../../shared/busquedaArticuloHelper');
const {
    construirIndiceClasificacionLdn,
    clasificarArticuloLdn,
    normalizarModoAbastecimiento,
    resolverModoAbastecimientoEfectivo
} = require('../../shared/clasificadorLdnService');
const {
    COLUMNAS_ESTADO_SUSPENSO,
    evaluarEstadoComercialFila,
    resolverCostoBaseKiloVivoParaFila,
    recalcularYPersistirSuspensoBunker
} = require('../../shared/estadoComercialHelper');
const {
    normalizarModalidadOperativaNodo,
    resolverTarifaActivaColaborador,
    calcularCostoUnicoProduccionArticulo,
    calcularPrecioBaseTiendaOpA,
    recalcularOfertaSimbioticaPorcentaje,
    resolverMargenLamdaEfectivoOferta
} = require('./nodosCostosCanonicoService');

const normSku = (s) => String(s || '').trim().toUpperCase();
const round2 = (n) => {
    const val = Number(n) || 0;
    return Math.round((val + Math.sign(val) * 1e-11) * 100) / 100;
};
const round3 = (n) => Number((Number(n) || 0).toFixed(3));
const round4 = (n) => Number((Number(n) || 0).toFixed(4));
const GANANCIA_REAL_MINIMA_DEFAULT = Number.isFinite(Number(process.env.LAMDA_GANANCIA_REAL_MINIMA))
    ? Number(process.env.LAMDA_GANANCIA_REAL_MINIMA)
    : 500;

const COLUMNAS_CRITERIO_COSTO_ING = [
    'costo_fuente_tipo',
    'costo_fuente_detalle',
    'costo_fuente_usuario',
    'costo_fuente_actualizado_en',
    'costo_fuente_revision_dias',
    'costo_fuente_snapshot_json'
];
let _esquemaCriteriosAsegurado = false;

async function asegurarEsquemaCriteriosCostoIngredientes(runner = defaultPool) {
    if (_esquemaCriteriosAsegurado) return true;
    const q = runner || defaultPool;
    await q.query(`
        ALTER TABLE public.ingredientes
            ADD COLUMN IF NOT EXISTS costo_fuente_tipo VARCHAR(32) NOT NULL DEFAULT 'BULTO_PRIMARIO',
            ADD COLUMN IF NOT EXISTS costo_fuente_detalle TEXT,
            ADD COLUMN IF NOT EXISTS costo_fuente_usuario VARCHAR(80),
            ADD COLUMN IF NOT EXISTS costo_fuente_actualizado_en TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS costo_fuente_revision_dias INTEGER,
            ADD COLUMN IF NOT EXISTS costo_fuente_snapshot_json JSONB;
    `);
    _esquemaCriteriosAsegurado = true;
    return true;
}

function calcularGananciaRealB2B({
    precioFinal = 0,
    cBaseKg = 0,
    kilos = 1,
    insumosTotal = 0,
    costoTiempo = 0,
    manoObraActiva = true,
    ivaPct = 21,
    porcentajeIvaArticulo = 21,
    alicuotaIvaCompraReal = null,
    compraTieneCreditoFiscal = true,
    fraccionInformalPeso = 0,
    iibbPct = 4
} = {}) {
    const k = Math.max(0.001, Number(kilos) || 1);
    const cBulto = (Number(cBaseKg || 0) * k) + Number(insumosTotal || 0);
    const cTiempo = manoObraActiva === false ? 0 : Number(costoTiempo || 0);
    const pFinal = Number(precioFinal || 0);
    const ivaVal = Math.max(0, Number(ivaPct ?? 21));
    const ivaCompraVal = (alicuotaIvaCompraReal !== null && alicuotaIvaCompraReal !== undefined && Number.isFinite(Number(alicuotaIvaCompraReal)))
        ? Math.max(0, Number(alicuotaIvaCompraReal))
        : Math.max(0, Number(porcentajeIvaArticulo ?? ivaVal));
    const ivaCoeff = 1 + (ivaVal / 100);
    const precioSinIva = ivaCoeff > 0 ? (pFinal / ivaCoeff) : pFinal;
    const iibb = pFinal * (Number(iibbPct || 4) / 100);
    const gananciaNeta = precioSinIva - cTiempo - cBulto;
    const gananciaSinIibb = gananciaNeta - iibb;
    const ivaVenta = precioSinIva * (ivaVal / 100);
    const fracInformal = Math.min(1, Math.max(0, Number(fraccionInformalPeso || 0)));
    const ivaCompra = (compraTieneCreditoFiscal === false)
        ? 0
        : (cBulto * Math.max(0, 1 - fracInformal) * (ivaCompraVal / 100));
    const diferenciaIvaARendir = Math.max(0, ivaVenta - ivaCompra);
    const gananciaReal = round2(gananciaSinIibb - diferenciaIvaARendir);
    return {
        c_bulto: round2(cBulto),
        c_tiempo: round2(cTiempo),
        precio_sin_iva: round2(precioSinIva),
        iibb: round2(iibb),
        ganancia_neta: round2(gananciaNeta),
        ganancia_sin_iibb: round2(gananciaSinIibb),
        iva_compra_real: round2(ivaCompra),
        compra_tiene_credito_fiscal: compraTieneCreditoFiscal !== false,
        diferencia_iva_a_rendir: round2(diferenciaIvaARendir),
        ganancia_real: gananciaReal
    };
}

function resolverOrigenIngredienteSku(snapshot, skuKey) {
    const k = normSku(skuKey);
    const art = snapshot.artBySku.get(k);
    const rec = snapshot.recetaBySku.get(k);
    if (rec && Array.isArray(rec.items) && rec.items.length > 0 && art?.receta_dormida !== true) {
        const alimento = rec.items.find(it => {
            const meta = snapshot.ingById.get(Number(it.ingrediente_id));
            return !meta || !meta.es_insumo;
        }) || rec.items[0];
        const ingMeta = alimento ? snapshot.ingById.get(Number(alimento.ingrediente_id)) : null;
        return {
            tiene_receta: true,
            ingrediente_id: ingMeta ? Number(ingMeta.id) : (alimento ? Number(alimento.ingrediente_id) : null),
            ingrediente_nombre: ingMeta ? ingMeta.nombre : (alimento?.nombre_ingrediente || null)
        };
    }
    const upAp = snapshot.upByApSku.get(k);
    if (upAp && upAp.ingrediente_espejo_id) {
        const ingEsp = snapshot.ingById.get(Number(upAp.ingrediente_espejo_id));
        if (ingEsp) {
            return {
                tiene_receta: false,
                ingrediente_id: Number(ingEsp.id),
                ingrediente_nombre: ingEsp.nombre
            };
        }
    }
    const cands = snapshot.bultoToMps.get(k);
    if (cands && cands.size > 0) {
        const arr = Array.from(cands.values());
        const prim = arr.find(c => c.es_vinculo_costo_primario) || arr[0];
        if (prim) {
            return {
                tiene_receta: false,
                ingrediente_id: Number(prim.ingrediente_id),
                ingrediente_nombre: prim.nombre
            };
        }
    }
    return {
        tiene_receta: Boolean(rec),
        ingrediente_id: null,
        ingrediente_nombre: null
    };
}

function calcularPrecioB2BLista(listaRow, kilosUnidad, costoBaseKilo, insumosTotal, overrideUsoCostoBase = null, opciones = {}) {
    const ivaArt = opciones.porcentajeIvaArticulo !== undefined && opciones.porcentajeIvaArticulo !== null
        ? Number(opciones.porcentajeIvaArticulo)
        : null;
    // Punto Maestro Único: prioriza porcentaje_iva del artículo maestro y modo COMPLETO
    const ivaPct = ivaArt !== null && Number.isFinite(ivaArt)
        ? ivaArt
        : Number(listaRow.iva ?? 21);
    const cBaseKg = overrideUsoCostoBase !== null
        ? Number(overrideUsoCostoBase)
        : (listaRow.costo_base_sobrescrito !== null && listaRow.costo_base_sobrescrito !== undefined
            ? Number(listaRow.costo_base_sobrescrito)
            : Number(costoBaseKilo || 0));
    const kilos = Math.max(0.001, Number(kilosUnidad) || 1);
    const baseBulto = (cBaseKg * kilos) + Number(insumosTotal || 0);

    if (String(listaRow.modo_calculo || 'AUTOMATIC').trim().toUpperCase() === 'MANUAL') {
        return {
            omitido_manual: true,
            precio_final: round2(listaRow.precio_final),
            cBaseKg,
            ivaPct,
            baseBulto: round2(baseBulto)
        };
    }
    const mo = listaRow.mano_obra_activa === false ? 0 : Number(listaRow.costo_tiempo || 0);
    const margen = Number(listaRow.margen_ganancia || 0);
    // Cobertura fiscal informal opt-in (0 cuando está apagada por defecto)
    let coberturaMonto = 0;
    if (opciones.compraTieneCreditoFiscal === false && opciones.coberturaFiscalInformalActiva === true && baseBulto > 0) {
        const modoCob = String(opciones.coberturaFiscalInformalModo || 'PARIDAD_GANANCIA').toUpperCase();
        if (modoCob === 'TASA_FIJA') {
            coberturaMonto = round2(baseBulto * (Math.max(0, Number(opciones.coberturaFiscalInformalPct || 0)) / 100));
        } else {
            const ivaDec = Math.max(0, ivaPct) / 100;
            const iibbDec = Math.max(0, Number(opciones.iibbPct ?? 4)) / 100;
            const denom = 1 - ivaDec - (iibbDec * (1 + ivaDec));
            const factor = denom > 0.05 ? (ivaDec / denom) : ivaDec;
            coberturaMonto = round2(baseBulto * factor);
        }
    }
    const neto = baseBulto * (1 + (margen / 100)) + coberturaMonto + mo;
    const rawConIva = neto * (1 + (ivaPct / 100));
    const esCanalNodos = String(opciones.canalComercial || '').trim().toUpperCase() === 'NODOS';
    const precioFinal = esCanalNodos ? Math.round(rawConIva) : round2(rawConIva);
    return {
        omitido_manual: false,
        precio_final: precioFinal,
        cBaseKg,
        ivaPct,
        cobertura_fiscal_monto: coberturaMonto,
        baseBulto: round2(baseBulto)
    };
}

function calcularEscalon2OfertaGestor(precioBaseNodoFinal, margenGestorPct, ivaPct = 21, iibbPct = 4) {
    const base = Math.max(0, Number(precioBaseNodoFinal) || 0);
    const margen = Number.isFinite(Number(margenGestorPct)) ? Number(margenGestorPct) : 0;
    const iva = Number.isFinite(Number(ivaPct)) && Number(ivaPct) >= 0 ? Math.min(90, Number(ivaPct)) : 21;
    const iibb = Number.isFinite(Number(iibbPct)) && Number(iibbPct) >= 0 ? Math.min(90, Number(iibbPct)) : 4;
    const precioVentaVecino = base > 0 ? Math.round(base * (1 + margen / 100)) : 0;
    const excedente = Math.max(0, round2(precioVentaVecino - base));
    const factorNeto = Math.max(0.01, (1 / (1 + iva / 100)) - (iibb / 100));
    const gananciaUnitariaGestor = Math.round(excedente * factorNeto);
    const retencionFiscalUnitaria = Math.max(0, round2(excedente - gananciaUnitariaGestor));
    return {
        margen_gestor_pct: round4(margen),
        precio_venta_vecino: precioVentaVecino,
        ganancia_unitaria_gestor: gananciaUnitariaGestor,
        retencion_fiscal_unitaria: retencionFiscalUnitaria
    };
}

/**
 * Carga en memoria un snapshot consistente y determinista del grafo completo de costos LAMDA.
 * 100% solo lectura (no modifica base de datos ni dispara llamadas externas).
 */
async function cargarSnapshotGrafo(runner = defaultPool) {
    const q = runner || defaultPool;
    const colsMetaRes = await q.query(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'bunker_lista_articulos' AND column_name = ANY($1::text[]))
             OR (table_name = 'bunker_articulos' AND column_name IN ('modo_abastecimiento', 'origen_desarme_pack_codigo', 'origen_desarme_unidades'))
             OR (table_name = 'ingredientes' AND column_name = ANY($2::text[]))
           )`,
        [COLUMNAS_ESTADO_SUSPENSO, COLUMNAS_CRITERIO_COSTO_ING]
    );
    const colsSuspSet = new Set(colsMetaRes.rows.filter(r => r.table_name === 'bunker_lista_articulos').map(r => r.column_name));
    const colsCriterioIngSet = new Set(colsMetaRes.rows.filter(r => r.table_name === 'ingredientes').map(r => r.column_name));
    const colsBunkerSet = new Set(colsMetaRes.rows.filter(r => r.table_name === 'bunker_articulos').map(r => r.column_name));
    const tieneColsCriterioIng = COLUMNAS_CRITERIO_COSTO_ING.every(c => colsCriterioIngSet.has(c));
    const colsCriterioIngSelectSql = tieneColsCriterioIng
        ? `COALESCE(costo_fuente_tipo, 'BULTO_PRIMARIO') AS costo_fuente_tipo,
                   costo_fuente_detalle,
                   costo_fuente_usuario,
                   costo_fuente_actualizado_en,
                   costo_fuente_revision_dias,
                   costo_fuente_snapshot_json`
        : `'BULTO_PRIMARIO'::varchar(32) AS costo_fuente_tipo,
                   NULL::text AS costo_fuente_detalle,
                   NULL::varchar(80) AS costo_fuente_usuario,
                   NULL::timestamptz AS costo_fuente_actualizado_en,
                   NULL::integer AS costo_fuente_revision_dias,
                   NULL::jsonb AS costo_fuente_snapshot_json`;
    const tieneModoAbastecimiento = colsBunkerSet.has('modo_abastecimiento');
    const colModoAbastecimientoSql = tieneModoAbastecimiento
        ? `COALESCE(ba.modo_abastecimiento, 'AUTO') AS modo_abastecimiento`
        : `'AUTO'::varchar(24) AS modo_abastecimiento`;
    const tieneColsDesarmePack = colsBunkerSet.has('origen_desarme_pack_codigo') && colsBunkerSet.has('origen_desarme_unidades');
    const colsDesarmePackSql = tieneColsDesarmePack
        ? `NULLIF(BTRIM(COALESCE(ba.origen_desarme_pack_codigo, '')), '') AS origen_desarme_pack_codigo,
                   ba.origen_desarme_unidades`
        : `NULL::varchar(60) AS origen_desarme_pack_codigo,
                   NULL::integer AS origen_desarme_unidades`;
    const tieneColsSusp = COLUMNAS_ESTADO_SUSPENSO.every(c => colsSuspSet.has(c));
    const colsSuspSelectSql = tieneColsSusp
        ? `COALESCE(en_suspenso, false) AS en_suspenso,
                   motivo_suspenso,
                   suspenso_desde,
                   COALESCE(exencion_margen_activa, false) AS exencion_margen_activa,
                   exencion_margen_motivo,
                   exencion_margen_usuario,
                   exencion_margen_fecha,
                   exencion_margen_costo_base_ref,
                   updated_at`
        : `false AS en_suspenso,
                   NULL::varchar AS motivo_suspenso,
                   NULL::timestamptz AS suspenso_desde,
                   false AS exencion_margen_activa,
                   NULL::text AS exencion_margen_motivo,
                   NULL::varchar AS exencion_margen_usuario,
                   NULL::timestamptz AS exencion_margen_fecha,
                   NULL::numeric AS exencion_margen_costo_base_ref,
                   updated_at`;

    const [
        ingRes,
        ibaRes,
        compRes,
        upRes,
        artRes,
        tarifasRes,
        recRes,
        riRes,
        listasRes,
        laRes,
        liRes,
        catRes,
        ofeRes,
        combRes,
        metricasMoRes,
        colabTarifasRes,
        reglasIncRes,
        cfgCanalRes,
        nodosMaestroRes,
        stockRes
    ] = await Promise.all([
        q.query(`
            SELECT id, codigo, nombre, articulo_vinculado_numero,
                   COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron,
                   COALESCE(es_insumo, false) AS es_insumo,
                   COALESCE(activo, true) AS activo,
                   COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                   COALESCE(habilitado_solicitud_nodos, true) AS habilitado_solicitud_nodos,
                   COALESCE(NULLIF(receta_base_kg, 0), 1)::numeric(12,4) AS receta_base_kg,
                   alicuota_iva_venta,
                   alicuota_iva_compra_real,
                   COALESCE(compra_tiene_credito_fiscal, true) AS compra_tiene_credito_fiscal,
                   COALESCE(estado_fiscal_compra, 'SIN_VALIDAR') AS estado_fiscal_compra,
                   COALESCE(cobertura_fiscal_informal_activa, false) AS cobertura_fiscal_informal_activa,
                   COALESCE(cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA') AS cobertura_fiscal_informal_modo,
                   cobertura_fiscal_informal_pct,
                   ${colsCriterioIngSelectSql}
            FROM public.ingredientes
            ORDER BY id ASC
        `),
        q.query(`
            SELECT ingrediente_id, bunker_articulo_id, COALESCE(es_vinculo_costo_primario, false) AS es_vinculo_costo_primario
            FROM public.ingrediente_bunker_articulos
            ORDER BY ingrediente_id ASC, bunker_articulo_id ASC
        `),
        q.query(`
            SELECT mix_id, ingrediente_id, COALESCE(cantidad, 0)::numeric(14,4) AS cantidad
            FROM public.ingrediente_composicion
            ORDER BY mix_id ASC, id ASC
        `),
        q.query(`
            SELECT id, articulo_produccion_codigo, articulo_kilo_codigo,
                   COALESCE(multiplicador_ingredientes, 1)::numeric(12,4) AS multiplicador_ingredientes,
                   ingredientes_custom,
                   linea_negocio, modo_rendimiento,
                   peso_unitario_salida_kg, unidades_por_tanda_default,
                   articulo_premezcla_codigo, ingrediente_espejo_id,
                   tarifa_maquila_default, unidad_tarifa_maquila,
                   merma_default_pct, insumos_fase_externa_json
            FROM public.articulos_produccion_externa_relacion
            ORDER BY id ASC
        `),
        q.query(`
            SELECT ba.articulo_id, ba.descripcion, ba.descripcion_generada,
                   COALESCE(NULLIF(ba.kilos_unidad, 0), 1)::numeric(12,4) AS kilos_unidad,
                   COALESCE(ba.costo_base, 0)::numeric(14,2) AS costo_base,
                   COALESCE(ba.porcentaje_iva, 21)::numeric(6,2) AS porcentaje_iva,
                   ba.alicuota_iva_compra_real,
                   COALESCE(ba.compra_tiene_credito_fiscal, true) AS compra_tiene_credito_fiscal,
                   COALESCE(ba.estado_fiscal_compra, 'SIN_VALIDAR') AS estado_fiscal_compra,
                   COALESCE(ba.cobertura_fiscal_informal_activa, false) AS cobertura_fiscal_informal_activa,
                   COALESCE(ba.cobertura_fiscal_informal_modo, 'PARIDAD_GANANCIA') AS cobertura_fiscal_informal_modo,
                   ba.cobertura_fiscal_informal_pct,
                   COALESCE(ba.es_pack, false) AS es_pack,
                   COALESCE(ba.pack_unidades, 1) AS pack_unidades,
                   ba.pack_hijo_codigo,
                   ${colsDesarmePackSql},
                   COALESCE(ba.es_combo, false) AS es_combo,
                   ba.firma_combo,
                   ba.familia_id,
                   ba.rubro,
                   ba.sub_rubro,
                   bf.nombre AS familia_nombre,
                   bf.abreviatura AS familia_abreviatura,
                   d_princ.abreviatura AS articulo_principal_abreviatura,
                   ba.minutos_mano_obra,
                   ba.tarifa_colaborador_id,
                   COALESCE(ba.no_producido_por_lambda, false) AS no_producido_por_lambda,
                   ${colModoAbastecimientoSql},
                   ba.propiedades_dinamicas,
                   ba.updated_at
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
            LEFT JOIN (
                SELECT DISTINCT ON (LOWER(BTRIM(d.termino)))
                       LOWER(BTRIM(d.termino)) AS termino_norm,
                       d.abreviatura
                FROM public.bunker_diccionario d
                WHERE d.categoria = 'articulo_principal'
                  AND COALESCE(BTRIM(d.abreviatura), '') <> ''
                ORDER BY LOWER(BTRIM(d.termino)), d.id ASC
            ) d_princ ON d_princ.termino_norm = LOWER(BTRIM(COALESCE(ba.propiedades_dinamicas->>'articulo_principal', ba.descripcion, '')))
            ORDER BY ba.articulo_id ASC
        `),
        q.query(`
            SELECT id, usuario_id, COALESCE(valor_hora, 7000)::numeric(12,2) AS valor_hora,
                   COALESCE(activo, true) AS activo, fecha_desde
            FROM public.colaboradores_tarifas
            ORDER BY id ASC
        `),
        q.query(`
            SELECT DISTINCT ON (UPPER(BTRIM(articulo_numero)))
                   id, articulo_numero, articulo_sugerido_numero, fecha_creacion
            FROM public.recetas
            ORDER BY UPPER(BTRIM(articulo_numero)), fecha_creacion DESC NULLS LAST, id DESC
        `),
        q.query(`
            SELECT receta_id, ingrediente_id, nombre_ingrediente, unidad_medida,
                   COALESCE(cantidad, 0)::numeric(14,4) AS cantidad,
                   COALESCE(fase_produccion, 'interna') AS fase_produccion
            FROM public.receta_ingredientes
            ORDER BY id ASC
        `),
        q.query(`
            SELECT id, nombre, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial, COALESCE(activa, true) AS activa
            FROM public.bunker_listas_precios
            ORDER BY id ASC
        `),
        q.query(`
            SELECT id, lista_id, articulo_numero,
                   COALESCE(margen_ganancia, 0) AS margen_ganancia,
                   costo_base_sobrescrito,
                   COALESCE(costo_tiempo, 0) AS costo_tiempo,
                   COALESCE(iva, 21) AS iva,
                   COALESCE(precio_final, 0) AS precio_final,
                   COALESCE(modo_calculo, 'AUTOMATIC') AS modo_calculo,
                   COALESCE(modo_iva, 'COMPLETO') AS modo_iva,
                   COALESCE(es_patron, false) AS es_patron,
                   COALESCE(disponible, false) AS disponible,
                   COALESCE(mano_obra_activa, true) AS mano_obra_activa,
                   ${colsSuspSelectSql}
            FROM public.bunker_lista_articulos
            ORDER BY id ASC
        `),
        q.query(`
            SELECT lista_articulo_id, insumo_articulo_numero,
                   COALESCE(cantidad, 0)::numeric(12,4) AS cantidad,
                   COALESCE(incluido, false) AS incluido,
                   COALESCE(costo_unitario_capturado, 0)::numeric(14,2) AS costo_unitario_capturado
            FROM public.bunker_lista_insumos
            ORDER BY id ASC
        `),
        q.query(`
            SELECT id, sku_nodo, nombre_publico, flujo_lamda, origen_tipo,
                   ingrediente_origen_id, articulo_bunker_origen_codigo,
                   COALESCE(NULLIF(kilos_unidad, 0), 0.25)::numeric(12,4) AS kilos_unidad,
                   insumo_envase_id,
                   COALESCE(cantidad_envases_unidad, 1)::numeric(10,2) AS cantidad_envases_unidad,
                   COALESCE(segundos_fraccionamiento, 300)::numeric(10,2) AS segundos_fraccionamiento,
                   tarifa_colaborador_id,
                   COALESCE(valor_hora_aplicado, 7000)::numeric(12,2) AS valor_hora_aplicado,
                   COALESCE(costo_insumo_kg, 0)::numeric(14,2) AS costo_insumo_kg,
                   COALESCE(costo_insumo_fraccion, 0)::numeric(14,2) AS costo_insumo_fraccion,
                   COALESCE(costo_envase_aplicado, 0)::numeric(14,2) AS costo_envase_aplicado,
                   COALESCE(costo_mano_obra_aplicado, 0)::numeric(14,2) AS costo_mano_obra_aplicado,
                   COALESCE(margen_lamda_pct, 22)::numeric(8,2) AS margen_lamda_pct,
                   COALESCE(iva_pct, 21)::numeric(6,2) AS iva_pct,
                   COALESCE(iibb_pct, 4)::numeric(6,2) AS iibb_pct,
                   COALESCE(costo_puro_total, 0)::numeric(14,2) AS costo_puro_total,
                   COALESCE(precio_base_nodo_neto, 0)::numeric(14,2) AS precio_base_nodo_neto,
                   COALESCE(precio_base_nodo_final, 0)::numeric(14,2) AS precio_base_nodo_final,
                   COALESCE(margen_sugerido_gestor_pct, 28)::numeric(8,2) AS margen_sugerido_gestor_pct,
                   COALESCE(modalidad_operativa, 'FRACCIONADO_PLANTA') AS modalidad_operativa,
                   COALESCE(merma_fraccionamiento_pct, 0)::numeric(6,2) AS merma_fraccionamiento_pct,
                   COALESCE(merma_personalizada, false) AS merma_personalizada,
                   COALESCE(costo_etiqueta_aplicado, 0)::numeric(12,2) AS costo_etiqueta_aplicado,
                   COALESCE(segundos_personalizados, false) AS segundos_personalizados,
                   familia_bunker_id,
                   COALESCE(es_combo, false) AS es_combo,
                   firma_combo,
                   COALESCE(modo_precio_combo, 'COSTO_MAS_MARGEN') AS modo_precio_combo,
                   COALESCE(ajuste_comercial_combo_pct, 0)::numeric(8,2) AS ajuste_comercial_combo_pct,
                   COALESCE(cargo_pack_combo, 0)::numeric(14,2) AS cargo_pack_combo,
                   precio_manual_override::numeric(14,2) AS precio_manual_override,
                   COALESCE(activo, true) AS activo
            FROM public.nodos_articulos_catalogo
            WHERE COALESCE(activo, true) = true
            ORDER BY id ASC
        `),
        q.query(`
            SELECT og.id, og.nodo_id, og.articulo_catalogo_id,
                   COALESCE(og.precio_base_nodo_snapshot, 0)::numeric(14,2) AS precio_base_nodo_snapshot,
                   COALESCE(og.margen_gestor_pct, 28)::numeric(10,4) AS margen_gestor_pct,
                   COALESCE(og.precio_venta_vecino, 0)::numeric(14,2) AS precio_venta_vecino,
                   og.precio_venta_vecino_anterior::numeric(14,2) AS precio_venta_vecino_anterior,
                   COALESCE(og.ganancia_unitaria_gestor, 0)::numeric(14,2) AS ganancia_unitaria_gestor,
                   COALESCE(og.publicado_tienda, false) AS publicado_tienda,
                   COALESCE(og.habilitado_lamda, true) AS habilitado_lamda,
                   COALESCE(og.alerta_cambio_costo, false) AS alerta_cambio_costo,
                   og.updated_at,
                   COALESCE(og.modo_fijacion_precio, 'PORCENTAJE') AS modo_fijacion_precio,
                   og.margen_lamda_override_pct::numeric(6,2) AS margen_lamda_override_pct,
                   COALESCE(nm.margen_lamda_default_pct, 25.00)::numeric(6,2) AS margen_lamda_default_pct,
                   COALESCE(nm.margen_gestor_default_pct, 28.00)::numeric(6,2) AS margen_gestor_default_pct,
                   COALESCE(nm.alicuota_iva_margen_pct, 21)::numeric(6,2) AS alicuota_iva_margen_pct,
                   COALESCE(nm.alicuota_iibb_margen_pct, 4)::numeric(6,2) AS alicuota_iibb_margen_pct,
                   nm.lista_precio_bunker_id,
                   nm.nombre_marca,
                   nm.slug
            FROM public.nodos_ofertas_gestor og
            JOIN public.nodos_maestro nm ON nm.id = og.nodo_id
            WHERE COALESCE(nm.activo, true) = true
            ORDER BY og.id ASC
        `),
        q.query(`
            SELECT combo_articulo_id, componente_articulo_id, COALESCE(cantidad, 1)::numeric(12,4) AS cantidad, orden
            FROM public.bunker_combos_componentes
            ORDER BY combo_articulo_id ASC, orden ASC, id ASC
        `),
        q.query(`
            SELECT UPPER(BTRIM(articulo_numero)) AS articulo_key,
                   MIN(articulo_numero) AS articulo_numero,
                   COUNT(*)::int AS mediciones_count,
                   COALESCE(SUM(unidades_producidas), 0)::numeric(12,2) AS unidades_totales,
                   ROUND(
                       COALESCE(
                           SUM(minutos_unitarios_total * COALESCE(NULLIF(unidades_producidas, 0), 1))
                           / NULLIF(SUM(COALESCE(NULLIF(unidades_producidas, 0), 1)), 0),
                           AVG(minutos_unitarios_total)
                       )::numeric,
                       2
                   ) AS minutos_ponderados,
                   MAX(fecha_medicion) AS ultima_medicion
            FROM public.produccion_metricas_articulos
            WHERE minutos_unitarios_total > 0
            GROUP BY UPPER(BTRIM(articulo_numero))
        `).catch(() => ({ rows: [] })),
        q.query(`
            SELECT u.id AS usuario_id,
                   COALESCE(NULLIF(BTRIM(u.nombre_completo), ''), u.usuario) AS nombre,
                   u.usuario,
                   ct.id AS tarifa_id,
                   COALESCE(ct.valor_hora, 0)::numeric(12,2) AS valor_hora
            FROM public.usuarios u
            LEFT JOIN public.colaboradores_tarifas ct ON ct.usuario_id = u.id AND ct.activo = true
            WHERE COALESCE(u.activo, true) = true
            ORDER BY (CASE WHEN COALESCE(ct.valor_hora, 0) > 0 THEN 0 ELSE 1 END) ASC,
                     COALESCE(NULLIF(BTRIM(u.nombre_completo), ''), u.usuario) ASC
        `).catch(() => ({ rows: [] })),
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
        `).catch(() => ({ rows: [] })),
        q.query(`
            SELECT insumo_etiqueta_default_id
            FROM public.nodos_configuracion_canal
            WHERE id = 1
            LIMIT 1
        `).catch(() => ({ rows: [] })),
        q.query(`
            SELECT id, codigo_nodo, slug, nombre_marca,
                   COALESCE(margen_lamda_default_pct, 25.00)::numeric(6,2) AS margen_lamda_default_pct,
                   COALESCE(margen_gestor_default_pct, 28.00)::numeric(6,2) AS margen_gestor_default_pct,
                   COALESCE(alicuota_iva_margen_pct, 21)::numeric(6,2) AS alicuota_iva_margen_pct,
                   COALESCE(alicuota_iibb_margen_pct, 4)::numeric(6,2) AS alicuota_iibb_margen_pct,
                   lista_precio_bunker_id,
                   COALESCE(activo, true) AS activo
            FROM public.nodos_maestro
            WHERE COALESCE(activo, true) = true
            ORDER BY id ASC
        `).catch(() => ({ rows: [] })),
        q.query(`
            SELECT UPPER(BTRIM(articulo_numero)) AS sku_key,
                   COALESCE(stock_consolidado, 0)::numeric(14,2) AS stock_consolidado
            FROM public.stock_real_consolidado
            WHERE articulo_numero IS NOT NULL
        `).catch(() => ({ rows: [] }))
    ]);

    const stockBySku = new Map();
    for (const s of (stockRes?.rows || [])) {
        if (s.sku_key) stockBySku.set(s.sku_key, Number(s.stock_consolidado || 0));
    }

    const ingById = new Map();
    for (const r of ingRes.rows) {
        let snapParsed = null;
        if (r.costo_fuente_snapshot_json && typeof r.costo_fuente_snapshot_json === 'object') {
            snapParsed = r.costo_fuente_snapshot_json;
        } else if (typeof r.costo_fuente_snapshot_json === 'string' && r.costo_fuente_snapshot_json.trim()) {
            try { snapParsed = JSON.parse(r.costo_fuente_snapshot_json); } catch (_) { snapParsed = null; }
        }
        ingById.set(Number(r.id), {
            ...r,
            id: Number(r.id),
            activo: r.activo !== false,
            costo_patron: Number(r.costo_patron || 0),
            receta_base_kg: Number(r.receta_base_kg || 1),
            costo_fuente_tipo: String(r.costo_fuente_tipo || 'BULTO_PRIMARIO').toUpperCase(),
            costo_fuente_detalle: r.costo_fuente_detalle || null,
            costo_fuente_usuario: r.costo_fuente_usuario || null,
            costo_fuente_actualizado_en: r.costo_fuente_actualizado_en || null,
            costo_fuente_revision_dias: r.costo_fuente_revision_dias !== null && r.costo_fuente_revision_dias !== undefined
                ? Number(r.costo_fuente_revision_dias)
                : null,
            costo_fuente_snapshot_json: snapParsed
        });
    }

    const mixesById = new Map();
    for (const c of compRes.rows) {
        const mId = Number(c.mix_id);
        if (!mixesById.has(mId)) mixesById.set(mId, []);
        mixesById.get(mId).push({
            ingrediente_id: Number(c.ingrediente_id),
            cantidad: Number(c.cantidad || 0)
        });
    }

    const tarifaHoraById = new Map();
    const tarifaMetaById = new Map();
    const tarifaActivaPorUsuarioId = new Map();
    const tarifaHoraByUsuarioId = new Map();
    const tarifaIdByUsuarioId = new Map();
    let tarifaDefaultId = null;
    for (const t of tarifasRes.rows) {
        const tid = Number(t.id);
        const uid = t.usuario_id ? Number(t.usuario_id) : null;
        const vh = Number(t.valor_hora || 7000);
        const act = Boolean(t.activo);
        tarifaHoraById.set(tid, vh);
        tarifaMetaById.set(tid, { id: tid, usuario_id: uid, valor_hora: vh, activo: act, fecha_desde: t.fecha_desde || null });
        if (act && uid) {
            const prev = tarifaActivaPorUsuarioId.get(uid);
            if (!prev || tid > prev.id) {
                tarifaActivaPorUsuarioId.set(uid, { id: tid, usuario_id: uid, valor_hora: vh, activo: true });
            }
            if (!tarifaDefaultId) tarifaDefaultId = tid;
        }
    }
    let tarifaDefaultHora = 7000;
    let foundDefaultTarifa = false;
    for (const ct of (colabTarifasRes?.rows || [])) {
        const uid = Number(ct.usuario_id);
        const vh = Number(ct.valor_hora || 0);
        if (uid && vh > 0) {
            tarifaHoraByUsuarioId.set(uid, vh);
            if (ct.tarifa_id) tarifaIdByUsuarioId.set(uid, Number(ct.tarifa_id));
            if (!foundDefaultTarifa) {
                tarifaDefaultHora = vh;
                foundDefaultTarifa = true;
            }
        }
    }
    if (!foundDefaultTarifa && tarifaHoraById.size > 0) {
        for (const v of tarifaHoraById.values()) {
            if (v > 0) {
                tarifaDefaultHora = v;
                break;
            }
        }
    }
    const metricasMoBySku = new Map();
    for (const m of (metricasMoRes?.rows || [])) {
        const keyM = normSku(m.articulo_key || m.articulo_numero);
        if (!keyM) continue;
        metricasMoBySku.set(keyM, {
            articulo_numero: m.articulo_numero,
            mediciones_count: Number(m.mediciones_count || 0),
            unidades_totales: Number(m.unidades_totales || 0),
            minutos_ponderados: Number(m.minutos_ponderados || 0),
            ultima_medicion: m.ultima_medicion || null
        });
    }

    const artBySku = new Map();
    for (const a of artRes.rows) {
        const key = normSku(a.articulo_id);
        artBySku.set(key, {
            ...a,
            sku_key: key,
            kilos_unidad: Number(a.kilos_unidad || 1),
            costo_base: Number(a.costo_base || 0),
            porcentaje_iva: Number(a.porcentaje_iva ?? 21),
            pack_unidades: Number(a.pack_unidades || 1),
            origen_desarme_pack_codigo: a.origen_desarme_pack_codigo ? String(a.origen_desarme_pack_codigo).trim() : null,
            origen_desarme_unidades: a.origen_desarme_unidades ? Number(a.origen_desarme_unidades) : null,
            minutos_mano_obra: a.minutos_mano_obra !== null && a.minutos_mano_obra !== undefined ? Number(a.minutos_mano_obra) : null,
            tarifa_colaborador_id: a.tarifa_colaborador_id ? Number(a.tarifa_colaborador_id) : null
        });
    }

    const itemsPorRecetaId = new Map();
    for (const ri of riRes.rows) {
        const rid = Number(ri.receta_id);
        if (!itemsPorRecetaId.has(rid)) itemsPorRecetaId.set(rid, []);
        itemsPorRecetaId.get(rid).push({
            ingrediente_id: Number(ri.ingrediente_id),
            nombre_ingrediente: ri.nombre_ingrediente,
            unidad_medida: ri.unidad_medida,
            cantidad: Number(ri.cantidad || 0),
            fase_produccion: ri.fase_produccion
        });
    }

    const recetaBySku = new Map();
    const recetasHuerfanas = [];
    for (const r of recRes.rows) {
        const key = normSku(r.articulo_numero);
        const obj = {
            id: Number(r.id),
            articulo_numero: r.articulo_numero,
            articulo_sugerido_numero: r.articulo_sugerido_numero || null,
            items: itemsPorRecetaId.get(Number(r.id)) || []
        };
        if (artBySku.has(key)) {
            recetaBySku.set(key, obj);
        } else {
            recetasHuerfanas.push(obj);
        }
    }

    // Semántica canónica de Doble Juego (`AUTO` | `COMPRA_DIRECTA` | `PRODUCCION_PROPIA`)
    for (const [skuKey, art] of artBySku.entries()) {
        const recArt = recetaBySku.get(skuKey);
        const tieneRecetaFisica = Boolean(recArt && Array.isArray(recArt.items) && recArt.items.length > 0);
        const modoConfig = normalizarModoAbastecimiento(art.modo_abastecimiento);
        const modoEfectivo = resolverModoAbastecimientoEfectivo(art, tieneRecetaFisica);
        art.tiene_receta_fisica = tieneRecetaFisica;
        art.modo_abastecimiento = modoConfig;
        art.modo_abastecimiento_efectivo = modoEfectivo;
        art.receta_dormida = Boolean(tieneRecetaFisica && modoEfectivo === 'COMPRA_DIRECTA');
    }

    // Mapeo Bulto LDN 1 <-> Ingredientes MATERIA_PRIMA (protección multi-calidad PRx10 / AGRX10Q y anti-ciclo Doble Juego)
    const bultoToMps = new Map();
    const bultoToMpsStandby = new Map();
    const mpToBultos = new Map();
    const mpPrimarioByIngId = new Map();
    const mpBultosDetalleByIngId = new Map();
    const registrarVinculoBulto = (bultoSkuRaw, ingIdNum, esPrimario) => {
        const skuK = normSku(bultoSkuRaw);
        const ing = ingById.get(ingIdNum);
        if (!skuK || !ing || ing.es_insumo || ing.rol_ingrediente !== 'MATERIA_PRIMA') return;

        // Regla anti-ciclo DAG: si el SKU opera como PRODUCCION_PROPIA y su receta consume este ingrediente,
        // el vínculo de alimentación SKU -> Ingrediente permanece en standby (0 ciclo) hasta conmutar a COMPRA_DIRECTA.
        const artLinked = artBySku.get(skuK);
        const recLinked = recetaBySku.get(skuK);
        const esAutocicloEnProduccion = Boolean(
            artLinked
            && artLinked.modo_abastecimiento_efectivo === 'PRODUCCION_PROPIA'
            && recLinked
            && Array.isArray(recLinked.items)
            && recLinked.items.some(it => Number(it.ingrediente_id) === ingIdNum)
        );
        if (esAutocicloEnProduccion) {
            if (!bultoToMpsStandby.has(skuK)) bultoToMpsStandby.set(skuK, new Map());
            bultoToMpsStandby.get(skuK).set(ingIdNum, {
                ingrediente_id: ingIdNum,
                codigo: ing.codigo,
                nombre: ing.nombre,
                costo_patron: ing.costo_patron,
                es_vinculo_costo_primario: Boolean(esPrimario)
            });
            return;
        }

        if (!bultoToMps.has(skuK)) bultoToMps.set(skuK, new Map());
        const m = bultoToMps.get(skuK);
        const prev = m.get(ingIdNum);
        const esPrimFinal = Boolean(esPrimario || (prev && prev.es_vinculo_costo_primario));
        m.set(ingIdNum, {
            ingrediente_id: ingIdNum,
            codigo: ing.codigo,
            nombre: ing.nombre,
            costo_patron: ing.costo_patron,
            es_vinculo_costo_primario: esPrimFinal
        });
        if (!mpToBultos.has(ingIdNum)) mpToBultos.set(ingIdNum, new Set());
        mpToBultos.get(ingIdNum).add(skuK);
        if (esPrimFinal && !mpPrimarioByIngId.has(ingIdNum)) {
            mpPrimarioByIngId.set(ingIdNum, skuK);
        }
        if (!mpBultosDetalleByIngId.has(ingIdNum)) mpBultosDetalleByIngId.set(ingIdNum, new Map());
        const detMap = mpBultosDetalleByIngId.get(ingIdNum);
        const prevDet = detMap.get(skuK);
        detMap.set(skuK, {
            sku_key: skuK,
            sku: artLinked?.articulo_id || bultoSkuRaw,
            es_primario: Boolean(esPrimFinal || (prevDet && prevDet.es_primario))
        });
    };

    for (const rel of ibaRes.rows) {
        registrarVinculoBulto(rel.bunker_articulo_id, Number(rel.ingrediente_id), rel.es_vinculo_costo_primario);
    }
    for (const ing of ingById.values()) {
        if (ing.rol_ingrediente === 'MATERIA_PRIMA' && ing.articulo_vinculado_numero) {
            const skuK = normSku(ing.articulo_vinculado_numero);
            const artLinked = artBySku.get(skuK);
            const yaPrim = bultoToMps.get(skuK)?.get(ing.id)?.es_vinculo_costo_primario;
            if (artLinked && !bultoToMps.get(skuK)?.has(ing.id)) {
                registrarVinculoBulto(ing.articulo_vinculado_numero, ing.id, yaPrim || false);
            }
        }
    }

    const upList = upRes.rows.map(u => ({
        ...u,
        id: Number(u.id),
        linea_negocio: Number(u.linea_negocio || 4),
        ingrediente_espejo_id: u.ingrediente_espejo_id ? Number(u.ingrediente_espejo_id) : null,
        peso_unitario_salida_kg: u.peso_unitario_salida_kg ? Number(u.peso_unitario_salida_kg) : null,
        unidades_por_tanda_default: u.unidades_por_tanda_default ? Number(u.unidades_por_tanda_default) : null,
        tarifa_maquila_default: Number(u.tarifa_maquila_default || 0),
        merma_default_pct: Number(u.merma_default_pct || 0),
        up_key: normSku(u.articulo_produccion_codigo),
        ap_key: normSku(u.articulo_kilo_codigo),
        pre_key: normSku(u.articulo_premezcla_codigo)
    }));
    const upByApSku = new Map(upList.filter(u => u.ap_key).map(u => [u.ap_key, u]));
    const upByPreSku = new Map(upList.filter(u => u.pre_key).map(u => [u.pre_key, u]));
    const upByEspejoId = new Map(upList.filter(u => u.ingrediente_espejo_id).map(u => [u.ingrediente_espejo_id, u]));

    const listaById = new Map(listasRes.rows.map(l => [Number(l.id), l]));
    const insumosPorListaArtId = new Map();
    for (const li of liRes.rows) {
        const lid = Number(li.lista_articulo_id);
        if (!insumosPorListaArtId.has(lid)) insumosPorListaArtId.set(lid, []);
        insumosPorListaArtId.get(lid).push({
            insumo_articulo_numero: li.insumo_articulo_numero,
            cantidad: Number(li.cantidad || 0),
            incluido: Boolean(li.incluido),
            costo_unitario_capturado: Number(li.costo_unitario_capturado || 0)
        });
    }

    const listaArticulosBySku = new Map();
    const listaArticulosById = new Map();
    const insumosListaToSkus = new Map();
    for (const la of laRes.rows) {
        const skuK = normSku(la.articulo_numero);
        const row = {
            ...la,
            id: Number(la.id),
            lista_id: Number(la.lista_id),
            sku_key: skuK,
            margen_ganancia: Number(la.margen_ganancia || 0),
            costo_base_sobrescrito: la.costo_base_sobrescrito !== null && la.costo_base_sobrescrito !== undefined ? Number(la.costo_base_sobrescrito) : null,
            costo_tiempo: Number(la.costo_tiempo || 0),
            iva: Number(la.iva ?? 21),
            precio_final: Number(la.precio_final || 0),
            en_suspenso: Boolean(la.en_suspenso),
            motivo_suspenso: la.motivo_suspenso || null,
            suspenso_desde: la.suspenso_desde || null,
            exencion_margen_activa: Boolean(la.exencion_margen_activa),
            exencion_margen_motivo: la.exencion_margen_motivo || null,
            exencion_margen_usuario: la.exencion_margen_usuario || null,
            exencion_margen_fecha: la.exencion_margen_fecha || null,
            exencion_margen_costo_base_ref: la.exencion_margen_costo_base_ref !== null && la.exencion_margen_costo_base_ref !== undefined
                ? Number(la.exencion_margen_costo_base_ref)
                : null
        };
        listaArticulosById.set(row.id, row);
        if (!listaArticulosBySku.has(skuK)) listaArticulosBySku.set(skuK, []);
        listaArticulosBySku.get(skuK).push(row);
    }

    const catalogoBySku = new Map();
    const catalogoById = new Map();
    for (const c of catRes.rows) {
        const row = {
            ...c,
            id: Number(c.id),
            sku_key: normSku(c.sku_nodo),
            ingrediente_origen_id: c.ingrediente_origen_id ? Number(c.ingrediente_origen_id) : null,
            insumo_envase_id: c.insumo_envase_id ? Number(c.insumo_envase_id) : null,
            kilos_unidad: Number(c.kilos_unidad || 0.25),
            cantidad_envases_unidad: Number(c.cantidad_envases_unidad ?? 1),
            segundos_fraccionamiento: Number(c.segundos_fraccionamiento ?? 300),
            valor_hora_aplicado: Number(c.valor_hora_aplicado ?? 7000),
            costo_insumo_kg: Number(c.costo_insumo_kg || 0),
            costo_insumo_fraccion: Number(c.costo_insumo_fraccion || 0),
            costo_envase_aplicado: Number(c.costo_envase_aplicado || 0),
            costo_mano_obra_aplicado: Number(c.costo_mano_obra_aplicado || 0),
            margen_lamda_pct: Number(c.margen_lamda_pct ?? 22),
            iva_pct: Number(c.iva_pct ?? 21),
            iibb_pct: Number(c.iibb_pct ?? 4),
            costo_puro_total: Number(c.costo_puro_total || 0),
            costo_base_nodo_neto: Number(c.precio_base_nodo_neto || 0),
            precio_base_nodo_neto: Number(c.precio_base_nodo_neto || 0),
            precio_base_nodo_final: Number(c.precio_base_nodo_final || 0),
            margen_sugerido_gestor_pct: Number(c.margen_sugerido_gestor_pct ?? 28),
            modalidad_operativa: normalizarModalidadOperativaNodo(c.modalidad_operativa),
            merma_fraccionamiento_pct: Number(c.merma_fraccionamiento_pct ?? 0),
            merma_personalizada: Boolean(c.merma_personalizada),
            costo_etiqueta_aplicado: Number(c.costo_etiqueta_aplicado ?? 0),
            segundos_personalizados: Boolean(c.segundos_personalizados),
            familia_bunker_id: c.familia_bunker_id ? Number(c.familia_bunker_id) : null,
            firma_combo: c.firma_combo || null,
            modo_precio_combo: String(c.modo_precio_combo || 'COSTO_MAS_MARGEN').toUpperCase(),
            ajuste_comercial_combo_pct: Number(c.ajuste_comercial_combo_pct ?? 0),
            cargo_pack_combo: Number(c.cargo_pack_combo ?? 0),
            precio_manual_override: c.precio_manual_override !== null && c.precio_manual_override !== undefined
                ? Number(c.precio_manual_override)
                : null
        };
        catalogoById.set(row.id, row);
        catalogoBySku.set(row.sku_key, row);
    }

    const ofertasPorCatalogoId = new Map();
    const nodoById = new Map();
    const nodosActivos = (nodosMaestroRes?.rows || []).map(nm => {
        const nid = Number(nm.id);
        const obj = {
            id: nid,
            codigo_nodo: nm.codigo_nodo || `NODO-${String(nid).padStart(3, '0')}`,
            slug: nm.slug,
            nombre_marca: nm.nombre_marca,
            margen_lamda_default_pct: Number(nm.margen_lamda_default_pct ?? 25),
            margen_gestor_default_pct: Number(nm.margen_gestor_default_pct ?? 28),
            alicuota_iva_margen_pct: Number(nm.alicuota_iva_margen_pct ?? 21),
            alicuota_iibb_margen_pct: Number(nm.alicuota_iibb_margen_pct ?? 4),
            lista_precio_bunker_id: nm.lista_precio_bunker_id ? Number(nm.lista_precio_bunker_id) : null,
            activo: nm.activo !== false
        };
        nodoById.set(nid, obj);
        return obj;
    });
    for (const o of ofeRes.rows) {
        const cid = Number(o.articulo_catalogo_id);
        const nid = Number(o.nodo_id);
        if (!nodoById.has(nid)) {
            const obj = {
                id: nid,
                codigo_nodo: `NODO-${String(nid).padStart(3, '0')}`,
                nombre_marca: o.nombre_marca,
                slug: o.slug,
                margen_lamda_default_pct: Number(o.margen_lamda_default_pct ?? 25),
                margen_gestor_default_pct: Number(o.margen_gestor_default_pct ?? 28),
                alicuota_iva_margen_pct: Number(o.alicuota_iva_margen_pct ?? 21),
                alicuota_iibb_margen_pct: Number(o.alicuota_iibb_margen_pct ?? 4),
                lista_precio_bunker_id: o.lista_precio_bunker_id ? Number(o.lista_precio_bunker_id) : null,
                activo: true
            };
            nodoById.set(nid, obj);
            nodosActivos.push(obj);
        }
        if (!ofertasPorCatalogoId.has(cid)) ofertasPorCatalogoId.set(cid, []);
        ofertasPorCatalogoId.get(cid).push({
            ...o,
            id: Number(o.id),
            nodo_id: nid,
            articulo_catalogo_id: cid,
            precio_base_nodo_snapshot: Number(o.precio_base_nodo_snapshot || 0),
            margen_gestor_pct: Number(o.margen_gestor_pct || 0),
            precio_venta_vecino: Number(o.precio_venta_vecino || 0),
            precio_venta_vecino_anterior: o.precio_venta_vecino_anterior !== null && o.precio_venta_vecino_anterior !== undefined
                ? Number(o.precio_venta_vecino_anterior)
                : null,
            ganancia_unitaria_gestor: Number(o.ganancia_unitaria_gestor || 0),
            publicado_tienda: Boolean(o.publicado_tienda),
            habilitado_lamda: o.habilitado_lamda !== false,
            updated_at: o.updated_at || null,
            margen_lamda_override_pct: o.margen_lamda_override_pct !== null && o.margen_lamda_override_pct !== undefined
                ? Number(o.margen_lamda_override_pct)
                : null,
            margen_lamda_default_pct: Number(o.margen_lamda_default_pct ?? 25),
            margen_gestor_default_pct: Number(o.margen_gestor_default_pct ?? 28),
            alicuota_iva_margen_pct: Number(o.alicuota_iva_margen_pct ?? 21),
            alicuota_iibb_margen_pct: Number(o.alicuota_iibb_margen_pct ?? 4),
            lista_precio_bunker_id: o.lista_precio_bunker_id ? Number(o.lista_precio_bunker_id) : null
        });
    }

    // Construir mapa inverso de envases/insumos incluidos en bunker_lista_insumos -> SKUs dependientes (packs 10x300, etc.)
    for (const [lid, insRows] of insumosPorListaArtId.entries()) {
        const laRow = listaArticulosById.get(lid);
        if (!laRow) continue;
        for (const ins of insRows) {
            if (!ins.incluido) continue;
            const keyStr = String(ins.insumo_articulo_numero || '').trim();
            if (!keyStr) continue;
            if (!insumosListaToSkus.has(keyStr)) insumosListaToSkus.set(keyStr, new Set());
            insumosListaToSkus.get(keyStr).add(laRow.sku_key);
        }
    }

    const mpBultosDetalleFinal = new Map();
    for (const [ingId, detMap] of mpBultosDetalleByIngId.entries()) {
        const arr = Array.from(detMap.values()).map(d => {
            const artDet = artBySku.get(d.sku_key);
            const kgDet = Math.max(0.001, Number(artDet?.kilos_unidad || 1));
            const cbDet = Number(artDet?.costo_base || 0);
            const cKgDet = cbDet > 0 ? round2(cbDet / kgDet) : 0;
            const stockDet = stockBySku.has(d.sku_key) ? Number(stockBySku.get(d.sku_key)) : 0;
            return {
                ...d,
                sku: artDet?.articulo_id || d.sku,
                nombre: String(artDet?.descripcion_generada || artDet?.descripcion || d.sku || d.sku_key).trim(),
                kilos_unidad: Number(artDet?.kilos_unidad || 1),
                costo_base: round2(cbDet),
                costo_kg: cKgDet,
                stock_bultos: round2(stockDet),
                updated_at: artDet?.updated_at || null
            };
        });
        arr.sort((a, b) => {
            if (a.es_primario !== b.es_primario) return a.es_primario ? -1 : 1;
            if (b.stock_bultos !== a.stock_bultos) return b.stock_bultos - a.stock_bultos;
            return String(a.sku).localeCompare(String(b.sku));
        });
        mpBultosDetalleFinal.set(ingId, arr);
    }

    const comboCompsPorSku = new Map();
    for (const cc of combRes.rows) {
        const ck = normSku(cc.combo_articulo_id);
        if (!comboCompsPorSku.has(ck)) comboCompsPorSku.set(ck, []);
        comboCompsPorSku.get(ck).push({
            componente_key: normSku(cc.componente_articulo_id),
            componente_articulo_id: cc.componente_articulo_id,
            cantidad: Number(cc.cantidad || 1)
        });
    }

    // Mapeo Mixes FORMULA_INTERNA -> Artículo/Ingrediente Puente Elaborado (cuando no es UP pre-mezcla)
    const mixToPuente = new Map();
    for (const rec of recetaBySku.values()) {
        const artRec = artBySku.get(normSku(rec.articulo_numero));
        if (!artRec || upByPreSku.has(normSku(rec.articulo_numero))) continue;
        const mixItem = rec.items.find(it => mixesById.has(it.ingrediente_id));
        if (!mixItem) continue;
        for (const ing of ingById.values()) {
            if (
                ing.rol_ingrediente === 'PUENTE_ELABORADO' &&
                ing.articulo_vinculado_numero &&
                normSku(ing.articulo_vinculado_numero) === normSku(rec.articulo_numero)
            ) {
                mixToPuente.set(mixItem.ingrediente_id, {
                    ap_key: normSku(rec.articulo_numero),
                    ap_sku: rec.articulo_numero,
                    puente_ingrediente_id: ing.id,
                    mix_cantidad: mixItem.cantidad
                });
            }
        }
    }

    const indiceLdn = construirIndiceClasificacionLdn({
        articulos: artRes.rows,
        recetas: recRes.rows,
        recetaIngredientes: riRes.rows,
        ingredientes: ingRes.rows,
        composicionMix: compRes.rows,
        upRelaciones: upRes.rows,
        ingBunkerLinks: ibaRes.rows,
        comboSkus: combRes.rows
    });

    const indiceBusquedaSku = {};
    for (const art of artBySku.values()) {
        indiceBusquedaSku[art.sku_key] = construirTextoBusquedaArticulo(art);
    }

    return {
        ingById,
        bultoToMps,
        bultoToMpsStandby,
        mpToBultos,
        mpPrimarioByIngId,
        mpBultosDetalleByIngId: mpBultosDetalleFinal,
        insumosListaToSkus,
        mixesById,
        mixToPuente,
        upList,
        upByApSku,
        upByPreSku,
        upByEspejoId,
        artBySku,
        tarifaHoraById,
        tarifaMetaById,
        tarifaActivaPorUsuarioId,
        tarifaDefaultId,
        tarifaHoraByUsuarioId,
        tarifaIdByUsuarioId,
        tarifaDefaultHora,
        metricasMoBySku,
        reglasIncidencias: reglasIncRes?.rows || [],
        insumoEtiquetaDefaultId: cfgCanalRes?.rows?.[0]?.insumo_etiqueta_default_id
            ? Number(cfgCanalRes.rows[0].insumo_etiqueta_default_id)
            : null,
        recetaBySku,
        recetasHuerfanas,
        listaById,
        listaArticulosBySku,
        listaArticulosById,
        insumosPorListaArtId,
        catalogoBySku,
        catalogoById,
        ofertasPorCatalogoId,
        nodoById,
        nodosActivos,
        comboCompsPorSku,
        indiceLdn,
        indiceBusquedaSku,
        stockBySku,
        tieneColsCriterioIng
    };
}

function resolverMoKiloArticulo(snapshot, artSkuKey) {
    const listaRows = snapshot.listaArticulosBySku.get(artSkuKey) || [];
    const art = snapshot.artBySku.get(artSkuKey);
    const kilos = Math.max(0.001, Number(art?.kilos_unidad || 1));
    const patronRow = listaRows.find(r => r.es_patron)
        || listaRows.find(r => r.lista_id === 1)
        || listaRows[0];
    if (patronRow) {
        const mo = patronRow.mano_obra_activa === false ? 0 : Number(patronRow.costo_tiempo || 0);
        return round2(mo / kilos);
    }
    if (art && art.minutos_mano_obra && Number(art.minutos_mano_obra) > 0) {
        const vh = snapshot.tarifaHoraById.get(art.tarifa_colaborador_id) || 7000;
        return round2(((Number(art.minutos_mano_obra) * vh) / 60) / kilos);
    }
    return 0;
}

function resolverMoBultoHijoL1(snapshot, hijoKey) {
    const listaRows = snapshot.listaArticulosBySku.get(hijoKey) || [];
    const l1 = listaRows.find(r => r.lista_id === 1)
        || listaRows.find(r => r.es_patron)
        || listaRows[0];
    if (l1) {
        return l1.mano_obra_activa === false ? 0 : Number(l1.costo_tiempo || 0);
    }
    const art = snapshot.artBySku.get(hijoKey);
    if (art && art.minutos_mano_obra && Number(art.minutos_mano_obra) > 0) {
        const vh = snapshot.tarifaHoraById.get(art.tarifa_colaborador_id) || 7000;
        return round2((Number(art.minutos_mano_obra) * vh) / 60);
    }
    return 0;
}

function resolverInsumosLista(snapshot, listaArtRow, artCostosBase) {
    const skuKey = normSku(listaArtRow.articulo_numero);
    const art = snapshot.artBySku.get(skuKey);
    const esPackEstricto = Boolean(art && art.es_pack === true && art.pack_hijo_codigo);
    if (!esPackEstricto && art && art.receta_dormida !== true) {
        const rec = snapshot.recetaBySku.get(skuKey);
        if (rec && Array.isArray(rec.items) && rec.items.length > 0) {
            const yaTieneEnvaseEnReceta = rec.items.some(it => {
                const ing = snapshot.ingById.get(Number(it.ingrediente_id));
                const rol = String(ing?.rol_ingrediente || '').toUpperCase();
                const um = String(it.unidad_medida || ing?.unidad_medida || '').trim().toLowerCase();
                return Boolean(ing?.es_insumo) || rol === 'INSUMO_EMPAQUE' || um === 'unidades';
            });
            if (yaTieneEnvaseEnReceta) return 0;
        }
    }
    const insRows = snapshot.insumosPorListaArtId.get(listaArtRow.id) || [];
    let total = 0;
    for (const ins of insRows) {
        if (!ins.incluido) continue;
        const keyStr = String(ins.insumo_articulo_numero || '').trim();
        const skuK = normSku(keyStr);
        let unitCost = ins.costo_unitario_capturado;
        if (/^\d+$/.test(keyStr) && snapshot.ingById.has(Number(keyStr))) {
            unitCost = snapshot.ingById.get(Number(keyStr)).costo_patron;
        } else if (artCostosBase.has(skuK)) {
            unitCost = artCostosBase.get(skuK);
        }
        total += Number(ins.cantidad || 0) * Number(unitCost || 0);
    }
    return round2(total);
}

/**
 * Dado un snapshot y un disparador, identifica qué nodos del grafo están aguas abajo
 * (o todo el grafo si `tipo === 'FULL_GRAPH'`).
 */
function resolverSubgrafoImpactado(snapshot, disparador = {}) {
    const tipo = String(disparador.tipo || 'FULL_GRAPH').trim().toUpperCase();
    if (tipo === 'FULL_GRAPH') {
        return {
            full: true,
            ingImpactados: new Set(snapshot.ingById.keys()),
            artImpactados: new Set(snapshot.artBySku.keys()),
            mixImpactados: new Set(snapshot.mixesById.keys()),
            upImpactadas: new Set(snapshot.upList.map(u => u.id)),
            calidades_candidatas: [],
            requiere_seleccion_calidad: false
        };
    }

    const ingImpactados = new Set();
    const artImpactados = new Set();
    const mixImpactados = new Set();
    const upImpactadas = new Set();
    const calibresSecundariosOmitidos = [];

    if (tipo === 'INGREDIENTE') {
        const ingId = Number(disparador.ingrediente_id || 0);
        if (ingId > 0 && snapshot.ingById.has(ingId)) {
            ingImpactados.add(ingId);
            if (snapshot.mixesById.has(ingId)) {
                mixImpactados.add(ingId);
            }
        }
    } else if (tipo === 'ARTICULO_BUNKER') {
        const skuK = normSku(disparador.articulo_id);
        if (skuK && snapshot.artBySku.has(skuK)) {
            artImpactados.add(skuK);
            const candidatasMap = snapshot.bultoToMps.get(skuK);
            if (candidatasMap && candidatasMap.size > 0) {
                const candidatas = Array.from(candidatasMap.values());
                const calId = Number(disparador.ingrediente_calidad_id || 0);
                const adoptarSecundario = disparador.adoptar_calibre_secundario === true;
                if (calId > 0) {
                    if (!candidatasMap.has(calId)) {
                        const err = new Error(`El ingrediente #${calId} no está vinculado como calidad de "${disparador.articulo_id}".`);
                        err.statusCode = 400;
                        throw err;
                    }
                    ingImpactados.add(calId);
                } else if (adoptarSecundario) {
                    for (const c of candidatas) {
                        ingImpactados.add(c.ingrediente_id);
                    }
                } else {
                    const candidatasPrimariasOUnicas = [];
                    for (const c of candidatas) {
                        const primSku = snapshot.mpPrimarioByIngId ? snapshot.mpPrimarioByIngId.get(c.ingrediente_id) : null;
                        const esCalibreSecundario = Boolean(!c.es_vinculo_costo_primario && primSku && primSku !== skuK);
                        if (esCalibreSecundario) {
                            const artPrim = snapshot.artBySku.get(primSku);
                            const artDisp = snapshot.artBySku.get(skuK);
                            calibresSecundariosOmitidos.push({
                                ingrediente_id: c.ingrediente_id,
                                nombre: c.nombre,
                                costo_patron_actual: c.costo_patron,
                                bulto_disparador_sku: artDisp?.articulo_id || skuK,
                                bulto_primario_sku: artPrim?.articulo_id || primSku,
                                bulto_primario_costo_kg: artPrim
                                    ? round2(artPrim.costo_base / Math.max(0.001, artPrim.kilos_unidad || 1))
                                    : 0
                            });
                        } else {
                            candidatasPrimariasOUnicas.push(c);
                        }
                    }
                    if (candidatasPrimariasOUnicas.length === 1) {
                        ingImpactados.add(candidatasPrimariasOUnicas[0].ingrediente_id);
                    } else if (candidatasPrimariasOUnicas.length > 1) {
                        if (disparador.usar_vinculo_primario === true) {
                            const prims = candidatasPrimariasOUnicas.filter(c => c.es_vinculo_costo_primario);
                            if (prims.length === 1) {
                                ingImpactados.add(prims[0].ingrediente_id);
                            } else {
                                return {
                                    full: false,
                                    requiere_seleccion_calidad: true,
                                    articulo_id: snapshot.artBySku.get(skuK).articulo_id,
                                    calidades_candidatas: candidatasPrimariasOUnicas,
                                    calibres_secundarios_omitidos: calibresSecundariosOmitidos,
                                    ingImpactados,
                                    artImpactados,
                                    mixImpactados,
                                    upImpactadas
                                };
                            }
                        } else {
                            return {
                                full: false,
                                requiere_seleccion_calidad: true,
                                articulo_id: snapshot.artBySku.get(skuK).articulo_id,
                                calidades_candidatas: candidatasPrimariasOUnicas,
                                calibres_secundarios_omitidos: calibresSecundariosOmitidos,
                                ingImpactados,
                                artImpactados,
                                mixImpactados,
                                upImpactadas
                            };
                        }
                    }
                }
            }
        }
    } else if (tipo === 'PARAMETROS_UP') {
        const relId = Number(disparador.relacion_id || 0);
        const espejoId = Number(disparador.ingrediente_espejo_id || 0);
        const upRow = snapshot.upList.find(u => (relId > 0 && u.id === relId) || (espejoId > 0 && u.ingrediente_espejo_id === espejoId));
        if (upRow) upImpactadas.add(upRow.id);
    } else if (tipo === 'TARIFA_MANO_OBRA') {
        const uidFiltro = disparador.usuario_id ? Number(disparador.usuario_id) : null;
        for (const cat of (snapshot.catalogoBySku?.values() || [])) {
            if (cat.modalidad_operativa === 'ENVASADO_ORIGEN' && !cat.es_combo) continue;
            if (cat.es_combo && Number(cat.segundos_fraccionamiento || 0) <= 0) continue;
            const tarRes = resolverTarifaActivaColaborador(snapshot, cat.tarifa_colaborador_id);
            if (!uidFiltro || !tarRes.usuario_id || Number(tarRes.usuario_id) === uidFiltro) {
                artImpactados.add(cat.sku_key);
            }
        }
    } else if (tipo === 'REGLAS_INCIDENCIAS') {
        const famFiltro = disparador.familia_bunker_id ? Number(disparador.familia_bunker_id) : null;
        for (const cat of (snapshot.catalogoBySku?.values() || [])) {
            const artCat = snapshot.artBySku.get(cat.sku_key);
            const famCat = cat.familia_bunker_id || artCat?.familia_id || null;
            if (!famFiltro || Number(famCat) === famFiltro) {
                artImpactados.add(cat.sku_key);
            }
        }
    } else if (tipo === 'SUSTITUCION_RECETAS') {
        for (const mId of (disparador.mix_ids || [])) {
            const idNum = Number(mId);
            if (idNum > 0) {
                mixImpactados.add(idNum);
                ingImpactados.add(idNum);
            }
        }
        for (const skuRaw of (disparador.skus_receta || [])) {
            const skuK = normSku(skuRaw);
            if (skuK && snapshot.artBySku.has(skuK)) artImpactados.add(skuK);
        }
        for (const upId of (disparador.up_ids || [])) {
            const idNum = Number(upId);
            if (idNum > 0) upImpactadas.add(idNum);
        }
        for (const ingId of (disparador.ing_ids_semilla || [])) {
            const idNum = Number(ingId);
            if (idNum > 0 && snapshot.ingById.has(idNum)) ingImpactados.add(idNum);
        }
    }

    // Clausura transitiva hacia abajo en el DAG
    let cambio = true;
    while (cambio) {
        cambio = false;

        // 1. Mixes & Pre-Mezclas que consumen un ingrediente impactado
        for (const [mixId, items] of snapshot.mixesById.entries()) {
            if (!mixImpactados.has(mixId) && items.some(it => ingImpactados.has(it.ingrediente_id))) {
                mixImpactados.add(mixId);
                if (!ingImpactados.has(mixId)) {
                    ingImpactados.add(mixId);
                    cambio = true;
                }
            }
        }

        // 2. Mixes puente no-UP -> su ingrediente espejo PUENTE_ELABORADO + articulo XK
        for (const [mixId, meta] of snapshot.mixToPuente.entries()) {
            if (mixImpactados.has(mixId)) {
                if (!artImpactados.has(meta.ap_key)) {
                    artImpactados.add(meta.ap_key);
                    cambio = true;
                }
                if (!ingImpactados.has(meta.puente_ingrediente_id)) {
                    ingImpactados.add(meta.puente_ingrediente_id);
                    cambio = true;
                }
            }
        }

        // 3. UPs impactadas por pre-mezcla, insumos fase externa o post-horno custom
        for (const u of snapshot.upList) {
            let hit = upImpactadas.has(u.id);
            if (!hit && u.pre_key) {
                const preRec = snapshot.recetaBySku.get(u.pre_key);
                if (preRec && preRec.items.some(it => ingImpactados.has(it.ingrediente_id))) {
                    hit = true;
                    artImpactados.add(u.pre_key);
                }
            }
            if (!hit && u.up_key) {
                const upRec = snapshot.recetaBySku.get(u.up_key);
                if (upRec && upRec.items.some(it => ingImpactados.has(it.ingrediente_id))) hit = true;
                if (upRec && upRec.articulo_sugerido_numero && artImpactados.has(normSku(upRec.articulo_sugerido_numero))) hit = true;
            }
            if (!hit && Array.isArray(u.insumos_fase_externa_json)) {
                if (u.insumos_fase_externa_json.some(it => ingImpactados.has(Number(it.ingrediente_id)))) hit = true;
            }
            if (!hit && Array.isArray(u.ingredientes_custom)) {
                if (u.ingredientes_custom.some(it => ingImpactados.has(Number(it.ingrediente_id)))) hit = true;
            }
            if (!hit && u.ap_key) {
                const apRec = snapshot.recetaBySku.get(u.ap_key);
                if (apRec && apRec.items.some(it => ingImpactados.has(it.ingrediente_id))) hit = true;
                const apArt = snapshot.artBySku.get(u.ap_key);
                const crudoLdn4 = apArt?.propiedades_dinamicas?.fuente_abastecimiento_ldn4?.crudo_sku;
                if (crudoLdn4 && artImpactados.has(normSku(crudoLdn4))) hit = true;
            }
            if (hit) {
                if (!upImpactadas.has(u.id)) {
                    upImpactadas.add(u.id);
                    cambio = true;
                }
                if (u.ap_key && !artImpactados.has(u.ap_key)) {
                    artImpactados.add(u.ap_key);
                    cambio = true;
                }
                if (u.ingrediente_espejo_id && !ingImpactados.has(u.ingrediente_espejo_id)) {
                    ingImpactados.add(u.ingrediente_espejo_id);
                    cambio = true;
                }
            }
        }

        // 4. Recetas LDN 2 (bunker_articulos con receta propia activa)
        for (const [skuKey, rec] of snapshot.recetaBySku.entries()) {
            if (snapshot.artBySku.get(skuKey)?.receta_dormida === true) continue;
            if (!artImpactados.has(skuKey) && rec.items.some(it => ingImpactados.has(it.ingrediente_id))) {
                artImpactados.add(skuKey);
                cambio = true;
            }
        }

        // 4b. Envases e insumos de empaque en bunker_lista_insumos (ej. bolsón #177 en packs 10x300)
        if (snapshot.insumosListaToSkus) {
            for (const [insKeyStr, skusDep] of snapshot.insumosListaToSkus.entries()) {
                const hitIng = /^\d+$/.test(insKeyStr) && ingImpactados.has(Number(insKeyStr));
                const hitArt = artImpactados.has(normSku(insKeyStr));
                if (!hitIng && !hitArt) continue;
                for (const skuDep of skusDep) {
                    if (!artImpactados.has(skuDep)) {
                        artImpactados.add(skuDep);
                        cambio = true;
                    }
                }
            }
        }

        // 5. Packs Bottom-Up, Desarme Top-Down (Pack cerrado -> Unidad suelta) y Combos
        for (const [skuKey, art] of snapshot.artBySku.entries()) {
            if (!artImpactados.has(skuKey) && art.es_pack && art.pack_hijo_codigo) {
                if (artImpactados.has(normSku(art.pack_hijo_codigo))) {
                    artImpactados.add(skuKey);
                    cambio = true;
                }
            }
            if (!artImpactados.has(skuKey) && art.origen_desarme_pack_codigo && Number(art.origen_desarme_unidades || 0) >= 2) {
                if (artImpactados.has(normSku(art.origen_desarme_pack_codigo))) {
                    artImpactados.add(skuKey);
                    cambio = true;
                }
            }
        }
        for (const [comboKey, comps] of snapshot.comboCompsPorSku.entries()) {
            if (!artImpactados.has(comboKey) && comps.some(c => artImpactados.has(c.componente_key))) {
                artImpactados.add(comboKey);
                cambio = true;
            }
        }
    }

    // 6. Canal Nodos: incluir artículos de nodos impactados por su ingrediente origen, envase o etiqueta Zebra
    for (const cat of (snapshot.catalogoBySku?.values() || [])) {
        if (artImpactados.has(cat.sku_key)) continue;
        const hitOrigen = cat.ingrediente_origen_id && ingImpactados.has(Number(cat.ingrediente_origen_id));
        const hitEnvase = cat.modalidad_operativa !== 'ENVASADO_ORIGEN'
            && cat.insumo_envase_id
            && ingImpactados.has(Number(cat.insumo_envase_id));
        const hitEtiqueta = cat.modalidad_operativa !== 'ENVASADO_ORIGEN'
            && snapshot.insumoEtiquetaDefaultId
            && ingImpactados.has(Number(snapshot.insumoEtiquetaDefaultId));
        if (hitOrigen || hitEnvase || hitEtiqueta) {
            artImpactados.add(cat.sku_key);
        }
    }

    // 6b. Combos LDN 8 cuyo componente haya entrado por canal Nodos (envase, etiqueta Zebra o tarifa MO)
    for (const [comboKey, comps] of snapshot.comboCompsPorSku.entries()) {
        if (!artImpactados.has(comboKey) && comps.some(c => artImpactados.has(c.componente_key))) {
            artImpactados.add(comboKey);
        }
    }

    return {
        full: false,
        requiere_seleccion_calidad: false,
        calidades_candidatas: [],
        calibres_secundarios_omitidos: calibresSecundariosOmitidos,
        ingImpactados,
        artImpactados,
        mixImpactados,
        upImpactadas
    };
}

function clasificarLdnArticulo(snapshot, skuKey) {
    if (!snapshot) return 'LDN_1';
    if (snapshot.indiceLdn) {
        return clasificarArticuloLdn(snapshot.indiceLdn, skuKey).codigo;
    }
    const indiceFallback = construirIndiceClasificacionLdn({
        articulos: Array.from(snapshot.artBySku?.values() || []),
        recetas: Array.from(snapshot.recetaBySku?.values() || []),
        ingredientes: Array.from(snapshot.ingById?.values() || []),
        composicionMix: Array.from(snapshot.mixesById?.keys() || []).map(mid => ({ mix_id: mid })),
        upRelaciones: snapshot.upList || [],
        comboSkus: Array.from(snapshot.comboCompsPorSku?.keys() || [])
    });
    return clasificarArticuloLdn(indiceFallback, skuKey).codigo;
}

function normalizarSetLdnsFilter(ldnsSeleccionadas) {
    if (!Array.isArray(ldnsSeleccionadas) || ldnsSeleccionadas.length === 0) return null;
    const set = new Set();
    for (const raw of ldnsSeleccionadas) {
        const s = String(raw || '').trim().toUpperCase();
        if (!s) continue;
        if (/^[1-8]$/.test(s)) {
            set.add(`LDN_${s}`);
        } else if (/^LDN_[1-8]$/.test(s)) {
            set.add(s);
        }
    }
    return set.size > 0 ? set : null;
}

function normalizarSetListasFilter(listasSeleccionadas) {
    if (!Array.isArray(listasSeleccionadas) || listasSeleccionadas.length === 0) return null;
    const set = new Set(listasSeleccionadas.map(Number).filter(n => Number.isFinite(n) && n > 0));
    return set.size > 0 ? set : null;
}

/**
 * Propaga costos en memoria por todas las líneas (LDN 4 -> LDN 3 -> LDN 5/6 -> LDN 2/Packs -> LDN 8 Combos).
 * Reutilizado tanto por simularCascada como por calcularCostosVivosCatalogo.
 */
function propagarCostosEnMemoria(snapshot, subgrafo, {
    ingCost,
    ingUnrounded,
    artCost,
    artUnrounded,
    bloqueadosCostoCero = new Set(),
    upOverrides = new Map(),
    mixDirectoOverrideId = null,
    registrarCostoCero = () => {}
} = {}) {
    // 1. LDN 4 (Tostaderos / UP Simple)
    for (const u of snapshot.upList) {
        if (u.linea_negocio !== 4 || !subgrafo.upImpactadas.has(u.id)) continue;
        const apArt = snapshot.artBySku.get(u.ap_key);
        const ov = upOverrides.get(u.id) || {};
        const merma = ov.merma_default_pct !== undefined ? Number(ov.merma_default_pct) : u.merma_default_pct;
        const tarifa = ov.tarifa_maquila_default !== undefined ? Number(ov.tarifa_maquila_default) : u.tarifa_maquila_default;
        const crudoSku = apArt?.propiedades_dinamicas?.fuente_abastecimiento_ldn4?.crudo_sku
            || snapshot.recetaBySku.get(u.up_key)?.articulo_sugerido_numero
            || null;
        const modoRector = String(apArt?.propiedades_dinamicas?.fuente_abastecimiento_ldn4?.modo_rector || 'PRODUCCION_UP').toUpperCase();
        if (crudoSku && modoRector !== 'COMPRA_TERMINADO') {
            const crudoArt = snapshot.artBySku.get(normSku(crudoSku));
            const crudoBase = artCost.get(normSku(crudoSku));
            if (crudoArt && crudoBase !== undefined) {
                if (crudoBase <= 0) {
                    registrarCostoCero(u.articulo_kilo_codigo, 0, crudoSku, 'LDN_4_CRUDO');
                    continue;
                }
                const costoCrudoKg = crudoBase / Math.max(0.001, crudoArt.kilos_unidad);
                const nuevoBaseAp = round2((costoCrudoKg / Math.max(0.05, 1 - (merma / 100))) + tarifa);
                artCost.set(u.ap_key, nuevoBaseAp);
                if (u.ingrediente_espejo_id) {
                    const moApKilo = resolverMoKiloArticulo(snapshot, u.ap_key);
                    const valEsp = round2(nuevoBaseAp + moApKilo);
                    ingCost.set(u.ingrediente_espejo_id, valEsp);
                    ingUnrounded.set(u.ingrediente_espejo_id, valEsp);
                }
            }
        }
    }

    // 2. LDN 3 (Mixes y Pre-Mezclas en ingrediente_composicion)
    for (const [mixId, items] of snapshot.mixesById.entries()) {
        if (!subgrafo.mixImpactados.has(mixId) && !subgrafo.full) continue;
        let mixRounded = 0;
        const tieneOverrideDirecto = mixDirectoOverrideId !== null
            && Number(mixId) === Number(mixDirectoOverrideId)
            && Number(ingCost.get(mixId) || 0) > 0;
        if (tieneOverrideDirecto) {
            mixRounded = round2(ingCost.get(mixId));
        } else {
            let sumTotal = 0;
            let sumCant = 0;
            let zeroErr = false;
            for (const it of items) {
                if (it.cantidad <= 0) continue;
                const c = ingCost.get(it.ingrediente_id) ?? 0;
                if (c <= 0) {
                    const ingMeta = snapshot.ingById.get(it.ingrediente_id);
                    registrarCostoCero(`MIX-${mixId}`, it.ingrediente_id, ingMeta?.nombre, 'LDN_3_MIX');
                    zeroErr = true;
                    break;
                }
                sumTotal += it.cantidad * c;
                sumCant += it.cantidad;
            }
            if (zeroErr || sumCant <= 0) continue;
            const mixRaw = sumTotal / sumCant;
            mixRounded = round2(mixRaw);
            ingUnrounded.set(mixId, mixRaw);
            ingCost.set(mixId, mixRounded);
        }

        // Si el Mix tiene Puente Comercial no-UP (p.ej. #30 -> MFSXK -> #149)
        const puenteMeta = snapshot.mixToPuente.get(mixId);
        if (puenteMeta) {
            const recPuente = snapshot.recetaBySku.get(puenteMeta.ap_key);
            const artPuente = snapshot.artBySku.get(puenteMeta.ap_key);
            if (recPuente && artPuente) {
                let costoBultoPuente = 0;
                let blocked = false;
                for (const ri of recPuente.items) {
                    if (ri.cantidad <= 0) continue;
                    const ci = ri.ingrediente_id === mixId ? mixRounded : (ingCost.get(ri.ingrediente_id) ?? 0);
                    if (ci <= 0) {
                        const im = snapshot.ingById.get(ri.ingrediente_id);
                        registrarCostoCero(puenteMeta.ap_sku, ri.ingrediente_id, im?.nombre, 'LDN_3_PUENTE');
                        blocked = true;
                        break;
                    }
                    costoBultoPuente += ri.cantidad * ci;
                }
                if (!blocked) {
                    const nuevoBaseAp = round2(costoBultoPuente);
                    artCost.set(puenteMeta.ap_key, nuevoBaseAp);
                    const moApKilo = resolverMoKiloArticulo(snapshot, puenteMeta.ap_key);
                    const nuevoEsp = round2((nuevoBaseAp / Math.max(0.001, artPuente.kilos_unidad)) + moApKilo);
                    ingCost.set(puenteMeta.puente_ingrediente_id, nuevoEsp);
                    ingUnrounded.set(puenteMeta.puente_ingrediente_id, nuevoEsp);
                }
            }
        }
    }

    // 3. LDN 5 & LDN 6 (Pre-Mezclas + UP Externa)
    for (const u of snapshot.upList) {
        if ((u.linea_negocio !== 5 && u.linea_negocio !== 6) || !subgrafo.upImpactadas.has(u.id)) continue;
        if (!u.pre_key || !u.ap_key) continue;
        const preArt = snapshot.artBySku.get(u.pre_key);
        const preRec = snapshot.recetaBySku.get(u.pre_key);
        if (!preArt || !preRec) continue;

        let blockedPre = false;
        let mixCostRaw = 0;
        let envasePre = 0;
        for (const it of preRec.items) {
            if (it.cantidad <= 0) continue;
            const ingMeta = snapshot.ingById.get(it.ingrediente_id);
            if (ingMeta?.es_insumo) {
                const cIns = ingCost.get(it.ingrediente_id) ?? 0;
                if (cIns <= 0) {
                    registrarCostoCero(u.articulo_premezcla_codigo, it.ingrediente_id, ingMeta.nombre, 'PREMEZCLA_INSUMO');
                    blockedPre = true;
                    break;
                }
                envasePre += it.cantidad * cIns;
            } else {
                const cMix = ingUnrounded.get(it.ingrediente_id) ?? ingCost.get(it.ingrediente_id) ?? 0;
                if (cMix <= 0) {
                    registrarCostoCero(u.articulo_premezcla_codigo, it.ingrediente_id, ingMeta?.nombre, 'PREMEZCLA_MIX');
                    blockedPre = true;
                    break;
                }
                mixCostRaw = cMix;
            }
        }
        if (blockedPre) continue;

        const kilosPre = Math.max(0.001, preArt.kilos_unidad);
        const bultoPreSinMo = (mixCostRaw * kilosPre) + envasePre;
        const bultoPreBase = round2(bultoPreSinMo);
        artCost.set(u.pre_key, bultoPreBase);

        const moPre = resolverMoBultoHijoL1(snapshot, u.pre_key);
        const kiloPreEntrada = round2((bultoPreSinMo + moPre) / kilosPre);
        const bultoPreEntrada = kiloPreEntrada * kilosPre;

        const ov = upOverrides.get(u.id) || {};
        const tarifa = ov.tarifa_maquila_default !== undefined ? Number(ov.tarifa_maquila_default) : u.tarifa_maquila_default;
        const merma = ov.merma_default_pct !== undefined ? Number(ov.merma_default_pct) : u.merma_default_pct;
        const unidadesTanda = ov.unidades_por_tanda_default !== undefined
            ? Number(ov.unidades_por_tanda_default)
            : Number(u.unidades_por_tanda_default || 96);

        const extItems = (Array.isArray(u.insumos_fase_externa_json) && u.insumos_fase_externa_json.length > 0)
            ? u.insumos_fase_externa_json
            : (snapshot.recetaBySku.get(u.up_key)?.items || []);

        let cantExt = 0;
        let costoExt = 0;
        let blockedUp = false;
        for (const it of extItems) {
            const cant = Number(it.cantidad || 0);
            if (cant <= 0) continue;
            const c = ingCost.get(Number(it.ingrediente_id)) ?? 0;
            if (c <= 0) {
                const im = snapshot.ingById.get(Number(it.ingrediente_id));
                registrarCostoCero(u.articulo_kilo_codigo, Number(it.ingrediente_id), im?.nombre, 'UP_FASE_EXTERNA');
                blockedUp = true;
                break;
            }
            cantExt += cant;
            costoExt += cant * c;
        }
        if (blockedUp) continue;

        let nuevoBaseAp = null;
        if (u.modo_rendimiento === 'UNIDADES_POR_TANDA' || u.linea_negocio === 5) {
            const pesoSalida = Number(u.peso_unitario_salida_kg || 0.05);
            const costoMasaEntrada = bultoPreEntrada + costoExt;
            const costoSalidaUn = (costoMasaEntrada + (unidadesTanda * tarifa)) / Math.max(1, unidadesTanda);
            nuevoBaseAp = round2(costoSalidaUn / Math.max(0.001, pesoSalida));
        } else if (u.linea_negocio === 6) {
            const masaEntrada = kilosPre + cantExt;
            const costoPreHorno = bultoPreEntrada + costoExt;
            const masaSalidaHorno = round2(masaEntrada * (1 - (merma / 100)));
            const secosConf = (Array.isArray(u.ingredientes_custom) && u.ingredientes_custom.length > 0)
                ? u.ingredientes_custom
                : (snapshot.recetaBySku.get(u.ap_key)?.items || []);
            let qtySecosTotal = 0;
            let costoSecosTotal = 0;
            for (const s of secosConf) {
                const ratio = Number(s.cantidad || 0);
                if (ratio <= 0) continue;
                const sIngId = Number(s.ingrediente_id);
                const cs = ingCost.get(sIngId) ?? 0;
                if (cs <= 0) {
                    const im = snapshot.ingById.get(sIngId);
                    registrarCostoCero(u.articulo_kilo_codigo, sIngId, im?.nombre, 'LDN_6_POST_HORNO');
                    blockedUp = true;
                    break;
                }
                const qtyS = round3(ratio * masaSalidaHorno);
                qtySecosTotal += qtyS;
                costoSecosTotal += qtyS * cs;
            }
            if (blockedUp) continue;
            const masaFinal = round3(masaSalidaHorno + qtySecosTotal);
            nuevoBaseAp = round2((costoPreHorno + costoSecosTotal + (tarifa * masaFinal)) / Math.max(0.001, masaFinal));
        }

        if (nuevoBaseAp !== null && u.ap_key) {
            artCost.set(u.ap_key, nuevoBaseAp);
            if (u.ingrediente_espejo_id) {
                const moApKilo = resolverMoKiloArticulo(snapshot, u.ap_key);
                const nuevoEsp = round2(nuevoBaseAp + moApKilo);
                ingCost.set(u.ingrediente_espejo_id, nuevoEsp);
                ingUnrounded.set(u.ingrediente_espejo_id, nuevoEsp);
            }
        }
    }

    // 4. LDN 2 (Fracciones con receta) & Packs
    const puentesOUpKeys = new Set([
        ...snapshot.upByApSku.keys(),
        ...snapshot.upByPreSku.keys(),
        ...snapshot.upList.map(u => u.up_key).filter(Boolean),
        ...Array.from(snapshot.mixToPuente.values()).map(m => m.ap_key)
    ]);

    for (const [skuKey, rec] of snapshot.recetaBySku.entries()) {
        if (puentesOUpKeys.has(skuKey)) continue;
        if (!subgrafo.artImpactados.has(skuKey) && !subgrafo.full) continue;
        if (rec.items.length === 0) continue;
        const art = snapshot.artBySku.get(skuKey);
        if (!art || art.receta_dormida === true || (art.es_pack && art.pack_hijo_codigo)) continue;

        let totalRec = 0;
        let blocked = false;
        for (const it of rec.items) {
            if (it.cantidad <= 0) continue;
            const ci = ingCost.get(it.ingrediente_id) ?? 0;
            if (ci <= 0) {
                const im = snapshot.ingById.get(it.ingrediente_id);
                registrarCostoCero(art.articulo_id, it.ingrediente_id, im?.nombre, 'LDN_2_RECETA');
                blocked = true;
                break;
            }
            totalRec += it.cantidad * ci;
        }
        if (!blocked) {
            artUnrounded.set(skuKey, totalRec);
            artCost.set(skuKey, round2(totalRec));
        }
    }

    // Packs que dependen de pack_hijo_codigo
    for (const [skuKey, art] of snapshot.artBySku.entries()) {
        if (!art.es_pack || !art.pack_hijo_codigo) continue;
        if (!subgrafo.artImpactados.has(skuKey) && !subgrafo.full) continue;
        const hijoKey = normSku(art.pack_hijo_codigo);
        if (bloqueadosCostoCero.has(hijoKey)) {
            registrarCostoCero(art.articulo_id, 0, art.pack_hijo_codigo, 'PACK_HIJO_BLOQUEADO');
            continue;
        }
        const hijoBase = artUnrounded.get(hijoKey) ?? artCost.get(hijoKey);
        if (hijoBase !== undefined) {
            const moHijoL1 = resolverMoBultoHijoL1(snapshot, hijoKey);
            const l1HijoRow = (snapshot.listaArticulosBySku.get(hijoKey) || []).find(r => r.lista_id === 1);
            const insHijo = l1HijoRow ? resolverInsumosLista(snapshot, l1HijoRow, artCost) : 0;
            const packUnrounded = (hijoBase + moHijoL1 + insHijo) * Math.max(1, art.pack_unidades);
            artUnrounded.set(skuKey, packUnrounded);
            artCost.set(skuKey, round2(packUnrounded));
        }
    }

    // 4c. Desarme Top-Down (Unidad suelta derivada de Pack cerrado: costo_pack / origen_desarme_unidades)
    for (const [skuKey, art] of snapshot.artBySku.entries()) {
        if (!art.origen_desarme_pack_codigo || Number(art.origen_desarme_unidades || 0) < 2) continue;
        if (!subgrafo.artImpactados.has(skuKey) && !subgrafo.full) continue;
        const packKey = normSku(art.origen_desarme_pack_codigo);
        if (bloqueadosCostoCero.has(packKey)) {
            registrarCostoCero(art.articulo_id, 0, art.origen_desarme_pack_codigo, 'DESARME_PACK_BLOQUEADO');
            continue;
        }
        const packBase = artUnrounded.get(packKey) ?? artCost.get(packKey);
        if (packBase !== undefined && Number(packBase) > 0) {
            const unitUnrounded = Number(packBase) / Math.max(2, Number(art.origen_desarme_unidades));
            artUnrounded.set(skuKey, unitUnrounded);
            artCost.set(skuKey, round2(unitUnrounded));
        }
    }

    // 5. LDN 8 Combos
    for (const [comboKey, comps] of snapshot.comboCompsPorSku.entries()) {
        if (!subgrafo.artImpactados.has(comboKey) && !subgrafo.full) continue;
        let suma = 0;
        let blocked = false;
        for (const comp of comps) {
            if (bloqueadosCostoCero.has(comp.componente_key)) {
                registrarCostoCero(comboKey, 0, comp.componente_articulo_id, 'COMBO_HIJO_BLOQUEADO');
                blocked = true;
                break;
            }
            const c = artCost.get(comp.componente_key);
            if (c === undefined) { blocked = true; break; }
            suma += c * comp.cantidad;
        }
        if (!blocked) {
            artUnrounded.set(comboKey, suma);
            artCost.set(comboKey, round2(suma));
        }
    }

    return { puentesOUpKeys };
}

/**
 * Calcula únicamente los costos vivos del catálogo completo en memoria (100% solo lectura),
 * identificando artículos derivados (recetas, packs, combos, UPs) para evitar falsos positivos
 * contra costos base fósiles en bunker_articulos.
 */
async function calcularCostosVivosCatalogo(runner = defaultPool, snapshotOverride = null) {
    const q = runner || defaultPool;
    const snapshot = snapshotOverride || await cargarSnapshotGrafo(q);

    const ingCost = new Map();
    for (const [id, ing] of snapshot.ingById.entries()) {
        ingCost.set(id, ing.costo_patron);
    }
    const ingUnrounded = new Map(ingCost);

    const artCost = new Map();
    const artUnrounded = new Map();
    for (const [skuK, art] of snapshot.artBySku.entries()) {
        artCost.set(skuK, art.costo_base);
        artUnrounded.set(skuK, art.costo_base);
    }

    const fullSubgrafo = {
        full: true,
        ingImpactados: new Set(snapshot.ingById.keys()),
        mixImpactados: new Set(snapshot.mixesById.keys()),
        upImpactadas: new Set(snapshot.upList.map(u => u.id)),
        artImpactados: new Set(snapshot.artBySku.keys())
    };
    const bloqueadosCostoCero = new Set();
    propagarCostosEnMemoria(snapshot, fullSubgrafo, {
        ingCost,
        ingUnrounded,
        artCost,
        artUnrounded,
        bloqueadosCostoCero
    });

    const esDerivadoSet = new Set();
    for (const [skuKey, art] of snapshot.artBySku.entries()) {
        if (art.receta_dormida === true) continue;
        const ldnSku = clasificarLdnArticulo(snapshot, skuKey);
        if (
            ldnSku !== 'LDN_1'
            || snapshot.recetaBySku.has(skuKey)
            || Boolean(art.es_pack && art.pack_hijo_codigo)
            || Boolean(art.origen_desarme_pack_codigo && Number(art.origen_desarme_unidades || 0) >= 2)
            || Boolean(art.es_combo || snapshot.comboCompsPorSku.has(skuKey))
            || snapshot.upByApSku.has(skuKey)
            || snapshot.upByPreSku.has(skuKey)
        ) {
            esDerivadoSet.add(skuKey);
        }
    }

    return {
        snapshot,
        ingCost,
        ingUnrounded,
        artCost,
        artUnrounded,
        bloqueadosCostoCero,
        esDerivadoSet,
        resolverInsumosLista
    };
}

/**
 * Simula la cascada completa en modo sombra (100% solo lectura, 0 escrituras en DB).
 * Soporta filtros selectivos por LDN, Listas B2B, protección de filas MANUAL y opt-in explícito.
 */
async function simularCascada(runner = defaultPool, disparador = {}, opciones = {}) {
    const q = runner || defaultPool;
    const opts = (opciones && typeof opciones === 'object') ? opciones : {};
    const snapshot = opts.snapshotOverride || await cargarSnapshotGrafo(q);
    const subgrafo = resolverSubgrafoImpactado(snapshot, disparador);

    if (subgrafo.requiere_seleccion_calidad) {
        const prim = subgrafo.calidades_candidatas.find(c => c.es_vinculo_costo_primario) || null;
        return {
            ok: false,
            requiere_seleccion_calidad: true,
            codigo: 'SELECCION_CALIDAD_REQUERIDA',
            articulo_id: subgrafo.articulo_id,
            vinculo_costo_primario_id: prim ? prim.ingrediente_id : null,
            calidades_candidatas: subgrafo.calidades_candidatas,
            mensaje: `El bulto "${subgrafo.articulo_id}" nutre múltiples ingredientes de distinta calidad. Seleccioná explícitamente qué ingrediente recibe la variación para no igualar calidades.`,
            alertas_costo_cero: [],
            cambios: {
                ingredientes: [],
                articulos: [],
                listas_b2b: [],
                listas_manuales_omitidas: [],
                catalogo_nodos: [],
                ofertas_nodos: []
            },
            resumen: { total_cambios: 0, listas_manuales_omitidas: 0 }
        };
    }

    const filtroLdns = normalizarSetLdnsFilter(opts.ldns_seleccionadas ?? disparador.ldns_seleccionadas);
    const filtroListas = normalizarSetListasFilter(opts.listas_seleccionadas ?? disparador.listas_seleccionadas);
    const soloCanalNodos = Boolean(opts.solo_canal_nodos || disparador.solo_canal_nodos);
    const ningunaListaB2B = soloCanalNodos || Boolean(opts.ninguna_lista_b2b || disparador.ninguna_lista_b2b);
    const incluirCanalNodos = soloCanalNodos
        ? true
        : (opts.incluir_canal_nodos !== undefined
            ? Boolean(opts.incluir_canal_nodos)
            : (disparador.incluir_canal_nodos !== undefined ? Boolean(disparador.incluir_canal_nodos) : true));
    const nodosSelRaw = Array.isArray(opts.nodos_seleccionados)
        ? opts.nodos_seleccionados
        : (Array.isArray(disparador.nodos_seleccionados) ? disparador.nodos_seleccionados : null);
    const nodosSeleccionadosSet = nodosSelRaw !== null
        ? new Set(nodosSelRaw.map(Number).filter(n => Number.isFinite(n) && n > 0))
        : null;
    const aplicarCanalNodos = incluirCanalNodos && (nodosSeleccionadosSet === null || nodosSeleccionadosSet.size > 0);
    const sobrescribirManuales = Boolean(opts.sobrescribir_manuales || disparador.sobrescribir_manuales);
    const soloListasActivas = Boolean(opts.solo_listas_activas || disparador.solo_listas_activas);
    const pisoRaw = opts.piso_ganancia_real !== undefined && opts.piso_ganancia_real !== null && opts.piso_ganancia_real !== ''
        ? Number(opts.piso_ganancia_real)
        : (disparador.piso_ganancia_real !== undefined && disparador.piso_ganancia_real !== null && disparador.piso_ganancia_real !== ''
            ? Number(disparador.piso_ganancia_real)
            : NaN);
    const pisoGananciaReal = Number.isFinite(pisoRaw) && pisoRaw >= 0 ? round2(pisoRaw) : GANANCIA_REAL_MINIMA_DEFAULT;
    const articulosExcluidosSet = new Set(
        (Array.isArray(opts.articulos_excluidos) ? opts.articulos_excluidos : (Array.isArray(disparador.articulos_excluidos) ? disparador.articulos_excluidos : []))
            .map(normSku)
            .filter(Boolean)
    );
    const articulosIncluidosRaw = Array.isArray(opts.articulos_incluidos)
        ? opts.articulos_incluidos
        : (Array.isArray(disparador.articulos_incluidos) ? disparador.articulos_incluidos : null);
    const articulosIncluidosSet = articulosIncluidosRaw !== null
        ? new Set(articulosIncluidosRaw.map(normSku).filter(Boolean))
        : null;
    const skuPermitidoPorWhitelist = (skuK) => !articulosIncluidosSet || articulosIncluidosSet.has(normSku(skuK));
    const minDiffPrecio = Number.isFinite(Number(opts.min_diff_precio ?? disparador.min_diff_precio))
        && Number(opts.min_diff_precio ?? disparador.min_diff_precio) > 0
        ? Number(opts.min_diff_precio ?? disparador.min_diff_precio)
        : 0;
    const incluirManualesSet = new Set(
        (Array.isArray(opts.incluir_manuales_ids) ? opts.incluir_manuales_ids : (Array.isArray(disparador.incluir_manuales_ids) ? disparador.incluir_manuales_ids : []))
            .map(Number)
            .filter(n => n > 0)
    );

    const obtenerNombreOficialArt = (skuRaw, fallback = '') => {
        const k = normSku(skuRaw);
        const art = snapshot.artBySku.get(k);
        const dg = art && String(art.descripcion_generada || '').trim();
        const d = art && String(art.descripcion || '').trim();
        return dg || d || String(fallback || skuRaw || '').trim();
    };

    const origenIngPorSku = new Map();
    const obtenerOrigenIngSku = (skuRaw) => {
        const k = normSku(skuRaw);
        if (!origenIngPorSku.has(k)) {
            origenIngPorSku.set(k, resolverOrigenIngredienteSku(snapshot, k));
        }
        return origenIngPorSku.get(k);
    };

    const skuPasaFiltroLdn = (skuK) => {
        if (!filtroLdns) return true;
        return filtroLdns.has(clasificarLdnArticulo(snapshot, skuK));
    };

    const ingCost = new Map();
    for (const [id, ing] of snapshot.ingById.entries()) {
        ingCost.set(id, ing.costo_patron);
    }
    const ingUnrounded = new Map(ingCost);

    const artCost = new Map();
    const artUnrounded = new Map();
    for (const [skuK, art] of snapshot.artBySku.entries()) {
        artCost.set(skuK, art.costo_base);
        artUnrounded.set(skuK, art.costo_base);
    }

    const bloqueadosCostoCero = new Set();
    const alertasCostoCero = [];
    const alertasMapSeen = new Set();
    const registrarCostoCero = (sku, ingId, nombre, contexto, extras = {}) => {
        const skuStr = String(sku || '');
        const skuK = normSku(skuStr);
        const k = `${skuK}#${ingId}#${contexto || ''}`;
        if (extras.bloquearSkuCompleto !== false) {
            bloqueadosCostoCero.add(skuK);
        }
        if (!alertasMapSeen.has(k)) {
            alertasMapSeen.add(k);
            let artNombre = obtenerNombreOficialArt(skuStr, '');
            if (!artNombre || artNombre === skuStr) {
                const mixMatch = /^MIX-(\d+)$/i.exec(skuStr);
                if (mixMatch) {
                    const mixIng = snapshot.ingById.get(Number(mixMatch[1]));
                    if (mixIng && mixIng.nombre) artNombre = `Mix Interno: ${mixIng.nombre}`;
                }
            }
            const laRowsSku = snapshot.listaArticulosBySku.get(skuK) || [];
            const tieneListaActiva = laRowsSku.some(r => r.disponible === true);
            const origenIng = snapshot.artBySku.has(skuK) ? obtenerOrigenIngSku(skuK) : { tiene_receta: false };
            const artMetaZero = snapshot.artBySku.get(skuK);
            const esWipInterno = Boolean(
                (artMetaZero && Number(artMetaZero.familia_id || artMetaZero.propiedades_dinamicas?.familia_id || 0) === 42)
                || skuK.startsWith('PROD')
                || snapshot.upByApSku.has(skuK)
                || snapshot.upByPreSku.has(skuK)
                || (Array.isArray(snapshot.upList) && snapshot.upList.some(u => u.up_key === skuK))
            );
            alertasCostoCero.push({
                sku: skuStr,
                articulo_nombre: artNombre || skuStr,
                ldn: snapshot.artBySku.has(skuK) ? clasificarLdnArticulo(snapshot, skuK) : null,
                ingrediente_id: Number(ingId),
                nombre: String(nombre || `#${ingId}`),
                contexto,
                motivo_humano: extras.motivo_humano || null,
                tiene_lista_activa: tieneListaActiva,
                tiene_receta: Boolean(origenIng.tiene_receta),
                usa_costo_lista_individual: Boolean(extras.usa_costo_lista_individual),
                lista_id: extras.lista_id ? Number(extras.lista_id) : null,
                es_wip_interno: esWipInterno,
                alerta_costo_cero: true
            });
        }
    };

    // Aplicar disparador inicial
    const tipoDisp = String(disparador.tipo || 'FULL_GRAPH').trim().toUpperCase();
    const upOverrides = new Map();
    const tarifaActivaEfectivaPorUsuarioId = new Map();
    for (const [uid, tObj] of (snapshot.tarifaActivaPorUsuarioId?.entries() || [])) {
        tarifaActivaEfectivaPorUsuarioId.set(uid, { ...tObj });
    }
    const tarifaMetaEfectivaById = new Map();
    for (const [tid, tMeta] of (snapshot.tarifaMetaById?.entries() || [])) {
        tarifaMetaEfectivaById.set(tid, { ...tMeta });
    }

    if (tipoDisp === 'INGREDIENTE') {
        const id = Number(disparador.ingrediente_id || 0);
        const val = round2(disparador.nuevo_costo_patron);
        if (snapshot.ingById.has(id)) {
            if (val > 0) {
                ingCost.set(id, val);
                ingUnrounded.set(id, Number(disparador.nuevo_costo_patron));
            } else if (soloCanalNodos) {
                const ingMeta = snapshot.ingById.get(id);
                registrarCostoCero(
                    ingMeta?.codigo || `ING-${id}`,
                    id,
                    ingMeta?.nombre || `Ingrediente #${id}`,
                    'NODOS_COSTO_ENTRANTE_NO_POSITIVO'
                );
                ingCost.set(id, 0);
                ingUnrounded.set(id, 0);
            } else if (val >= 0) {
                ingCost.set(id, val);
                ingUnrounded.set(id, Number(disparador.nuevo_costo_patron));
            }
        }
    } else if (tipoDisp === 'ARTICULO_BUNKER') {
        const skuK = normSku(disparador.articulo_id);
        const art = snapshot.artBySku.get(skuK);
        if (art) {
            const nuevoBase = round2(disparador.nuevo_costo_base);
            artCost.set(skuK, nuevoBase);
            artUnrounded.set(skuK, Number(disparador.nuevo_costo_base));
            const kg = Math.max(0.001, art.kilos_unidad || 1);
            const costoKgNuevo = round2(nuevoBase / kg);
            for (const ingId of subgrafo.ingImpactados) {
                const ing = snapshot.ingById.get(ingId);
                if (ing && ing.rol_ingrediente === 'MATERIA_PRIMA' && snapshot.mpToBultos.get(ingId)?.has(skuK)) {
                    ingCost.set(ingId, costoKgNuevo);
                    ingUnrounded.set(ingId, nuevoBase / kg);
                }
            }
        }
    } else if (tipoDisp === 'PARAMETROS_UP') {
        const relId = Number(disparador.relacion_id || 0);
        const espId = Number(disparador.ingrediente_espejo_id || 0);
        const u = snapshot.upList.find(x => (relId > 0 && x.id === relId) || (espId > 0 && x.ingrediente_espejo_id === espId));
        if (u) upOverrides.set(u.id, disparador);
    } else if (tipoDisp === 'TARIFA_MANO_OBRA') {
        const nuevoVh = Number(disparador.nuevo_valor_hora);
        const uidFiltro = disparador.usuario_id ? Number(disparador.usuario_id) : null;
        if (!Number.isFinite(nuevoVh) || nuevoVh <= 0) {
            registrarCostoCero('TARIFA_MO', 0, 'Tarifa de mano de obra <= 0 ignorada en Nodos', 'NODOS_TARIFA_MO_NO_POSITIVA');
        } else {
            for (const [uid, tObj] of tarifaActivaEfectivaPorUsuarioId.entries()) {
                if (!uidFiltro || Number(uid) === uidFiltro) {
                    tObj.valor_hora = round2(nuevoVh);
                    if (tarifaMetaEfectivaById.has(tObj.id)) {
                        tarifaMetaEfectivaById.get(tObj.id).valor_hora = round2(nuevoVh);
                    }
                }
            }
        }
    }

    // 1..5 Propagación compartida en memoria (LDN 4 -> LDN 3 -> LDN 5/6 -> LDN 2/Packs -> LDN 8)
    const mixDirectoOverrideId = (tipoDisp === 'INGREDIENTE'
        && Number(disparador.ingrediente_id || 0) > 0
        && snapshot.mixesById.has(Number(disparador.ingrediente_id))
        && round2(disparador.nuevo_costo_patron) > 0)
        ? Number(disparador.ingrediente_id)
        : null;
    const { puentesOUpKeys } = propagarCostosEnMemoria(snapshot, subgrafo, {
        ingCost,
        ingUnrounded,
        artCost,
        artUnrounded,
        bloqueadosCostoCero,
        upOverrides,
        mixDirectoOverrideId,
        registrarCostoCero
    });

    // 5b. Pre-evaluación unificada del Canal Nodos (MODELO 3 ESCALONES: Costo Único de Producción + Opción A)
    // Se calcula SIEMPRE en modo solo lectura para alimentar `puerta_nodos_estado`,
    // independientemente de si `aplicarCanalNodos` está encendido o retenido por el operador.
    const canonicoNodosPorSku = new Map();
    if (true) {
        const fuentesTarifasSim = {
            tarifaMetaById: tarifaMetaEfectivaById,
            tarifaActivaPorUsuarioId: tarifaActivaEfectivaPorUsuarioId,
            tarifaDefaultId: snapshot.tarifaDefaultId,
            tarifaDefaultHora: snapshot.tarifaDefaultHora
        };

        for (const cat of snapshot.catalogoBySku.values()) {
            const skuKey = cat.sku_key;
            if (cat.es_combo) continue;
            const impactadoPorEnvase = cat.modalidad_operativa !== 'ENVASADO_ORIGEN'
                && cat.insumo_envase_id
                && subgrafo.ingImpactados.has(Number(cat.insumo_envase_id));
            if (
                !subgrafo.full
                && !subgrafo.artImpactados.has(skuKey)
                && !(cat.ingrediente_origen_id && subgrafo.ingImpactados.has(Number(cat.ingrediente_origen_id)))
                && !impactadoPorEnvase
            ) {
                continue;
            }
            if (!skuPasaFiltroLdn(skuKey)) continue;
            if (articulosExcluidosSet.has(skuKey)) continue;
            if (!skuPermitidoPorWhitelist(skuKey)) continue;
            if (bloqueadosCostoCero.has(skuKey)) continue;

            const artCat = snapshot.artBySku.get(skuKey);
            const descOficialCat = obtenerNombreOficialArt(cat.sku_nodo, cat.nombre_publico);
            const ldnCat = clasificarLdnArticulo(snapshot, skuKey);
            const modalidadOp = normalizarModalidadOperativaNodo(cat.modalidad_operativa);
            const kilosUn = Math.max(0.001, Number(artCat?.kilos_unidad || cat.kilos_unidad || 0.25));

            // Escalón 1: ÚNICO costo físico real desde el grafo de producción / bunker_articulos.
            // Sin merma paralela, sin etiqueta paralela, sin tiempos separados de planta.
            let costoUnicoBulto = 0;
            if (artCost.has(skuKey) && Number(artCost.get(skuKey) || 0) > 0) {
                costoUnicoBulto = round2(Number(artCost.get(skuKey)));
            } else if (artCat && Number(artCat.costo_base || 0) > 0) {
                costoUnicoBulto = round2(Number(artCat.costo_base));
            } else if (cat.ingrediente_origen_id && ingCost.has(Number(cat.ingrediente_origen_id))) {
                const ck = Number(ingCost.get(Number(cat.ingrediente_origen_id)) || 0);
                const cEnvFallback = (cat.insumo_envase_id && ingCost.has(Number(cat.insumo_envase_id)))
                    ? Number(ingCost.get(Number(cat.insumo_envase_id)) || 0) * Math.max(0, Number(cat.cantidad_envases_unidad || 1))
                    : Number(cat.costo_envase_aplicado || 0);
                costoUnicoBulto = round2((ck * kilosUn) + (modalidadOp === 'ENVASADO_ORIGEN' ? 0 : cEnvFallback));
            }

            if (costoUnicoBulto <= 0) {
                registrarCostoCero(cat.sku_nodo, cat.ingrediente_origen_id || 0, descOficialCat, 'NODOS_COSTO_UNICO_CERO');
                continue;
            }

            const costoUnico = calcularCostoUnicoProduccionArticulo({
                art: {
                    ...(artCat || {}),
                    porcentaje_iva: artCat?.porcentaje_iva ?? cat.iva_pct ?? 21
                },
                costoBaseVivo: costoUnicoBulto,
                fuentesTarifas: fuentesTarifasSim,
                modalidadOperativa: modalidadOp,
                iibbPct: cat.iibb_pct ?? 4
            });

            const margenRef = Number(cat.margen_lamda_pct ?? 25);
            const precioRefOpA = calcularPrecioBaseTiendaOpA({
                costoMercaderiaYEnvase: costoUnico.costo_mercaderia_y_envase,
                costoManoObra: costoUnico.costo_mano_obra,
                margenLamdaPct: margenRef,
                ivaPct: costoUnico.iva_pct,
                coberturaFiscalMonto: costoUnico.cobertura_fiscal_monto,
                iibbPct: cat.iibb_pct ?? 4
            });

            const precioSugeridoVecinoRef = precioRefOpA.precio_base_nodo_final > 0
                ? Math.round(precioRefOpA.precio_base_nodo_final * (1 + (Number(cat.margen_sugerido_gestor_pct ?? 28) / 100)))
                : 0;
            const costoInsumoKgRef = round2(costoUnico.costo_mercaderia_y_envase / kilosUn);
            const calc = {
                modalidad_operativa: costoUnico.modalidad_operativa,
                costo_insumo_kg: costoInsumoKgRef,
                kilos_unidad: kilosUn,
                merma_fraccionamiento_pct: 0,
                costo_insumo_fraccion: costoUnico.costo_mercaderia_y_envase,
                costo_envase_aplicado: 0,
                costo_etiqueta_aplicado: 0,
                segundos_fraccionamiento: costoUnico.segundos_fraccionamiento,
                valor_hora_aplicado: costoUnico.valor_hora_aplicado,
                costo_mano_obra_aplicado: costoUnico.costo_mano_obra,
                costo_materia_y_empaque: costoUnico.costo_mercaderia_y_envase,
                costo_puro_total: costoUnico.costo_puro_total,
                costo_base_sobrescrito_lista8_kg: round4(costoUnico.costo_mercaderia_y_envase / kilosUn),
                margen_lamda_pct: margenRef,
                iva_pct: costoUnico.iva_pct,
                precio_base_nodo_neto: precioRefOpA.precio_base_nodo_neto,
                precio_base_nodo_final: precioRefOpA.precio_base_nodo_final,
                precio_sugerido_vecino: precioSugeridoVecinoRef
            };

            const cambioCat = Math.abs(calc.precio_base_nodo_final - cat.precio_base_nodo_final) > 0.009
                || Math.abs(calc.costo_puro_total - cat.costo_puro_total) > 0.009
                || Math.abs(calc.costo_mano_obra_aplicado - cat.costo_mano_obra_aplicado) > 0.009
                || Math.abs(Number(cat.merma_fraccionamiento_pct || 0)) > 0.009
                || Math.abs(Number(cat.costo_etiqueta_aplicado || 0)) > 0.009
                || Number(costoUnico.tarifa_colaborador_id || 0) !== Number(cat.tarifa_colaborador_id || 0);

            canonicoNodosPorSku.set(skuKey, {
                cat,
                ldnCat,
                descOficialCat,
                calc,
                costoUnico,
                tarifaResuelta: {
                    tarifa_colaborador_id: costoUnico.tarifa_colaborador_id,
                    valor_hora: costoUnico.valor_hora_aplicado
                },
                incidencias: null,
                cambioCat
            });
        }

        // 5c. Evaluación canónica de Combos LDN 8 en Canal Nodos usando costos/bases ya propagados en sus hijos
        const { calcularEstructuraCostosCombo } = require('./combosCompuestosService');
        for (const cat of snapshot.catalogoBySku.values()) {
            const skuKey = cat.sku_key;
            if (!cat.es_combo) continue;
            const comps = snapshot.comboCompsPorSku.get(skuKey) || [];
            if (comps.length < 2) continue;

            const impactadoPorEnvase = cat.insumo_envase_id && subgrafo.ingImpactados.has(Number(cat.insumo_envase_id));
            const impactadoPorHijo = comps.some(c =>
                subgrafo.artImpactados.has(c.componente_key) || canonicoNodosPorSku.has(c.componente_key)
            );
            if (!subgrafo.full && !subgrafo.artImpactados.has(skuKey) && !impactadoPorEnvase && !impactadoPorHijo) {
                continue;
            }
            if (!skuPasaFiltroLdn(skuKey)) continue;
            if (articulosExcluidosSet.has(skuKey)) continue;
            if (!skuPermitidoPorWhitelist(skuKey)) continue;
            if (bloqueadosCostoCero.has(skuKey)) continue;

            const artCombo = snapshot.artBySku.get(skuKey);
            const descOficialCat = obtenerNombreOficialArt(cat.sku_nodo, cat.nombre_publico);

            let bloqueadoHijo = false;
            const compsCalc = [];
            for (const c of comps) {
                const ck = c.componente_key;
                if (bloqueadosCostoCero.has(ck)) {
                    bloqueadoHijo = true;
                    break;
                }
                const canonHijo = canonicoNodosPorSku.get(ck);
                const catHijo = snapshot.catalogoBySku.get(ck);
                const artHijo = snapshot.artBySku.get(ck);
                const la8Hijo = (snapshot.listaArticulosBySku.get(ck) || []).find(
                    r => String(snapshot.listaById.get(r.lista_id)?.canal_comercial || '').toUpperCase() === 'NODOS'
                );

                const costoUnitElab = canonHijo
                    ? Number(canonHijo.calc.costo_puro_total || 0)
                    : ((catHijo && Number(catHijo.costo_puro_total || 0) > 0)
                        ? Number(catHijo.costo_puro_total)
                        : Number(artCost.get(ck) ?? artHijo?.costo_base ?? 0));

                const ivaHijo = Number(artHijo?.porcentaje_iva ?? catHijo?.iva_pct ?? 21);
                let precioBaseHijo = canonHijo
                    ? Number(canonHijo.calc.precio_base_nodo_final || 0)
                    : Number(catHijo?.precio_base_nodo_final || 0);
                if (precioBaseHijo <= 0 && la8Hijo && Number(la8Hijo.precio_final || 0) > 0) {
                    precioBaseHijo = Math.round(Number(la8Hijo.precio_final));
                }
                if (precioBaseHijo <= 0 && costoUnitElab > 0) {
                    precioBaseHijo = Math.round(costoUnitElab * 1.25 * (1 + ivaHijo / 100));
                }

                const cantidad = Math.max(1, Number(c.cantidad || 1));
                compsCalc.push({
                    costo_unitario_elaborado: round2(costoUnitElab),
                    costo_subtotal_elaborado: round2(costoUnitElab * cantidad),
                    precio_base_nodo_hijo: round2(precioBaseHijo),
                    precio_base_subtotal_hijo: round2(precioBaseHijo * cantidad),
                    cantidad
                });
            }
            if (bloqueadoHijo || compsCalc.length < 2) continue;

            let costoEnvaseCombo = Number(cat.costo_envase_aplicado || 0);
            if (cat.insumo_envase_id && ingCost.has(Number(cat.insumo_envase_id))) {
                const cEnv = Number(ingCost.get(Number(cat.insumo_envase_id)) || 0);
                if (cEnv > 0) costoEnvaseCombo = round2(cEnv);
            }

            const tarifaResuelta = resolverTarifaActivaColaborador(
                fuentesTarifasSim,
                cat.tarifa_colaborador_id,
                null
            );

            const estructura = calcularEstructuraCostosCombo({
                componentes: compsCalc,
                modo_precio_combo: cat.modo_precio_combo || 'COSTO_MAS_MARGEN',
                costo_envase_aplicado: costoEnvaseCombo,
                segundos_armado: Number(cat.segundos_fraccionamiento ?? 60),
                valor_hora_aplicado: tarifaResuelta.valor_hora,
                margen_lamda_pct: Number(cat.margen_lamda_pct ?? 25),
                ajuste_comercial_combo_pct: Number(cat.ajuste_comercial_combo_pct ?? 0),
                cargo_pack_combo: Number(cat.cargo_pack_combo ?? 0),
                iva_pct: Number(artCombo?.porcentaje_iva ?? cat.iva_pct ?? 21),
                alicuota_iibb_lamda_pct: Number(cat.iibb_pct ?? 4),
                margen_sugerido_gestor_pct: Number(cat.margen_sugerido_gestor_pct ?? 25),
                precio_manual_override: cat.precio_manual_override
            });

            // Alinear bunker_articulos.costo_base del combo con costo_puro_total canonico
            artUnrounded.set(skuKey, estructura.costo_puro_total);
            artCost.set(skuKey, estructura.costo_puro_total);

            const kilosCombo = Math.max(0.001, Number(cat.kilos_unidad || artCombo?.kilos_unidad || 0.5));
            const costoMateriaYEnvase = round2(estructura.costo_componentes + estructura.costo_envase_aplicado);
            const calcCombo = {
                modalidad_operativa: cat.modalidad_operativa || 'FRACCIONADO_PLANTA',
                costo_insumo_kg: round2(estructura.costo_componentes / kilosCombo),
                kilos_unidad: kilosCombo,
                merma_fraccionamiento_pct: 0,
                costo_insumo_fraccion: estructura.costo_componentes,
                costo_envase_aplicado: estructura.costo_envase_aplicado,
                costo_etiqueta_aplicado: 0,
                segundos_fraccionamiento: estructura.segundos_fraccionamiento,
                valor_hora_aplicado: estructura.valor_hora_aplicado,
                costo_mano_obra_aplicado: estructura.costo_mano_obra_aplicado,
                costo_materia_y_empaque: costoMateriaYEnvase,
                costo_puro_total: estructura.costo_puro_total,
                costo_base_sobrescrito_lista8_kg: round4(costoMateriaYEnvase / kilosCombo),
                margen_lamda_pct: estructura.margen_markup_efectivo_pct,
                iva_pct: estructura.iva_pct,
                precio_base_nodo_neto: estructura.precio_base_nodo_neto,
                precio_base_nodo_final: estructura.precio_base_nodo_final,
                precio_sugerido_vecino: estructura.precio_sugerido_vecino
            };

            const cambioCat = Math.abs(calcCombo.precio_base_nodo_final - cat.precio_base_nodo_final) > 0.009
                || Math.abs(calcCombo.costo_puro_total - cat.costo_puro_total) > 0.009
                || Math.abs(calcCombo.costo_mano_obra_aplicado - cat.costo_mano_obra_aplicado) > 0.009
                || Math.abs(calcCombo.costo_envase_aplicado - cat.costo_envase_aplicado) > 0.009
                || Number(tarifaResuelta.tarifa_colaborador_id || 0) !== Number(cat.tarifa_colaborador_id || 0);

            canonicoNodosPorSku.set(skuKey, {
                cat,
                ldnCat: 'LDN_8',
                descOficialCat,
                calc: calcCombo,
                costoUnico: {
                    modalidad_operativa: calcCombo.modalidad_operativa,
                    costo_mercaderia_y_envase: costoMateriaYEnvase,
                    costo_mano_obra: estructura.costo_mano_obra_aplicado,
                    costo_puro_total: estructura.costo_puro_total,
                    minutos_mano_obra: round4(estructura.segundos_fraccionamiento / 60),
                    segundos_fraccionamiento: estructura.segundos_fraccionamiento,
                    tarifa_colaborador_id: tarifaResuelta.tarifa_colaborador_id,
                    valor_hora_aplicado: estructura.valor_hora_aplicado,
                    iva_pct: estructura.iva_pct,
                    cobertura_fiscal_monto: 0
                },
                comboCompsCalc: compsCalc,
                tarifaResuelta,
                incidencias: null,
                cambioCat,
                esCombo: true
            });
        }
    }

    // 6. Listas B2B (public.bunker_lista_articulos) — protección explícita de filas MANUAL y costo $0
    const cambiosListas = [];
    const sincronizacionTecnicaListasApagadas = [];
    const listasManualesOmitidas = [];
    const alertasGananciaBaja = [];
    const alertasEnSuspenso = [];
    const alertasNodosEnSuspenso = [];
    const filasNodosSuspensoKeys = new Set();
    const inconsistenciasEstructurales = [];
    const precioNuevoPorListaYSku = new Map();
    const origenBaseMemo = new Map();

    const construirSetSkusComercialmenteActivos = (snap) => {
        const set = new Set();
        for (const [skuK, rows] of snap.listaArticulosBySku.entries()) {
            if (rows.some(r => r.disponible === true && String(snap.listaById.get(r.lista_id)?.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS')) {
                set.add(skuK);
            }
        }
        for (const cat of snap.catalogoBySku.values()) {
            const ofs = snap.ofertasPorCatalogoId.get(cat.id) || [];
            if (ofs.some(o => o.publicado_tienda === true && o.habilitado_lamda !== false)) {
                set.add(cat.sku_key);
            }
        }
        return set;
    };

    const evaluarCriteriosCostoIngredientes = (snap, skusActivosSet) => {
        const activosSet = skusActivosSet || construirSetSkusComercialmenteActivos(snap);
        const lista = [];
        const porIngId = new Map();
        const ahoraMs = Date.now();
        const MS_DIA = 86400000;

        for (const ing of snap.ingById.values()) {
            if (ing.activo === false) continue;
            const fuenteTipo = String(ing.costo_fuente_tipo || 'BULTO_PRIMARIO').toUpperCase();
            const esEspecial = fuenteTipo === 'REPOSICION_PROVEEDOR' || fuenteTipo === 'MANUAL_DIRECCION';
            const bultos = snap.mpBultosDetalleByIngId ? (snap.mpBultosDetalleByIngId.get(ing.id) || []) : [];
            const tieneDecisionExplicita = Boolean(ing.costo_fuente_actualizado_en);
            const esMultiCalibre = bultos.length >= 2;
            const esMateriaPrima = !ing.es_insumo && String(ing.rol_ingrediente || 'MATERIA_PRIMA').toUpperCase() === 'MATERIA_PRIMA';

            if (!(esMultiCalibre && esMateriaPrima) && !esEspecial && !tieneDecisionExplicita) {
                continue;
            }

            const prims = bultos.filter(b => b.es_primario);
            const primario = prims.length === 1
                ? prims[0]
                : (bultos.length === 1 ? bultos[0] : (prims[0] || null));
            const snapObj = (ing.costo_fuente_snapshot_json && typeof ing.costo_fuente_snapshot_json === 'object')
                ? ing.costo_fuente_snapshot_json
                : {};
            const snapStocks = (snapObj.bultos_stock && typeof snapObj.bultos_stock === 'object') ? snapObj.bultos_stock : null;
            const snapCostos = (snapObj.bultos_costo_kg && typeof snapObj.bultos_costo_kg === 'object') ? snapObj.bultos_costo_kg : null;

            const diasRevision = (ing.costo_fuente_revision_dias !== null && ing.costo_fuente_revision_dias !== undefined)
                ? Number(ing.costo_fuente_revision_dias)
                : (esEspecial ? 30 : null);
            const fechaDecMs = ing.costo_fuente_actualizado_en ? new Date(ing.costo_fuente_actualizado_en).getTime() : null;
            const diasDesdeDecision = (fechaDecMs && Number.isFinite(fechaDecMs))
                ? Math.max(0, Math.floor((ahoraMs - fechaDecMs) / MS_DIA))
                : null;
            const fechaVencimiento = (fechaDecMs && Number.isFinite(fechaDecMs) && diasRevision && diasRevision > 0)
                ? new Date(fechaDecMs + (diasRevision * MS_DIA)).toISOString()
                : null;

            const motivosRevision = [];
            const activoSkuKey = primario ? primario.sku_key : null;
            const hermanosConStock = bultos.filter(b => b.sku_key !== activoSkuKey && Number(b.stock_bultos || 0) > 0);
            let alertaStockCorta = null;

            if (fuenteTipo === 'BULTO_PRIMARIO' && primario && Number(primario.stock_bultos || 0) <= 0) {
                const stockPrevioEnDec = snapObj.bulto_stock_en_decision !== undefined && snapObj.bulto_stock_en_decision !== null
                    ? Number(snapObj.bulto_stock_en_decision)
                    : null;
                if (hermanosConStock.length > 0) {
                    const h0 = hermanosConStock[0];
                    alertaStockCorta = `Bulto activo ${primario.sku} sin stock · ${h0.sku} tiene ${h0.stock_bultos} ${h0.stock_bultos === 1 ? 'bulto' : 'bultos'}`;
                    motivosRevision.push({
                        codigo: 'STOCK_BULTO_ACTIVO_AGOTADO',
                        etiqueta: 'Bulto activo sin stock',
                        mensaje: alertaStockCorta
                    });
                } else if (stockPrevioEnDec !== null && stockPrevioEnDec > 0) {
                    alertaStockCorta = `Bulto activo ${primario.sku} agotado (antes ${stockPrevioEnDec})`;
                    motivosRevision.push({
                        codigo: 'STOCK_BULTO_ACTIVO_AGOTADO',
                        etiqueta: 'Bulto activo agotado',
                        mensaje: alertaStockCorta
                    });
                }
            }

            if (snapStocks) {
                for (const b of bultos) {
                    if (fuenteTipo === 'BULTO_PRIMARIO' && b.sku_key === activoSkuKey) continue;
                    const stockPrev = snapStocks[b.sku_key] !== undefined ? Number(snapStocks[b.sku_key] || 0) : null;
                    const stockAct = Number(b.stock_bultos || 0);
                    if (stockPrev !== null && stockPrev <= 0 && stockAct > 0) {
                        motivosRevision.push({
                            codigo: 'INGRESO_STOCK_HERMANO',
                            etiqueta: 'Ingresó stock',
                            mensaje: `Ingresó stock en ${b.sku} (${stockAct} ${stockAct === 1 ? 'bulto' : 'bultos'})`
                        });
                    }
                }
            }

            if (fuenteTipo === 'BULTO_PRIMARIO' && primario && primario.costo_kg > 0) {
                const costoPrevEnDec = snapObj.bulto_costo_kg_en_decision !== undefined && snapObj.bulto_costo_kg_en_decision !== null
                    ? Number(snapObj.bulto_costo_kg_en_decision)
                    : null;
                if (Math.abs(primario.costo_kg - ing.costo_patron) > 0.50) {
                    motivosRevision.push({
                        codigo: 'CAMBIO_COSTO_ENTRADA',
                        etiqueta: 'Cambió costo',
                        mensaje: `${primario.sku} está en $${round2(primario.costo_kg)}/kg vs patrón $${round2(ing.costo_patron)}/kg`
                    });
                } else if (costoPrevEnDec !== null && costoPrevEnDec > 0 && Math.abs(primario.costo_kg - costoPrevEnDec) > 0.50) {
                    motivosRevision.push({
                        codigo: 'CAMBIO_COSTO_ENTRADA',
                        etiqueta: 'Cambió costo',
                        mensaje: `${primario.sku} pasó de $${round2(costoPrevEnDec)}/kg a $${round2(primario.costo_kg)}/kg`
                    });
                }
            } else if (esEspecial) {
                let cambioDetectado = false;
                if (snapCostos) {
                    for (const b of bultos) {
                        const prevKg = snapCostos[b.sku_key] !== undefined ? Number(snapCostos[b.sku_key] || 0) : null;
                        if (prevKg !== null && prevKg > 0 && b.costo_kg > 0 && Math.abs(b.costo_kg - prevKg) > 0.50) {
                            motivosRevision.push({
                                codigo: 'CAMBIO_COSTO_ENTRADA',
                                etiqueta: 'Cambió costo de entrada',
                                mensaje: `${b.sku} pasó de $${round2(prevKg)}/kg a $${round2(b.costo_kg)}/kg`
                            });
                            cambioDetectado = true;
                            break;
                        }
                    }
                }
                if (!cambioDetectado && primario && snapObj.bulto_costo_kg_en_decision > 0 && primario.costo_kg > 0) {
                    const prevP = Number(snapObj.bulto_costo_kg_en_decision);
                    if (Math.abs(primario.costo_kg - prevP) > 0.50) {
                        motivosRevision.push({
                            codigo: 'CAMBIO_COSTO_ENTRADA',
                            etiqueta: 'Cambió costo de entrada',
                            mensaje: `${primario.sku} pasó de $${round2(prevP)}/kg a $${round2(primario.costo_kg)}/kg`
                        });
                    }
                }
            }

            if (diasRevision !== null && diasRevision > 0 && diasDesdeDecision !== null && diasDesdeDecision >= diasRevision) {
                motivosRevision.push({
                    codigo: 'PLAZO_REVISION_VENCIDO',
                    etiqueta: 'Plazo vencido',
                    mensaje: `Han pasado ${diasDesdeDecision} días desde la última decisión (plazo: ${diasRevision} d)`
                });
            }

            const estadoSalud = motivosRevision.length > 0 ? 'REVISAR' : 'VIGENTE';

            const subIng = resolverSubgrafoImpactado(snap, { tipo: 'INGREDIENTE', ingrediente_id: ing.id });
            let skusActivosAfectados = 0;
            for (const sKey of subIng.artImpactados) {
                if (activoSkuKey && sKey === activoSkuKey) continue;
                if (activosSet.has(sKey)) skusActivosAfectados += 1;
            }

            let origenLabel = '';
            if (fuenteTipo === 'BULTO_PRIMARIO') {
                origenLabel = primario ? `${primario.sku}` : 'Sin bulto primario';
            } else if (fuenteTipo === 'REPOSICION_PROVEEDOR') {
                origenLabel = snapObj.proveedor_nombre
                    ? `Reposición · ${snapObj.proveedor_nombre}`
                    : (snapObj.origen_label || 'Reposición proveedor');
            } else {
                origenLabel = 'Manual dirección';
            }

            const item = {
                ingrediente_id: ing.id,
                codigo: ing.codigo || null,
                nombre: ing.nombre,
                rol_ingrediente: ing.rol_ingrediente,
                costo_patron_actual: round2(ing.costo_patron),
                costo_fuente_tipo: fuenteTipo,
                costo_fuente_detalle: ing.costo_fuente_detalle || null,
                costo_fuente_usuario: ing.costo_fuente_usuario || null,
                costo_fuente_actualizado_en: ing.costo_fuente_actualizado_en || null,
                costo_fuente_revision_dias: diasRevision,
                dias_desde_decision: diasDesdeDecision,
                fecha_vencimiento: fechaVencimiento,
                origen_label: origenLabel,
                tiene_multi_bultos: esMultiCalibre,
                bulto_primario_sku: primario ? primario.sku : null,
                bulto_primario_costo_kg: primario ? primario.costo_kg : 0,
                bulto_primario_stock: primario ? primario.stock_bultos : 0,
                bultos: bultos.map(b => ({
                    sku: b.sku,
                    nombre: b.nombre,
                    es_primario: b.es_primario,
                    kilos_unidad: b.kilos_unidad,
                    costo_base: b.costo_base,
                    costo_kg: b.costo_kg,
                    stock_bultos: b.stock_bultos
                })),
                hermanos_con_stock_count: hermanosConStock.length,
                alerta_stock_corta: alertaStockCorta,
                motivos_revision: motivosRevision,
                estado_salud: estadoSalud,
                skus_activos_count: skusActivosAfectados,
                snapshot_meta: snapObj
            };
            lista.push(item);
            porIngId.set(ing.id, item);
        }

        lista.sort((a, b) => {
            if ((a.estado_salud === 'REVISAR') !== (b.estado_salud === 'REVISAR')) {
                return a.estado_salud === 'REVISAR' ? -1 : 1;
            }
            if (b.skus_activos_count !== a.skus_activos_count) return b.skus_activos_count - a.skus_activos_count;
            return String(a.nombre || '').localeCompare(String(b.nombre || ''));
        });

        const paraRevisar = lista.filter(x => x.estado_salud === 'REVISAR');
        return {
            lista,
            porIngId,
            total: lista.length,
            para_revisar_count: paraRevisar.length
        };
    };

    const skusComercialmenteActivosSetEval = subgrafo.full
        ? construirSetSkusComercialmenteActivos(snapshot)
        : null;
    const criteriosEval = subgrafo.full
        ? evaluarCriteriosCostoIngredientes(snapshot, skusComercialmenteActivosSetEval)
        : { lista: [], porIngId: new Map(), total: 0, para_revisar_count: 0 };

    const construirOrigenCostoDetalle = (skuKey, artObj, kilosVal, cBaseKgAct, cBaseKgNvo) => {
        if (!origenBaseMemo.has(skuKey)) {
            const rec = snapshot.recetaBySku.get(skuKey) || null;
            const comboComps = snapshot.comboCompsPorSku.get(skuKey) || null;
            const kilosFicha = Number(artObj.kilos_unidad || kilosVal || 0);
            const familiaIdArt = Number(artObj.familia_id || artObj.propiedades_dinamicas?.familia_id || 0);
            let tipo = 'FICHA_BUNKER';
            let recetaId = null;
            let kilosRecetaMp = 0;
            let descalceKilos = false;
            let formulaResumen = `Ficha Búnker (${kilosFicha > 0 ? `${round2(kilosFicha)} kg` : 'sin kg'})`;

            if (artObj.es_pack && artObj.pack_hijo_codigo) {
                tipo = 'PACK';
                const hijoNom = obtenerNombreOficialArt(artObj.pack_hijo_codigo, '');
                const hijoLabel = hijoNom && hijoNom !== artObj.pack_hijo_codigo ? ` ${hijoNom}` : '';
                formulaResumen = `Pack ${artObj.pack_unidades || 1} × [${artObj.pack_hijo_codigo}]${hijoLabel}`;
            } else if (artObj.origen_desarme_pack_codigo && Number(artObj.origen_desarme_unidades || 0) >= 2) {
                tipo = 'DESARME_PACK';
                const packNom = obtenerNombreOficialArt(artObj.origen_desarme_pack_codigo, '');
                const packLabel = packNom && packNom !== artObj.origen_desarme_pack_codigo ? ` ${packNom}` : '';
                formulaResumen = `Desarme [${artObj.origen_desarme_pack_codigo}]${packLabel} ÷ ${artObj.origen_desarme_unidades} u.`;
            } else if (artObj.es_combo || (Array.isArray(comboComps) && comboComps.length > 0)) {
                tipo = 'COMBO';
                const compsTxt = (comboComps || []).slice(0, 4)
                    .map(cc => `${cc.cantidad}×[${cc.componente_articulo_id}]`)
                    .join(' + ');
                const extraC = (comboComps || []).length > 4 ? ` + ${(comboComps || []).length - 4} más` : '';
                formulaResumen = compsTxt ? `Combo: ${compsTxt}${extraC}` : 'Combo de artículos';
            } else if (rec && artObj.receta_dormida !== true && Array.isArray(rec.items) && rec.items.length > 0) {
                tipo = 'RECETA';
                recetaId = rec.id;
                const alimentos = [];
                const insumos = [];
                for (const it of rec.items) {
                    const meta = snapshot.ingById.get(Number(it.ingrediente_id));
                    const esIns = Boolean(meta && (meta.es_insumo === true || String(meta.rol_ingrediente || '').toUpperCase() === 'INSUMO_EMPAQUE'));
                    const u = String(it.unidad_medida || '').trim().toLowerCase();
                    const cant = Number(it.cantidad || 0);
                    if (!esIns) {
                        if (['kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos'].includes(u)) kilosRecetaMp += cant;
                        else if (['g', 'gr', 'grs', 'gramo', 'gramos'].includes(u)) kilosRecetaMp += cant / 1000;
                        alimentos.push({ it, meta });
                    } else {
                        insumos.push({ it, meta });
                    }
                }
                const ordenados = [...alimentos, ...insumos];
                const fmtItem = ({ it, meta }) => {
                    const nom = meta?.nombre || it.nombre_ingrediente || `#${it.ingrediente_id}`;
                    const uShort = String(it.unidad_medida || '').trim() || 'u';
                    const idTag = it.ingrediente_id ? `#${it.ingrediente_id} ` : '';
                    return `${Number(it.cantidad || 0)} ${uShort} ${idTag}${nom}`;
                };
                const parts = ordenados.slice(0, 4).map(fmtItem);
                const extraR = ordenados.length > 4 ? ` + ${ordenados.length - 4} más` : '';
                formulaResumen = `Receta #${rec.id}: ${parts.join(' + ')}${extraR}`;
                if (familiaIdArt !== 42 && kilosFicha > 0 && kilosRecetaMp > 0) {
                    const diffAbs = Math.abs(kilosRecetaMp - kilosFicha);
                    if (diffAbs > 0.05 && (diffAbs / kilosFicha) > 0.35) {
                        descalceKilos = true;
                    }
                }
            } else {
                const candsMp = snapshot.bultoToMps.get(skuKey);
                const arrMp = candsMp ? Array.from(candsMp.values()) : [];
                const primMp = arrMp.find(c => c.es_vinculo_costo_primario) || arrMp[0];
                const sufijoDormida = artObj.receta_dormida ? ' · Receta dormida' : '';
                const sufijoMp = primMp ? ` · Vínculo #${primMp.ingrediente_id} ${primMp.nombre}` : '';
                formulaResumen = `Ficha Búnker (${kilosFicha > 0 ? `${round2(kilosFicha)} kg` : 'sin kg'})${sufijoDormida}${sufijoMp}`;
            }

            const ingOrigenInfo = obtenerOrigenIngSku(skuKey);
            const critIng = (ingOrigenInfo && ingOrigenInfo.ingrediente_id)
                ? criteriosEval.porIngId.get(Number(ingOrigenInfo.ingrediente_id))
                : null;
            const ingMetaOrigen = (ingOrigenInfo && ingOrigenInfo.ingrediente_id)
                ? snapshot.ingById.get(Number(ingOrigenInfo.ingrediente_id))
                : null;

            origenBaseMemo.set(skuKey, {
                tipo,
                receta_id: recetaId,
                kilos_ficha: round2(kilosFicha),
                kilos_receta_mp: round2(kilosRecetaMp),
                descalce_kilos: descalceKilos,
                bunker_updated_at: artObj.updated_at || null,
                formula_resumen: formulaResumen,
                ingrediente_id: ingOrigenInfo?.ingrediente_id || null,
                ingrediente_nombre: ingOrigenInfo?.ingrediente_nombre || null,
                ingrediente_fuente_tipo: critIng?.costo_fuente_tipo || ingMetaOrigen?.costo_fuente_tipo || null,
                ingrediente_criterio_estado: critIng?.estado_salud || null,
                ingrediente_alerta_stock_corta: critIng?.alerta_stock_corta || null
            });
        }

        const base = origenBaseMemo.get(skuKey);
        const costoKgAct = round2(cBaseKgAct || 0);
        const costoKgNvo = round2(cBaseKgNvo || 0);
        const costoBultoAct = round2((cBaseKgAct || 0) * kilosVal);
        const costoBultoNvo = round2((cBaseKgNvo || 0) * kilosVal);
        const diffCostoPct = costoBultoAct > 0
            ? round2(((costoBultoNvo - costoBultoAct) / costoBultoAct) * 100)
            : null;
        return {
            ...base,
            costo_kg_actual_lista: costoKgAct,
            costo_kg_nuevo: costoKgNvo,
            costo_bulto_actual_lista: costoBultoAct,
            costo_bulto_nuevo: costoBultoNvo,
            diff_costo_pct: diffCostoPct
        };
    };

    for (const skuKey of subgrafo.artImpactados) {
        const art = snapshot.artBySku.get(skuKey);
        if (!art) continue;
        const ldnSku = clasificarLdnArticulo(snapshot, skuKey);
        const ldnPermitida = !filtroLdns || filtroLdns.has(ldnSku);
        const nuevoCostoBulto = artCost.get(skuKey) ?? art.costo_base;
        const nuevoCostoUnrounded = artUnrounded.get(skuKey) ?? nuevoCostoBulto;
        const viejoCostoBulto = art.costo_base;
        const cambioBaseArt = Math.abs(nuevoCostoBulto - viejoCostoBulto) > 0.009;
        const kilos = Math.max(0.001, art.kilos_unidad || 1);
        const baseKiloCalc = nuevoCostoUnrounded / kilos;
        const baseKiloSobNew = round4(nuevoCostoBulto / kilos);
        const laRows = snapshot.listaArticulosBySku.get(skuKey) || [];
        const origenIng = obtenerOrigenIngSku(skuKey);

        // Guarda 1: Bloqueo LDN 1 cuando bunker_articulos.costo_base <= 0 (ej. EMB-P2VF21 con Costo Lista individual)
        if (ldnSku === 'LDN_1' && nuevoCostoBulto <= 0 && laRows.length > 0) {
            const algunaConCostoLista = laRows.some(
                r => r.costo_base_sobrescrito !== null && Number(r.costo_base_sobrescrito) > 0
            );
            const algunaConPrecioOActiva = laRows.some(
                r => Number(r.precio_final || 0) > 0 || r.disponible === true
            );
            if (algunaConCostoLista || algunaConPrecioOActiva) {
                const motivoHumano = algunaConCostoLista
                    ? 'Ficha base sin costo general (usando Costo Lista individual)'
                    : 'Ficha base sin costo general ($0,00)';
                registrarCostoCero(art.articulo_id, 0, motivoHumano, 'LDN_1_SIN_COSTO_BASE', {
                    motivo_humano: motivoHumano,
                    usa_costo_lista_individual: algunaConCostoLista
                });
            }
        }

        for (const la of laRows) {
            const listaMeta = snapshot.listaById.get(la.lista_id);
            const canalLista = listaMeta?.canal_comercial || 'MAYORISTA';
            const esListaCanalNodos = String(canalLista).toUpperCase() === 'NODOS';
            const canonNodo = esListaCanalNodos ? canonicoNodosPorSku.get(skuKey) : null;
            const insTotal = canonNodo ? 0 : resolverInsumosLista(snapshot, la, artCost);
            const precioBdCmp = esListaCanalNodos ? Math.round(la.precio_final) : round2(la.precio_final);
            const esManual = String(la.modo_calculo || 'AUTOMATIC').trim().toUpperCase() === 'MANUAL';
            const descOficialArt = obtenerNombreOficialArt(la.articulo_numero);

            const filaBloqueada = bloqueadosCostoCero.has(skuKey);
            const esDerivadoDesarme = Boolean(art.origen_desarme_pack_codigo && Number(art.origen_desarme_unidades || 0) >= 2);
            const esDerivadoRecetaOPack = esDerivadoDesarme || (ldnSku !== 'LDN_1' && (
                (snapshot.recetaBySku.has(skuKey) && art.receta_dormida !== true)
                || Boolean(art.es_pack && art.pack_hijo_codigo)
                || Boolean(art.es_combo || snapshot.comboCompsPorSku.has(skuKey))
                || snapshot.upByApSku.has(skuKey)
                || snapshot.upByPreSku.has(skuKey)
            ));
            const sobDifiereDeVivo = la.costo_base_sobrescrito !== null
                && Math.abs(baseKiloSobNew - Number(la.costo_base_sobrescrito)) > 0.009;
            let overrideBaseKg = null;
            if (esDerivadoRecetaOPack && (cambioBaseArt || sobDifiereDeVivo) && la.costo_base_sobrescrito !== null) {
                overrideBaseKg = baseKiloSobNew;
            } else if (!subgrafo.full && cambioBaseArt && la.costo_base_sobrescrito !== null) {
                overrideBaseKg = baseKiloSobNew;
            } else if (
                subgrafo.full
                && !esDerivadoRecetaOPack
                && art.costo_base > 0
                && sobDifiereDeVivo
                && art.updated_at && la.updated_at
                && new Date(art.updated_at).getTime() > new Date(la.updated_at).getTime()
            ) {
                overrideBaseKg = baseKiloSobNew;
            }

            const esCompraDirectaDormida = art.receta_dormida === true;
            const laForCalc = {
                ...la,
                ...(esManual ? { modo_calculo: 'AUTOMATIC' } : {}),
                ...(esCompraDirectaDormida ? { mano_obra_activa: false, costo_tiempo: 0 } : {})
            };
            const resFormula = canonNodo
                ? {
                    omitido_manual: false,
                    precio_final: canonNodo.calc.precio_base_nodo_final,
                    cBaseKg: canonNodo.calc.costo_base_sobrescrito_lista8_kg,
                    ivaPct: canonNodo.calc.iva_pct,
                    baseBulto: canonNodo.calc.costo_materia_y_empaque
                }
                : calcularPrecioB2BLista(laForCalc, kilos, baseKiloCalc, insTotal, overrideBaseKg, {
                    porcentajeIvaArticulo: art.porcentaje_iva,
                    canalComercial: canalLista,
                    compraTieneCreditoFiscal: art.compra_tiene_credito_fiscal,
                    coberturaFiscalInformalActiva: art.cobertura_fiscal_informal_activa,
                    coberturaFiscalInformalModo: art.cobertura_fiscal_informal_modo,
                    coberturaFiscalInformalPct: art.cobertura_fiscal_informal_pct
                });
            const nuevoSob = canonNodo
                ? canonNodo.calc.costo_base_sobrescrito_lista8_kg
                : (overrideBaseKg !== null ? baseKiloSobNew : la.costo_base_sobrescrito);
            const cBaseKgActual = resolverCostoBaseKiloVivoParaFila({
                art,
                la,
                costoGrafoUnrounded: (tipoDisp === 'FULL_GRAPH' && esDerivadoRecetaOPack) ? nuevoCostoUnrounded : null,
                esDerivado: tipoDisp === 'FULL_GRAPH' && esDerivadoRecetaOPack
            });
            const cBaseKgNuevo = Number(resFormula.cBaseKg || 0);

            const estaBloqueadoUniversal = filaBloqueada
                || ((cBaseKgNuevo <= 0 || (resFormula.precio_final <= 0 && precioBdCmp > 0))
                    && (precioBdCmp > 0 || la.disponible === true));

            if (!filaBloqueada && estaBloqueadoUniversal) {
                const motivoUniv = (la.costo_base_sobrescrito !== null && Number(la.costo_base_sobrescrito) <= 0)
                    ? `Costo Lista sobrescrito en $0,00 (${listaMeta?.nombre || `Lista ${la.lista_id}`})`
                    : 'Costo base efectivo en $0,00 (protección anti-baja a $0)';
                registrarCostoCero(art.articulo_id, 0, motivoUniv, 'COSTO_EFECTIVO_CERO', {
                    motivo_humano: motivoUniv,
                    lista_id: la.lista_id,
                    bloquearSkuCompleto: false
                });
            }

            const precioProyectado = (estaBloqueadoUniversal || (esManual && !(sobrescribirManuales || incluirManualesSet.has(la.id))))
                ? precioBdCmp
                : resFormula.precio_final;

            precioNuevoPorListaYSku.set(`${la.lista_id}::${skuKey}`, precioProyectado);

            if (!ldnPermitida) continue;
            if (articulosExcluidosSet.has(skuKey)) continue;
            if (!skuPermitidoPorWhitelist(skuKey)) continue;
            if (esListaCanalNodos) {
                if (!aplicarCanalNodos) continue;
            } else {
                if (ningunaListaB2B) continue;
                if (filtroListas && !filtroListas.has(la.lista_id)) continue;
            }

            const evalActual = evaluarEstadoComercialFila({
                disponible: la.disponible === true,
                precioFinal: precioBdCmp,
                margenGanancia: la.margen_ganancia,
                cBaseKgVivo: cBaseKgActual,
                kilos,
                insumosTotal: insTotal,
                costoTiempo: esCompraDirectaDormida ? 0 : la.costo_tiempo,
                manoObraActiva: esCompraDirectaDormida ? false : (la.mano_obra_activa !== false),
                ivaLista: la.iva,
                modoIva: la.modo_iva,
                porcentajeIvaArticulo: art.porcentaje_iva,
                iibbPct: 4,
                pisoGananciaReal,
                exencionActiva: la.exencion_margen_activa === true,
                exencionCostoRef: la.exencion_margen_costo_base_ref
            });
            const cBaseKgProyectado = estaBloqueadoUniversal ? cBaseKgActual : cBaseKgNuevo;
            const evalNueva = evaluarEstadoComercialFila({
                disponible: la.disponible === true,
                precioFinal: precioProyectado,
                margenGanancia: canonNodo ? canonNodo.calc.margen_lamda_pct : la.margen_ganancia,
                cBaseKgVivo: cBaseKgProyectado,
                kilos,
                insumosTotal: insTotal,
                costoTiempo: canonNodo
                    ? canonNodo.calc.costo_mano_obra_aplicado
                    : (esCompraDirectaDormida ? 0 : la.costo_tiempo),
                manoObraActiva: canonNodo
                    ? (canonNodo.calc.costo_mano_obra_aplicado > 0)
                    : (esCompraDirectaDormida ? false : (la.mano_obra_activa !== false)),
                ivaLista: la.iva,
                modoIva: la.modo_iva,
                porcentajeIvaArticulo: art.porcentaje_iva,
                iibbPct: 4,
                pisoGananciaReal,
                exencionActiva: la.exencion_margen_activa === true,
                exencionCostoRef: la.exencion_margen_costo_base_ref
            });

            if (la.disponible === true && evalActual.en_suspenso) {
                const itemSusp = {
                    lista_articulo_id: la.id,
                    lista_id: la.lista_id,
                    lista_nombre: listaMeta?.nombre || `Lista ${la.lista_id}`,
                    canal_comercial: String(canalLista || 'MAYORISTA').toUpperCase(),
                    es_nodos: esListaCanalNodos,
                    disponible: true,
                    articulo_numero: la.articulo_numero,
                    descripcion_generada: descOficialArt,
                    ldn: ldnSku,
                    kilos_unidad: art.kilos_unidad,
                    modo_calculo: String(la.modo_calculo || 'AUTOMATIC').toUpperCase(),
                    margen_ganancia: round2(la.margen_ganancia),
                    precio_actual: precioBdCmp,
                    precio_nuevo: precioProyectado,
                    costo_bulto_vivo: evalActual.costo_bulto_vivo,
                    costo_tiempo: evalActual.c_tiempo,
                    iva_venta_pct: evalActual.iva_venta_pct,
                    ganancia_real_actual: evalActual.ganancia_real,
                    ganancia_real_nueva: evalNueva.ganancia_real,
                    motivo_suspenso: evalActual.motivo_suspenso,
                    motivo_etiqueta: evalActual.motivo_etiqueta,
                    exencion_caducada: Boolean(evalActual.exencion_caducada),
                    tiene_receta: Boolean(origenIng.tiene_receta),
                    origen_ingrediente_id: origenIng.ingrediente_id,
                    origen_ingrediente_nombre: origenIng.ingrediente_nombre
                };
                alertasEnSuspenso.push(itemSusp);
                if (esListaCanalNodos) {
                    alertasNodosEnSuspenso.push(itemSusp);
                }
            }
            const suspensoBloqueanteNodos = canonNodo
                ? evalNueva.en_suspenso
                : (evalActual.en_suspenso || evalNueva.en_suspenso);
            if (esListaCanalNodos && la.disponible === true && suspensoBloqueanteNodos) {
                filasNodosSuspensoKeys.add(`${la.lista_id}::${skuKey}`);
            }

            // Auditoría global de Ganancia Real < pisoGananciaReal en listas B2B (no NODOS)
            const ganActual = cBaseKgActual > 0 ? { ganancia_real: evalActual.ganancia_real } : null;
            const ganNueva = cBaseKgProyectado > 0 ? { ganancia_real: evalNueva.ganancia_real } : null;

            if (!esListaCanalNodos && (precioBdCmp > 0 || precioProyectado > 0) && cBaseKgProyectado > 0) {
                const ganMinRow = Math.min(
                    ganActual && ganActual.ganancia_real !== null ? ganActual.ganancia_real : Infinity,
                    ganNueva && ganNueva.ganancia_real !== null ? ganNueva.ganancia_real : Infinity
                );
                const ocultoPorSuspensoOExencion = (la.disponible === true && evalActual.en_suspenso) || evalActual.exencion_vigente;
                if (ganMinRow < pisoGananciaReal && !ocultoPorSuspensoOExencion) {
                    alertasGananciaBaja.push({
                        lista_articulo_id: la.id,
                        lista_id: la.lista_id,
                        lista_nombre: listaMeta?.nombre || `Lista ${la.lista_id}`,
                        disponible: Boolean(la.disponible),
                        severidad: la.disponible ? 'PRIMARIA_ACTIVA' : 'SECUNDARIA_APAGADA',
                        articulo_numero: la.articulo_numero,
                        descripcion_generada: descOficialArt,
                        ldn: ldnSku,
                        kilos_unidad: art.kilos_unidad,
                        modo_calculo: String(la.modo_calculo || 'AUTOMATIC').toUpperCase(),
                        margen_ganancia: round2(la.margen_ganancia),
                        precio_actual: precioBdCmp,
                        precio_nuevo: precioProyectado,
                        ganancia_real_actual: ganActual ? ganActual.ganancia_real : null,
                        ganancia_real_nueva: ganNueva ? ganNueva.ganancia_real : null,
                        piso_ganancia_real: pisoGananciaReal,
                        faltante_piso: round2(Math.max(0, pisoGananciaReal - ganMinRow)),
                        tiene_receta: Boolean(origenIng.tiene_receta),
                        origen_ingrediente_id: origenIng.ingrediente_id,
                        origen_ingrediente_nombre: origenIng.ingrediente_nombre
                    });
                }
            }

            if (estaBloqueadoUniversal) continue;
            const ivaObjetivoFila = round2(resFormula.ivaPct ?? la.iva ?? 21);
            const cambioIvaLista = !subgrafo.full && !esManual && (
                Math.abs(ivaObjetivoFila - round2(la.iva ?? ivaObjetivoFila)) > 0.01
                || String(la.modo_iva || 'COMPLETO').toUpperCase() !== 'COMPLETO'
            );
            if (soloListasActivas && !esListaCanalNodos && la.disponible !== true) {
                if (!esManual) {
                    const diffSobTecnico = (nuevoSob !== null && nuevoSob !== undefined)
                        ? Math.abs(Number(nuevoSob) - Number(la.costo_base_sobrescrito ?? 0))
                        : 0;
                    const diffPrecioTecnico = Math.abs(resFormula.precio_final - precioBdCmp);
                    if (diffSobTecnico > 0.009 || diffPrecioTecnico > 0.05 || cambioIvaLista) {
                        sincronizacionTecnicaListasApagadas.push({
                            lista_articulo_id: la.id,
                            lista_id: la.lista_id,
                            articulo_numero: la.articulo_numero,
                            costo_base_sobrescrito_nuevo: nuevoSob,
                            precio_nuevo: resFormula.precio_final,
                            iva_nuevo: ivaObjetivoFila
                        });
                    }
                }
                continue;
            }

            const diffPrecio = Math.abs(resFormula.precio_final - precioBdCmp);

            if (esManual && !(sobrescribirManuales || incluirManualesSet.has(la.id))) {
                if (diffPrecio > 0.009 || !subgrafo.full) {
                    listasManualesOmitidas.push({
                        lista_articulo_id: la.id,
                        lista_id: la.lista_id,
                        lista_nombre: listaMeta?.nombre || `Lista ${la.lista_id}`,
                        canal_comercial: canalLista,
                        ldn: ldnSku,
                        articulo_numero: la.articulo_numero,
                        descripcion_generada: descOficialArt,
                        modo_calculo: 'MANUAL',
                        disponible: Boolean(la.disponible),
                        margen_ganancia: round2(la.margen_ganancia),
                        precio_actual: precioBdCmp,
                        precio_sugerido_formula: resFormula.precio_final,
                        diff_teorica: round2(resFormula.precio_final - precioBdCmp),
                        ganancia_real_actual: ganActual ? ganActual.ganancia_real : null,
                        ganancia_real_nueva: ganNueva ? ganNueva.ganancia_real : null,
                        alerta_ganancia_baja: Boolean(
                            (ganActual && ganActual.ganancia_real < pisoGananciaReal)
                            || (ganNueva && ganNueva.ganancia_real < pisoGananciaReal)
                        ),
                        tiene_receta: Boolean(origenIng.tiene_receta),
                        origen_ingrediente_id: origenIng.ingrediente_id,
                        origen_ingrediente_nombre: origenIng.ingrediente_nombre
                    });
                }
                continue;
            }

            const costoTiempoEfectivoFila = canonNodo
                ? canonNodo.calc.costo_mano_obra_aplicado
                : (esCompraDirectaDormida ? 0 : round2(la.costo_tiempo));
            const manoObraActivaEfectivaFila = canonNodo
                ? (canonNodo.calc.costo_mano_obra_aplicado > 0)
                : (esCompraDirectaDormida ? false : (la.mano_obra_activa !== false));
            const cambioMoListaNodos = Boolean(
                canonNodo && (
                    Math.abs(costoTiempoEfectivoFila - round2(la.costo_tiempo)) > 0.009
                    || manoObraActivaEfectivaFila !== Boolean(la.mano_obra_activa)
                    || Math.abs(round2(canonNodo.calc.margen_lamda_pct) - round2(la.margen_ganancia)) > 0.01
                    || Math.abs(round2(canonNodo.calc.iva_pct) - round2(la.iva ?? 21)) > 0.01
                    || String(la.modo_iva || 'COMPLETO').toUpperCase() !== 'COMPLETO'
                )
            );

            const esRuidoSubCincoCentavos = subgrafo.full
                && !cambioMoListaNodos
                && Math.abs(resFormula.precio_final - precioBdCmp) <= 0.05
                && Math.abs(nuevoCostoBulto - viejoCostoBulto) <= 0.05;
            if (!esRuidoSubCincoCentavos && (subgrafo.full || diffPrecio > 0.009 || (nuevoSob !== la.costo_base_sobrescrito) || cambioMoListaNodos || cambioIvaLista)) {
                const cBaseKgGuardadoLista = (la.costo_base_sobrescrito !== null && la.costo_base_sobrescrito !== undefined && Number(la.costo_base_sobrescrito) > 0)
                    ? Number(la.costo_base_sobrescrito)
                    : cBaseKgActual;
                const origenCostoDetalle = construirOrigenCostoDetalle(skuKey, art, kilos, cBaseKgGuardadoLista, cBaseKgNuevo);
                cambiosListas.push({
                    lista_articulo_id: la.id,
                    lista_id: la.lista_id,
                    lista_nombre: listaMeta?.nombre || `Lista ${la.lista_id}`,
                    canal_comercial: canalLista,
                    disponible: Boolean(la.disponible),
                    ldn: ldnSku,
                    es_combo: Boolean(canonNodo?.esCombo || art.es_combo),
                    tiene_canon_nodo: Boolean(canonNodo),
                    articulo_numero: la.articulo_numero,
                    descripcion_generada: descOficialArt,
                    kilos_unidad: art.kilos_unidad,
                    margen_ganancia: canonNodo ? canonNodo.calc.margen_lamda_pct : round2(la.margen_ganancia),
                    costo_tiempo: costoTiempoEfectivoFila,
                    mano_obra_activa: manoObraActivaEfectivaFila,
                    tarifa_colaborador_id: canonNodo ? canonNodo.tarifaResuelta.tarifa_colaborador_id : la.tarifa_colaborador_id,
                    minutos_mano_obra: canonNodo ? Number((canonNodo.calc.segundos_fraccionamiento / 60).toFixed(4)) : la.minutos_mano_obra,
                    iva_aplicado: ivaObjetivoFila,
                    modo_iva: String(la.modo_iva || 'COMPLETO').toUpperCase(),
                    modo_iva_nuevo: 'COMPLETO',
                    costo_anterior: viejoCostoBulto,
                    costo_nuevo: nuevoCostoBulto,
                    costo_base_sobrescrito_actual: la.costo_base_sobrescrito,
                    costo_base_sobrescrito_nuevo: nuevoSob,
                    precio_actual: precioBdCmp,
                    precio_nuevo: resFormula.precio_final,
                    diff_precio: round2(resFormula.precio_final - precioBdCmp),
                    insumos_total: insTotal,
                    era_manual_sobrescrito: esManual,
                    ganancia_real_actual: ganActual ? ganActual.ganancia_real : null,
                    ganancia_real_nueva: ganNueva ? ganNueva.ganancia_real : null,
                    alerta_ganancia_baja: Boolean(
                        (ganActual && ganActual.ganancia_real < pisoGananciaReal)
                        || (ganNueva && ganNueva.ganancia_real < pisoGananciaReal)
                    ),
                    tiene_receta: Boolean(origenIng.tiene_receta),
                    origen_ingrediente_id: origenIng.ingrediente_id,
                    origen_ingrediente_nombre: origenIng.ingrediente_nombre,
                    origen_costo_detalle: origenCostoDetalle
                });
            }
        }
    }

    const listasNodosIds = Array.from(snapshot.listaById.values())
        .filter(l => String(l.canal_comercial || '').toUpperCase() === 'NODOS')
        .map(l => Number(l.id))
        .sort((a, b) => a - b);
    const defaultNodosListId = listasNodosIds[0] || 8;

    // 7. Canal Nodos Escalón 1 (nodos_articulos_catalogo), Escalón 2 (nodos_ofertas_gestor — multi-lista NODOS)
    // y Estado Consultivo de la Puerta de Nodos (100% solo lectura, visible incluso cuando la compuerta está cerrada).
    const cambiosCatalogoNodos = [];
    const cambiosOfertasNodos = [];
    const puertaPorNodoMap = new Map();
    const ultimaActPorNodoMap = new Map();
    for (const nm of (snapshot.nodosActivos || [])) {
        puertaPorNodoMap.set(Number(nm.id), {
            nodo_id: Number(nm.id),
            codigo_nodo: nm.codigo_nodo,
            slug: nm.slug,
            nombre_marca: nm.nombre_marca,
            margen_lamda_default_pct: Number(nm.margen_lamda_default_pct ?? 25),
            margen_gestor_default_pct: Number(nm.margen_gestor_default_pct ?? 28),
            lista_precio_bunker_id: nm.lista_precio_bunker_id || null,
            incluido_en_seleccion: aplicarCanalNodos && (!nodosSeleccionadosSet || nodosSeleccionadosSet.has(Number(nm.id))),
            ofertas_pendientes: 0,
            ofertas_suben: 0,
            ofertas_bajan: 0,
            variacion_pct_promedio: 0,
            variacion_pct_max: 0,
            ultima_actualizacion_at: null,
            dias_sin_actualizar: null,
            al_dia: true,
            ofertas: []
        });
    }
    const puertaSkusPendientesSet = new Set();

    for (const itemCanon of canonicoNodosPorSku.values()) {
        const { cat, ldnCat, descOficialCat, calc, tarifaResuelta, cambioCat } = itemCanon;
        const skuKey = cat.sku_key;
        const nuevoBaseFinal = calc.precio_base_nodo_final;

        const usaCatalogoPrincipalSuspenso = filasNodosSuspensoKeys.has(`${defaultNodosListId}::${skuKey}`);
        if (usaCatalogoPrincipalSuspenso) {
            continue;
        }

        if (aplicarCanalNodos && (subgrafo.full || cambioCat)) {
            const origenCat = obtenerOrigenIngSku(skuKey);
            cambiosCatalogoNodos.push({
                catalogo_id: cat.id,
                sku_nodo: cat.sku_nodo,
                descripcion_generada: descOficialCat,
                ldn: ldnCat,
                modalidad_operativa: calc.modalidad_operativa,
                costo_insumo_kg_actual: cat.costo_insumo_kg,
                costo_insumo_kg_nuevo: calc.costo_insumo_kg,
                costo_insumo_fraccion_nuevo: calc.costo_insumo_fraccion,
                merma_fraccionamiento_pct_actual: cat.merma_fraccionamiento_pct,
                merma_fraccionamiento_pct_nuevo: calc.merma_fraccionamiento_pct,
                costo_envase_aplicado_nuevo: calc.costo_envase_aplicado,
                costo_etiqueta_aplicado_actual: cat.costo_etiqueta_aplicado,
                costo_etiqueta_aplicado_nuevo: calc.costo_etiqueta_aplicado,
                tarifa_colaborador_id_nuevo: tarifaResuelta.tarifa_colaborador_id,
                valor_hora_aplicado_nuevo: calc.valor_hora_aplicado,
                segundos_fraccionamiento_nuevo: calc.segundos_fraccionamiento,
                costo_mano_obra_aplicado_actual: cat.costo_mano_obra_aplicado,
                costo_mano_obra_aplicado_nuevo: calc.costo_mano_obra_aplicado,
                costo_puro_total_actual: cat.costo_puro_total,
                costo_puro_total_nuevo: calc.costo_puro_total,
                precio_base_nodo_neto_actual: cat.costo_base_nodo_neto,
                precio_base_nodo_neto_nuevo: calc.precio_base_nodo_neto,
                precio_base_nodo_final_actual: cat.precio_base_nodo_final,
                precio_base_nodo_final_nuevo: nuevoBaseFinal,
                precio_sugerido_vecino_nuevo: calc.precio_sugerido_vecino,
                tiene_receta: Boolean(origenCat.tiene_receta),
                origen_ingrediente_id: cat.ingrediente_origen_id || origenCat.ingrediente_id,
                origen_ingrediente_nombre: origenCat.ingrediente_nombre
            });
        }

        const ofertas = snapshot.ofertasPorCatalogoId.get(cat.id) || [];
        for (const ofe of ofertas) {
            const margenLamdaEfectivo = resolverMargenLamdaEfectivoOferta({
                margenLamdaOverridePct: ofe.margen_lamda_override_pct,
                margenLamdaProductoPct: cat.margen_lamda_pct,
                margenLamdaDefaultNodoPct: ofe.margen_lamda_default_pct
            });

            let baseEscalon1Nodo = nuevoBaseFinal;
            if (itemCanon.esCombo) {
                const modoCombo = String(cat.modo_precio_combo || 'COSTO_MAS_MARGEN').toUpperCase();
                if (cat.precio_manual_override !== null && Number(cat.precio_manual_override) > 0) {
                    baseEscalon1Nodo = Math.round(Number(cat.precio_manual_override));
                } else if (modoCombo === 'SUMA_BASES_HIJOS_AJUSTADA') {
                    const compsCombo = snapshot.comboCompsPorSku.get(skuKey) || [];
                    let sumaBasesTienda = 0;
                    for (const cc of compsCombo) {
                        const canonHijo = canonicoNodosPorSku.get(cc.componente_key);
                        if (canonHijo?.costoUnico) {
                            const ofHijo = (snapshot.ofertasPorCatalogoId.get(canonHijo.cat.id) || []).find(x => Number(x.nodo_id) === Number(ofe.nodo_id));
                            const margenHijoEf = resolverMargenLamdaEfectivoOferta({
                                margenLamdaOverridePct: ofHijo?.margen_lamda_override_pct,
                                margenLamdaProductoPct: canonHijo.cat.margen_lamda_pct,
                                margenLamdaDefaultNodoPct: ofe.margen_lamda_default_pct
                            });
                            const bh = calcularPrecioBaseTiendaOpA({
                                costoMercaderiaYEnvase: canonHijo.costoUnico.costo_mercaderia_y_envase,
                                costoManoObra: canonHijo.costoUnico.costo_mano_obra,
                                margenLamdaPct: margenHijoEf,
                                ivaPct: canonHijo.costoUnico.iva_pct,
                                coberturaFiscalMonto: canonHijo.costoUnico.cobertura_fiscal_monto,
                                iibbPct: canonHijo.cat.iibb_pct ?? 4
                            }).precio_base_nodo_final;
                            sumaBasesTienda += bh * Math.max(1, Number(cc.cantidad || 1));
                        } else {
                            const catH = snapshot.catalogoBySku.get(cc.componente_key);
                            const ofH = catH ? (snapshot.ofertasPorCatalogoId.get(catH.id) || []).find(x => Number(x.nodo_id) === Number(ofe.nodo_id)) : null;
                            const bhFallback = Number(ofH?.precio_base_nodo_snapshot || catH?.precio_base_nodo_final || 0);
                            sumaBasesTienda += bhFallback * Math.max(1, Number(cc.cantidad || 1));
                        }
                    }
                    baseEscalon1Nodo = Math.max(1, Math.round((sumaBasesTienda + Number(cat.cargo_pack_combo || 0)) * (1 + Number(cat.ajuste_comercial_combo_pct || 0) / 100)));
                } else {
                    baseEscalon1Nodo = calcularPrecioBaseTiendaOpA({
                        costoMercaderiaYEnvase: itemCanon.costoUnico.costo_mercaderia_y_envase,
                        costoManoObra: itemCanon.costoUnico.costo_mano_obra,
                        margenLamdaPct: margenLamdaEfectivo,
                        ivaPct: itemCanon.costoUnico.iva_pct,
                        coberturaFiscalMonto: 0,
                        iibbPct: cat.iibb_pct ?? 4
                    }).precio_base_nodo_final;
                }
            } else if (itemCanon.costoUnico) {
                baseEscalon1Nodo = calcularPrecioBaseTiendaOpA({
                    costoMercaderiaYEnvase: itemCanon.costoUnico.costo_mercaderia_y_envase,
                    costoManoObra: itemCanon.costoUnico.costo_mano_obra,
                    margenLamdaPct: margenLamdaEfectivo,
                    ivaPct: itemCanon.costoUnico.iva_pct,
                    coberturaFiscalMonto: itemCanon.costoUnico.cobertura_fiscal_monto,
                    iibbPct: cat.iibb_pct ?? 4
                }).precio_base_nodo_final;
            }

            const ivaArticuloEsc2 = (itemCanon.costoUnico?.iva_pct !== undefined && Number.isFinite(Number(itemCanon.costoUnico.iva_pct)))
                ? Number(itemCanon.costoUnico.iva_pct)
                : ((cat.iva_pct !== null && cat.iva_pct !== undefined && Number.isFinite(Number(cat.iva_pct)))
                    ? Number(cat.iva_pct)
                    : ofe.alicuota_iva_margen_pct);

            // Escalón 3: Ley Simbiótica Estricta — siempre PORCENTAJE, jamás congela vidriera ni dispara alerta falsa
            const esc3 = recalcularOfertaSimbioticaPorcentaje({
                baseFinal: baseEscalon1Nodo,
                ofertaPrev: ofe,
                margenDefaultNodo: ofe.margen_gestor_default_pct,
                ivaArticuloPct: ivaArticuloEsc2,
                iibbPct: ofe.alicuota_iibb_margen_pct
            });
            const diffVecino = round2(esc3.precio_tienda - ofe.precio_venta_vecino);
            const diffVecinoPct = ofe.precio_venta_vecino > 0
                ? round2((diffVecino / ofe.precio_venta_vecino) * 100)
                : 0;
            const diffBaseSnap = round2(baseEscalon1Nodo - ofe.precio_base_nodo_snapshot);
            const ofertaPublicadaActiva = ofe.publicado_tienda === true && ofe.habilitado_lamda !== false;

            const nid = Number(ofe.nodo_id);
            if (ofertaPublicadaActiva && ofe.updated_at) {
                const tsOf = new Date(ofe.updated_at).getTime();
                if (Number.isFinite(tsOf) && (!ultimaActPorNodoMap.has(nid) || tsOf > ultimaActPorNodoMap.get(nid))) {
                    ultimaActPorNodoMap.set(nid, tsOf);
                }
            }

            const origenOf = obtenerOrigenIngSku(skuKey);
            const ofertaObj = {
                oferta_id: ofe.id,
                nodo_id: nid,
                nodo_nombre: ofe.nombre_marca,
                lista_precio_bunker_id: ofe.lista_precio_bunker_id,
                catalogo_id: cat.id,
                sku_nodo: cat.sku_nodo,
                descripcion_generada: descOficialCat,
                ldn: ldnCat,
                publicado_tienda: Boolean(ofe.publicado_tienda),
                habilitado_lamda: ofe.habilitado_lamda !== false,
                updated_at: ofe.updated_at || null,
                margen_lamda_efectivo_pct: margenLamdaEfectivo,
                precio_base_nodo_snapshot_actual: ofe.precio_base_nodo_snapshot,
                precio_base_nodo_snapshot_nuevo: baseEscalon1Nodo,
                margen_gestor_pct_preservado: esc3.margen_pct,
                precio_venta_vecino_actual: ofe.precio_venta_vecino,
                precio_venta_vecino_nuevo: esc3.precio_tienda,
                diff_vecino: diffVecino,
                diff_vecino_pct: diffVecinoPct,
                ganancia_unitaria_gestor_actual: ofe.ganancia_unitaria_gestor,
                ganancia_unitaria_gestor_nuevo: esc3.ganancia_neta_nodo,
                retencion_fiscal_unitaria_nueva: esc3.retencion_fiscal_unitaria,
                alerta_cambio_costo: false,
                tiene_receta: Boolean(origenOf.tiene_receta),
                origen_ingrediente_id: cat.ingrediente_origen_id || origenOf.ingrediente_id,
                origen_ingrediente_nombre: origenOf.ingrediente_nombre
            };

            // Registrar en estado consultivo de Puerta de Nodos (solo ofertas activas con variación > $1)
            if (ofertaPublicadaActiva && (Math.abs(diffVecino) > 1.0 || Math.abs(diffBaseSnap) > 1.0)) {
                const entryNodo = puertaPorNodoMap.get(nid);
                if (entryNodo) {
                    entryNodo.ofertas.push(ofertaObj);
                    entryNodo.ofertas_pendientes += 1;
                    if (diffVecino > 1.0 || (Math.abs(diffVecino) <= 1.0 && diffBaseSnap > 1.0)) entryNodo.ofertas_suben += 1;
                    else if (diffVecino < -1.0 || (Math.abs(diffVecino) <= 1.0 && diffBaseSnap < -1.0)) entryNodo.ofertas_bajan += 1;
                    entryNodo.al_dia = false;
                    puertaSkusPendientesSet.add(skuKey);
                }
            }

            if (!aplicarCanalNodos) continue;
            if (nodosSeleccionadosSet && !nodosSeleccionadosSet.has(nid)) continue;

            const cambioBaseOferta = Math.abs(baseEscalon1Nodo - ofe.precio_base_nodo_snapshot) > 0.009 || cambioCat;
            const diffOferta = Math.abs(esc3.precio_tienda - ofe.precio_venta_vecino) > 0.009
                || Math.abs(esc3.ganancia_neta_nodo - ofe.ganancia_unitaria_gestor) > 0.009
                || Math.abs(esc3.margen_pct - ofe.margen_gestor_pct) > 0.009
                || cambioBaseOferta
                || Boolean(ofe.alerta_cambio_costo) === true
                || String(ofe.modo_fijacion_precio || 'PORCENTAJE').toUpperCase() !== 'PORCENTAJE';
            if (subgrafo.full || cambioBaseOferta || diffOferta) {
                cambiosOfertasNodos.push(ofertaObj);
            }
        }
    }

    const ahoraMs = Date.now();
    const porNodoArr = [];
    let totalOfertasPuerta = 0;
    let sumaPctGlobal = 0;
    let nodosConPendientes = 0;
    for (const entry of puertaPorNodoMap.values()) {
        const tsUlt = ultimaActPorNodoMap.get(entry.nodo_id);
        if (tsUlt) {
            entry.ultima_actualizacion_at = new Date(tsUlt).toISOString();
            entry.dias_sin_actualizar = Math.max(0, Math.floor((ahoraMs - tsUlt) / 86400000));
        }
        if (entry.ofertas.length > 0) {
            nodosConPendientes += 1;
            totalOfertasPuerta += entry.ofertas.length;
            let sumPct = 0;
            let maxAbsPct = 0;
            for (const ofItem of entry.ofertas) {
                sumPct += Number(ofItem.diff_vecino_pct || 0);
                sumaPctGlobal += Number(ofItem.diff_vecino_pct || 0);
                if (Math.abs(ofItem.diff_vecino_pct || 0) > Math.abs(maxAbsPct)) {
                    maxAbsPct = Number(ofItem.diff_vecino_pct || 0);
                }
            }
            entry.variacion_pct_promedio = Number((sumPct / entry.ofertas.length).toFixed(1));
            entry.variacion_pct_max = Number(maxAbsPct.toFixed(1));
            entry.ofertas.sort((a, b) => Math.abs(b.diff_vecino_pct || 0) - Math.abs(a.diff_vecino_pct || 0));
        }
        porNodoArr.push(entry);
    }
    porNodoArr.sort((a, b) => {
        if (b.ofertas_pendientes !== a.ofertas_pendientes) return b.ofertas_pendientes - a.ofertas_pendientes;
        return a.nodo_id - b.nodo_id;
    });
    const puertaNodosEstado = {
        total_nodos_activos: porNodoArr.length,
        nodos_con_pendientes: nodosConPendientes,
        total_ofertas_pendientes: totalOfertasPuerta,
        total_skus_pendientes: puertaSkusPendientesSet.size,
        variacion_pct_promedio: totalOfertasPuerta > 0 ? Number((sumaPctGlobal / totalOfertasPuerta).toFixed(1)) : 0,
        por_nodo: porNodoArr
    };

    const umbralDiffListas = minDiffPrecio > 0 ? minDiffPrecio : 0.05;
    const listasB2BFinal = subgrafo.full
        ? cambiosListas.filter(l => Math.abs(l.diff_precio) > umbralDiffListas)
        : cambiosListas;
    const catNodosFinal = subgrafo.full
        ? cambiosCatalogoNodos.filter(c => Math.abs(c.precio_base_nodo_final_nuevo - c.precio_base_nodo_final_actual) > 0.009)
        : cambiosCatalogoNodos;
    const ofeNodosFinal = subgrafo.full
        ? cambiosOfertasNodos.filter(o =>
            Math.abs(o.precio_venta_vecino_nuevo - o.precio_venta_vecino_actual) > 0.009
            || Math.abs(o.precio_base_nodo_snapshot_nuevo - o.precio_base_nodo_snapshot_actual) > 0.009
        )
        : cambiosOfertasNodos;

    const skusConCambioListaActiva = new Set(
        listasB2BFinal
            .filter(l => String(l.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS'
                && l.disponible === true
                && Math.abs(Number(l.diff_precio || 0)) > 1.0)
            .map(l => normSku(l.articulo_numero))
    );
    const skusConCambioNodos = new Set([
        ...catNodosFinal.map(c => normSku(c.sku_nodo)),
        ...ofeNodosFinal.map(o => normSku(o.sku_nodo))
    ]);

    let ingIdsPermitidosPorWhitelist = null;
    if (articulosIncluidosSet !== null) {
        ingIdsPermitidosPorWhitelist = new Set();
        if (tipoDisp === 'INGREDIENTE' && Number(disparador.ingrediente_id || 0) > 0) {
            ingIdsPermitidosPorWhitelist.add(Number(disparador.ingrediente_id));
        }
        for (const skuInc of articulosIncluidosSet) {
            if (articulosExcluidosSet.has(skuInc)) continue;
            const artInc = snapshot.artBySku.get(skuInc);
            const skuRecRef = (artInc && artInc.es_pack && artInc.pack_hijo_codigo)
                ? normSku(artInc.pack_hijo_codigo)
                : skuInc;
            const recInc = snapshot.recetaBySku.get(skuRecRef);
            if (recInc && Array.isArray(recInc.items)) {
                for (const it of recInc.items) {
                    if (Number(it.ingrediente_id) > 0) ingIdsPermitidosPorWhitelist.add(Number(it.ingrediente_id));
                }
            }
            const catInc = snapshot.catalogoBySku.get(skuInc);
            if (catInc && Number(catInc.ingrediente_origen_id) > 0) {
                ingIdsPermitidosPorWhitelist.add(Number(catInc.ingrediente_origen_id));
            }
            if (catInc && Number(catInc.insumo_envase_id) > 0) {
                ingIdsPermitidosPorWhitelist.add(Number(catInc.insumo_envase_id));
            }
        }
    }

    const cambiosIngredientes = [];
    for (const [id, nuevoVal] of ingCost.entries()) {
        if (ingIdsPermitidosPorWhitelist !== null && !ingIdsPermitidosPorWhitelist.has(Number(id))) continue;
        const orig = snapshot.ingById.get(id)?.costo_patron ?? 0;
        if (Math.abs(nuevoVal - orig) > 0.009) {
            cambiosIngredientes.push({
                ingrediente_id: id,
                codigo: snapshot.ingById.get(id)?.codigo || null,
                nombre: snapshot.ingById.get(id)?.nombre || `#${id}`,
                rol_ingrediente: snapshot.ingById.get(id)?.rol_ingrediente,
                costo_actual: orig,
                costo_nuevo: round2(nuevoVal),
                diff: round2(nuevoVal - orig)
            });
        }
    }

    const cambiosArticulos = [];
    for (const [skuK, nuevoBase] of artCost.entries()) {
        const origArt = snapshot.artBySku.get(skuK);
        if (!origArt) continue;
        if (articulosExcluidosSet.has(skuK)) continue;
        if (!skuPermitidoPorWhitelist(skuK)) continue;
        const ldnArt = clasificarLdnArticulo(snapshot, skuK);
        if (filtroLdns && !filtroLdns.has(ldnArt)) continue;
        if (Math.abs(nuevoBase - origArt.costo_base) > 0.009) {
            const laArtRows = (snapshot.listaArticulosBySku.get(skuK) || []).filter(r => {
                const c = String(snapshot.listaById.get(r.lista_id)?.canal_comercial || 'MAYORISTA').toUpperCase();
                return c !== 'NODOS';
            });
            const listasActivasCount = laArtRows.filter(r => r.disponible === true).length;
            const enListaActiva = listasActivasCount > 0 || skusConCambioNodos.has(skuK);
            const impactaListaActiva = skusConCambioListaActiva.has(skuK) || skusConCambioNodos.has(skuK);
            if (soloListasActivas && subgrafo.full && !impactaListaActiva && !enListaActiva) {
                continue;
            }
            const origenArt = obtenerOrigenIngSku(skuK);
            cambiosArticulos.push({
                articulo_id: origArt.articulo_id,
                descripcion_generada: obtenerNombreOficialArt(origArt.articulo_id),
                ldn: ldnArt,
                kilos_unidad: origArt.kilos_unidad,
                costo_base_actual: origArt.costo_base,
                costo_base_nuevo: round2(nuevoBase),
                diff: round2(nuevoBase - origArt.costo_base),
                listas_activas_count: listasActivasCount,
                listas_totales_count: laArtRows.length,
                en_lista_activa: enListaActiva,
                impacta_lista_activa: impactaListaActiva,
                tiene_receta: Boolean(origenArt.tiene_receta),
                origen_ingrediente_id: origenArt.ingrediente_id,
                origen_ingrediente_nombre: origenArt.ingrediente_nombre
            });
        }
    }

    // Incoherencias estructurales detectables por datos
    for (const [skuKey, rec] of snapshot.recetaBySku.entries()) {
        if (puentesOUpKeys.has(skuKey)) continue;
        if (!subgrafo.artImpactados.has(skuKey) && !subgrafo.full) continue;
        if (!skuPasaFiltroLdn(skuKey)) continue;
        if (articulosExcluidosSet.has(skuKey)) continue;
        if (!skuPermitidoPorWhitelist(skuKey)) continue;
        const art = snapshot.artBySku.get(skuKey);
        if (!art || art.receta_dormida === true || art.es_combo || (art.es_pack && art.pack_hijo_codigo)) continue;

        let kgReceta = 0;
        for (const it of (rec.items || [])) {
            const cant = Number(it.cantidad || 0);
            if (cant <= 0) continue;
            const ingMeta = snapshot.ingById.get(Number(it.ingrediente_id));
            if (ingMeta?.es_insumo || ingMeta?.rol_ingrediente === 'INSUMO') continue;
            const um = String(it.unidad_medida || '').trim().toLowerCase();
            if (/^(un|u|uni|unidad|unidades|pack|packs|caja|cajas|bolsa|bolsas|sobre|sobres)$/.test(um)) continue;
            if (/^(g|gr|grs|gramo|gramos)$/.test(um)) {
                kgReceta += cant / 1000;
            } else {
                kgReceta += cant;
            }
        }
        if (kgReceta > 0) {
            const diffAbs = Math.abs(kgReceta - art.kilos_unidad);
            const diffRel = art.kilos_unidad > 0 ? (diffAbs / art.kilos_unidad) : 1;
            if (diffAbs > 0.05 && diffRel > 0.15) {
                const tieneListaActiva = (snapshot.listaArticulosBySku.get(skuKey) || []).some(r => r.disponible === true);
                const origenRec = obtenerOrigenIngSku(skuKey);
                inconsistenciasEstructurales.push({
                    tipo: 'KILOS_RECETA_VS_FICHA',
                    severidad: tieneListaActiva ? 'PRIMARIA_ACTIVA' : 'SECUNDARIA_APAGADA',
                    disponible: tieneListaActiva,
                    articulo_numero: art.articulo_id,
                    descripcion_generada: obtenerNombreOficialArt(art.articulo_id),
                    ldn: clasificarLdnArticulo(snapshot, skuKey),
                    kilos_ficha: art.kilos_unidad,
                    kilos_receta: round4(kgReceta),
                    mensaje: `Ficha declara ${art.kilos_unidad} kg pero la receta suma ${round4(kgReceta)} kg de materia prima`,
                    tiene_receta: true,
                    origen_ingrediente_id: origenRec.ingrediente_id,
                    origen_ingrediente_nombre: origenRec.ingrediente_nombre
                });
            }
        }
    }

    for (const skuKey of subgrafo.artImpactados) {
        const art = snapshot.artBySku.get(skuKey);
        if (!art || art.kilos_unidad <= 1.05) continue;
        if (!skuPasaFiltroLdn(skuKey)) continue;
        if (articulosExcluidosSet.has(skuKey)) continue;
        if (!skuPermitidoPorWhitelist(skuKey)) continue;
        const laRows = (snapshot.listaArticulosBySku.get(skuKey) || []).filter(r => {
            const canal = String(snapshot.listaById.get(r.lista_id)?.canal_comercial || 'MAYORISTA').toUpperCase();
            return canal !== 'NODOS' && r.costo_base_sobrescrito !== null && Number(r.costo_base_sobrescrito) > 0;
        });
        if (laRows.length === 0) continue;
        const sobsPositivos = laRows.map(r => Number(r.costo_base_sobrescrito));
        const refKg = art.costo_base > 0
            ? (art.costo_base / art.kilos_unidad)
            : (sobsPositivos.length >= 2 ? Math.min(...sobsPositivos) : 0);
        if (refKg <= 0) continue;
        const ratioUmbral = Math.max(2.5, art.kilos_unidad * 0.7);
        const ldnSku = clasificarLdnArticulo(snapshot, skuKey);
        const origenArt = obtenerOrigenIngSku(skuKey);
        for (const r of laRows) {
            const sob = Number(r.costo_base_sobrescrito);
            const ratio = sob / refKg;
            if (ratio >= ratioUmbral) {
                const listaMeta = snapshot.listaById.get(r.lista_id);
                inconsistenciasEstructurales.push({
                    tipo: 'COSTO_LISTA_POSIBLE_BULTO_EN_VEZ_DE_KG',
                    severidad: r.disponible ? 'PRIMARIA_ACTIVA' : 'SECUNDARIA_APAGADA',
                    disponible: Boolean(r.disponible),
                    lista_id: r.lista_id,
                    lista_nombre: listaMeta?.nombre || `Lista ${r.lista_id}`,
                    articulo_numero: art.articulo_id,
                    descripcion_generada: obtenerNombreOficialArt(art.articulo_id),
                    ldn: ldnSku,
                    kilos_unidad: art.kilos_unidad,
                    costo_sobrescrito_lista: round2(sob),
                    costo_kg_referencia: round2(refKg),
                    mensaje: `${listaMeta?.nombre || `Lista ${r.lista_id}`} tiene Costo Lista $${round2(sob)}/kg vs referencia $${round2(refKg)}/kg (${ratio.toFixed(1)}× en bulto de ${art.kilos_unidad} kg)`,
                    tiene_receta: Boolean(origenArt.tiene_receta),
                    origen_ingrediente_id: origenArt.ingrediente_id,
                    origen_ingrediente_nombre: origenArt.ingrediente_nombre
                });
            }
        }
    }

    for (const r of listasB2BFinal) {
        if (String(r.canal_comercial || 'MAYORISTA').toUpperCase() === 'NODOS') continue;
        if (r.precio_actual > 0 && r.precio_nuevo > 0) {
            const ratio = r.precio_nuevo / r.precio_actual;
            if (ratio >= 2.5 || ratio <= 0.4) {
                inconsistenciasEstructurales.push({
                    tipo: 'SALTO_PRECIO_EXTREMO',
                    severidad: r.disponible ? 'PRIMARIA_ACTIVA' : 'SECUNDARIA_APAGADA',
                    disponible: Boolean(r.disponible),
                    lista_id: r.lista_id,
                    lista_nombre: r.lista_nombre,
                    articulo_numero: r.articulo_numero,
                    descripcion_generada: r.descripcion_generada,
                    ldn: r.ldn,
                    precio_actual: r.precio_actual,
                    precio_nuevo: r.precio_nuevo,
                    factor_salto: round2(ratio),
                    mensaje: `Variación extrema en ${r.lista_nombre}: $${r.precio_actual} → $${r.precio_nuevo} (${ratio.toFixed(2)}×)`,
                    tiene_receta: Boolean(r.tiene_receta),
                    origen_ingrediente_id: r.origen_ingrediente_id,
                    origen_ingrediente_nombre: r.origen_ingrediente_nombre
                });
            }
        }
    }

    alertasGananciaBaja.sort((a, b) => {
        if (a.disponible !== b.disponible) return a.disponible ? -1 : 1;
        return Number(a.ganancia_real_nueva ?? 0) - Number(b.ganancia_real_nueva ?? 0);
    });
    inconsistenciasEstructurales.sort((a, b) => {
        if ((a.severidad === 'PRIMARIA_ACTIVA') !== (b.severidad === 'PRIMARIA_ACTIVA')) {
            return a.severidad === 'PRIMARIA_ACTIVA' ? -1 : 1;
        }
        return String(a.articulo_numero || '').localeCompare(String(b.articulo_numero || ''));
    });

    const alertasCostoCeroBase = articulosIncluidosSet !== null
        ? alertasCostoCero.filter(a => skuPermitidoPorWhitelist(a.sku))
        : alertasCostoCero;
    const alertasCostoCeroWipInternos = alertasCostoCeroBase.filter(a => a.es_wip_interno && !a.tiene_lista_activa);
    const alertasCostoCeroFinal = alertasCostoCeroBase.filter(a => !(a.es_wip_interno && !a.tiene_lista_activa));

    const alertasManoObra = [];
    for (const art of snapshot.artBySku.values()) {
        const skuKey = art.sku_key;
        if (!skuPasaFiltroLdn(skuKey)) continue;
        if (articulosExcluidosSet.has(skuKey)) continue;
        if (!skuPermitidoPorWhitelist(skuKey)) continue;
        if (art.no_producido_por_lambda === true || art.propiedades_dinamicas?.obsoleto === true) continue;
        if (Number(art.familia_id || art.propiedades_dinamicas?.familia_id || 0) === 42) continue;

        const ldnSkuMo = clasificarArticuloLdn(snapshot.indiceLdn, skuKey).codigo;
        if (ldnSkuMo === 'LDN_1') continue;

        const recArt = snapshot.recetaBySku.get(skuKey);
        const recHijo = art.pack_hijo_codigo ? snapshot.recetaBySku.get(normSku(art.pack_hijo_codigo)) : null;
        if (!recArt && !recHijo) continue;

        const laRowsArt = snapshot.listaArticulosBySku.get(skuKey) || [];
        const listasActivasMo = laRowsArt.filter(r => r.disponible === true);
        if (listasActivasMo.length === 0) continue;

        const metrica = snapshot.metricasMoBySku?.get(skuKey) || null;
        const minMedidos = metrica ? Number(metrica.minutos_ponderados || 0) : 0;
        const asistenteMin = Number(art.propiedades_dinamicas?.asistente_minutos ?? art.minutos_mano_obra ?? 0);
        const minRef = minMedidos > 0 ? minMedidos : (asistenteMin > 0 ? asistenteMin : 0);

        const colabId = Number(art.propiedades_dinamicas?.asistente_colaborador_id || 0);
        const tarifaHora = (colabId && snapshot.tarifaHoraByUsuarioId?.get(colabId))
            || (art.tarifa_colaborador_id && snapshot.tarifaHoraById?.get(art.tarifa_colaborador_id))
            || snapshot.tarifaDefaultHora
            || 7000;
        const moSugerida = minRef > 0 ? round2((tarifaHora * minRef) / 60) : 0;

        const moVals = listasActivasMo.map(r => (r.mano_obra_activa === false ? 0 : Number(r.costo_tiempo || 0)));
        const algunaConMo = moVals.some(v => v > 0);
        const algunaApagada = listasActivasMo.some(r => r.mano_obra_activa === false || Number(r.costo_tiempo || 0) <= 0);
        const moProm = moVals.length > 0 ? round2(moVals.reduce((s, v) => s + v, 0) / moVals.length) : 0;

        let tipoAlertaMo = null;
        let mensajeMo = '';
        if (minRef > 0 && algunaApagada) {
            tipoAlertaMo = 'MO_APAGADA_CON_MEDICION';
            mensajeMo = `M.O. apagada en lista activa existiendo ${minRef} min ${minMedidos > 0 ? `medidos (${metrica.mediciones_count} carro/s)` : 'configurados'} ($${moSugerida.toFixed(2)})`;
        } else if (!algunaConMo && minRef <= 0) {
            tipoAlertaMo = 'MO_SIN_TIEMPO_CONFIGURADO';
            mensajeMo = 'Artículo con receta activa sin M.O. ($0) ni tiempos medidos/configurados';
        } else if (minMedidos > 0 && algunaConMo) {
            const diffMoAbs = Math.abs(moProm - moSugerida);
            const pctDiffMo = moSugerida > 0 ? (diffMoAbs / moSugerida) : 0;
            if (diffMoAbs >= 5 && pctDiffMo >= 0.15) {
                tipoAlertaMo = 'MO_DESFASADA';
                mensajeMo = `M.O. cargada $${moProm.toFixed(2)} difiere vs medición real (${minMedidos} min ≈ $${moSugerida.toFixed(2)})`;
            }
        }

        if (tipoAlertaMo) {
            const origenMo = obtenerOrigenIngSku(skuKey);
            alertasManoObra.push({
                tipo: tipoAlertaMo,
                articulo_numero: art.articulo_id,
                descripcion_generada: obtenerNombreOficialArt(art.articulo_id),
                ldn: ldnSkuMo,
                listas_activas_count: listasActivasMo.length,
                minutos_medidos: minMedidos > 0 ? round2(minMedidos) : null,
                mediciones_count: metrica ? metrica.mediciones_count : 0,
                minutos_asistente: asistenteMin > 0 ? round2(asistenteMin) : null,
                tarifa_hora_canonica: round2(tarifaHora),
                mo_actual_promedio: moProm,
                mo_sugerida: moSugerida,
                mensaje: mensajeMo,
                tiene_receta: Boolean(recArt),
                origen_ingrediente_id: origenMo.ingrediente_id,
                origen_ingrediente_nombre: origenMo.ingrediente_nombre
            });
        }
    }
    alertasManoObra.sort((a, b) => {
        const prio = { MO_APAGADA_CON_MEDICION: 0, MO_DESFASADA: 1, MO_SIN_TIEMPO_CONFIGURADO: 2 };
        const pDiff = (prio[a.tipo] ?? 9) - (prio[b.tipo] ?? 9);
        if (pDiff !== 0) return pDiff;
        return String(a.articulo_numero || '').localeCompare(String(b.articulo_numero || ''));
    });

    alertasEnSuspenso.sort((a, b) => {
        if (a.es_nodos !== b.es_nodos) return a.es_nodos ? -1 : 1;
        return String(a.articulo_numero || '').localeCompare(String(b.articulo_numero || ''));
    });

    // Alerta de Eslabón 0: bulto primario de referencia en bunker_articulos vs ingredientes.costo_patron
    // Regla de flexibilidad y silencio comercial:
    //  - Insumos puros sin artículo comercial vinculado -> 0 alertas.
    //  - Calibres secundarios -> 0 alertas (solo el bulto de referencia único).
    //  - Ingredientes usados únicamente en productos/mixes sin exposición activa -> 0 alertas.
    const alertasReferenciaBulto = [];
    if (subgrafo.full && snapshot.mpBultosDetalleByIngId) {
        const skusComercialmenteActivosSet = skusComercialmenteActivosSetEval || construirSetSkusComercialmenteActivos(snapshot);

        for (const ing of snapshot.ingById.values()) {
            if (ing.activo === false || ing.es_insumo === true || ing.rol_ingrediente !== 'MATERIA_PRIMA') continue;
            const bultos = snapshot.mpBultosDetalleByIngId.get(ing.id) || [];
            if (bultos.length === 0) continue; // Insumo puro sin artículo comercial (ej. aceite de coco) -> normal

            const critIng = criteriosEval.porIngId.get(ing.id) || null;
            const fuenteTipoIng = String(ing.costo_fuente_tipo || 'BULTO_PRIMARIO').toUpperCase();
            if ((fuenteTipoIng === 'REPOSICION_PROVEEDOR' || fuenteTipoIng === 'MANUAL_DIRECCION') && critIng && critIng.estado_salud === 'VIGENTE') {
                continue; // Decisión comercial vigente explícita -> suprime alerta redundante de bulto
            }

            const prims = bultos.filter(b => b.es_primario);
            const ref = prims.length === 1 ? prims[0] : (bultos.length === 1 ? bultos[0] : null);
            if (!ref) continue;

            const artRef = snapshot.artBySku.get(ref.sku_key);
            if (!artRef || artRef.costo_base <= 0) continue;

            const bultoCostoKg = round2(artRef.costo_base / Math.max(0.001, artRef.kilos_unidad || 1));
            const diffKg = round2(bultoCostoKg - ing.costo_patron);
            if (Math.abs(diffKg) <= 0.50) continue;

            const subIng = resolverSubgrafoImpactado(snapshot, { tipo: 'INGREDIENTE', ingrediente_id: ing.id });
            let skusActivosAfectados = 0;
            for (const sKey of subIng.artImpactados) {
                if (sKey === ref.sku_key) continue;
                if (skusComercialmenteActivosSet.has(sKey)) skusActivosAfectados += 1;
            }
            if (skusActivosAfectados === 0) continue; // Silencio comercial: solo en productos/mixes inactivos

            const mixesAfectados = [];
            for (const mId of subIng.mixImpactados) {
                const mIng = snapshot.ingById.get(mId);
                if (mIng) mixesAfectados.push(mIng.nombre);
            }

            alertasReferenciaBulto.push({
                ingrediente_id: ing.id,
                codigo: ing.codigo || null,
                nombre: ing.nombre,
                costo_patron_actual: round2(ing.costo_patron),
                bulto_sku: artRef.articulo_id,
                bulto_nombre: obtenerNombreOficialArt(artRef.articulo_id),
                bulto_costo_kg: bultoCostoKg,
                bulto_stock_bultos: round2(ref.stock_bultos ?? 0),
                tiene_multi_bultos: bultos.length >= 2,
                costo_fuente_tipo: fuenteTipoIng,
                criterio_estado: critIng?.estado_salud || null,
                diff_kg: diffKg,
                diff_pct: ing.costo_patron > 0 ? Number(((diffKg / ing.costo_patron) * 100).toFixed(1)) : 0,
                mixes_afectados: mixesAfectados,
                skus_activos_count: skusActivosAfectados
            });
        }
        alertasReferenciaBulto.sort((a, b) => Math.abs(b.diff_kg) - Math.abs(a.diff_kg));
    }

    const resultadoSim = {
        ok: true,
        requiere_seleccion_calidad: false,
        calidades_candidatas: [],
        calibres_secundarios_omitidos: subgrafo.calibres_secundarios_omitidos || [],
        disparador,
        filtros_aplicados: {
            ldns_seleccionadas: filtroLdns ? Array.from(filtroLdns) : null,
            listas_seleccionadas: filtroListas ? Array.from(filtroListas) : null,
            articulos_incluidos: articulosIncluidosSet ? Array.from(articulosIncluidosSet) : null,
            incluir_canal_nodos: incluirCanalNodos,
            nodos_seleccionados: nodosSeleccionadosSet ? Array.from(nodosSeleccionadosSet) : null,
            sobrescribir_manuales: sobrescribirManuales,
            solo_listas_activas: soloListasActivas,
            piso_ganancia_real: pisoGananciaReal
        },
        piso_ganancia_real: pisoGananciaReal,
        solo_lectura: true,
        _sincronizacionTecnicaListasApagadas: sincronizacionTecnicaListasApagadas,
        recetas_huerfanas_omitidas: snapshot.recetasHuerfanas.length,
        alertas_costo_cero: alertasCostoCeroFinal,
        alertas_costo_cero_wip_internos: alertasCostoCeroWipInternos,
        alertas_ganancia_baja: alertasGananciaBaja,
        alertas_en_suspenso: alertasEnSuspenso,
        alertas_nodos_en_suspenso: alertasNodosEnSuspenso,
        alertas_mano_obra: alertasManoObra,
        alertas_referencia_bulto_ingrediente: alertasReferenciaBulto,
        criterios_activos: criteriosEval.lista,
        criterios_para_revisar: criteriosEval.lista.filter(x => x.estado_salud === 'REVISAR'),
        inconsistencias_estructurales: inconsistenciasEstructurales,
        puerta_nodos_estado: puertaNodosEstado,
        cambios: {
            ingredientes: cambiosIngredientes,
            articulos: cambiosArticulos,
            listas_b2b: listasB2BFinal,
            listas_manuales_omitidas: listasManualesOmitidas,
            catalogo_nodos: catNodosFinal,
            ofertas_nodos: ofeNodosFinal
        },
        resumen: {
            ingredientes_modificados: cambiosIngredientes.length,
            articulos_modificados: cambiosArticulos.length,
            listas_modificadas: listasB2BFinal.length,
            listas_manuales_omitidas: listasManualesOmitidas.length,
            catalogo_nodos_modificados: catNodosFinal.length,
            ofertas_nodos_modificadas: ofeNodosFinal.length,
            alertas_costo_cero: alertasCostoCeroFinal.length,
            alertas_costo_cero_wip_internos: alertasCostoCeroWipInternos.length,
            alertas_ganancia_baja: alertasGananciaBaja.length,
            alertas_en_suspenso: alertasEnSuspenso.length,
            alertas_nodos_en_suspenso: alertasNodosEnSuspenso.length,
            alertas_mano_obra: alertasManoObra.length,
            alertas_referencia_bulto_ingrediente: alertasReferenciaBulto.length,
            criterios_activos_count: criteriosEval.total,
            criterios_para_revisar_count: criteriosEval.para_revisar_count,
            inconsistencias_estructurales: inconsistenciasEstructurales.length
        }
    };
    if (opts._incluirMetaSnapshot === true) {
        resultadoSim._metaSnapshot = {
            indiceLdn: snapshot.indiceLdn,
            indiceBusquedaSku: snapshot.indiceBusquedaSku,
            exencionesMargenActivasCount: Array.from(snapshot.listaArticulosById.values()).filter(
                r => r.disponible === true && r.exencion_margen_activa === true
            ).length
        };
    }
    return resultadoSim;
}

/**
 * Aplica en una transacción atómica una simulación previamente calculada (o la calcula y aplica).
 * - Respeta margen_gestor_pct y recalcula precio_venta_vecino / ganancia_unitaria_gestor con alerta_cambio_costo = true
 *   y precio_venta_vecino_anterior preservado.
 * - Protege filas MANUAL salvo opt-in explícito.
 * - Registra trazabilidad Mayorista B2B en bunker_historial_cambios_precios y bunker_notificaciones_cambios_clientes.
 * - Dispara triggerB2BSync('precios') post-commit en producción real (protegido en laboratorio).
 */
async function aplicarCascada(runner, disparadorOSimulacion = {}, opciones = {}) {
    const isClient = runner && typeof runner.release === 'function';
    const pool = runner || defaultPool;
    const ownClient = !isClient;
    const client = ownClient ? await pool.connect() : runner;
    const opts = (opciones && typeof opciones === 'object') ? opciones : {};
    const soloCanalNodos = Boolean(opts.solo_canal_nodos);

    let cambiosMayoristasRegistrados = 0;
    let notificacionesClientesCreadas = 0;
    let sim;

    try {
        if (ownClient) await client.query('BEGIN');

        sim = disparadorOSimulacion && disparadorOSimulacion.cambios
            ? disparadorOSimulacion
            : await simularCascada(client, disparadorOSimulacion, opts);

        if (sim.requiere_seleccion_calidad) {
            const err = new Error(sim.mensaje || 'Selección explícita de calidad requerida antes de aplicar cascada.');
            err.statusCode = 400;
            err.detalle = sim;
            throw err;
        }

        const whitelistTxRaw = Array.isArray(opts.articulos_incluidos)
            ? opts.articulos_incluidos
            : (Array.isArray(sim.filtros_aplicados?.articulos_incluidos) ? sim.filtros_aplicados.articulos_incluidos : null);
        const whitelistTxSet = whitelistTxRaw !== null
            ? new Set(whitelistTxRaw.map(normSku).filter(Boolean))
            : null;
        const pasaWhitelistTx = (sku) => !whitelistTxSet || whitelistTxSet.has(normSku(sku));

        // ESCALÓN 1 SIEMPRE PERSISTIDO: aunque `soloCanalNodos` esté activo (para no tocar precios de Listas Mayoristas 1–7),
        // la capa técnica de costos (`ingredientes.costo_patron` + `bunker_articulos.costo_base`) se persiste siempre
        // para que todo el sistema comparta un único costo real de producción.
        const persistirCostosTecnicos = opts.persistir_costos_base_tecnicos !== false;
        const ingCambios = ((!persistirCostosTecnicos && soloCanalNodos) || (whitelistTxSet && whitelistTxSet.size === 0))
            ? []
            : (sim.cambios.ingredientes || []);
        if (ingCambios.length > 0) {
            await client.query(
                `UPDATE public.ingredientes AS i
                 SET costo_patron = u.costo_nuevo
                 FROM unnest($1::int[], $2::numeric[]) AS u(id, costo_nuevo)
                 WHERE i.id = u.id`,
                [
                    ingCambios.map(x => Number(x.ingrediente_id)),
                    ingCambios.map(x => Number(x.costo_nuevo))
                ]
            );
        }

        const artCambios = (!persistirCostosTecnicos && soloCanalNodos)
            ? []
            : (sim.cambios.articulos || []).filter(x => pasaWhitelistTx(x.articulo_id));
        if (artCambios.length > 0) {
            await client.query(
                `UPDATE public.bunker_articulos AS ba
                 SET costo_base = u.costo_base_nuevo,
                     updated_at = NOW()
                 FROM unnest($1::text[], $2::numeric[]) AS u(art_id, costo_base_nuevo)
                 WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(u.art_id))`,
                [
                    artCambios.map(x => String(x.articulo_id)),
                    artCambios.map(x => Number(x.costo_base_nuevo))
                ]
            );
        }

        const incluirManualesOptIn = new Set(
            (Array.isArray(opts.incluir_manuales_ids) ? opts.incluir_manuales_ids : []).map(Number).filter(n => n > 0)
        );
        const permitirManualesTx = Boolean(opts.sobrescribir_manuales);

        const listasMayoristasParaHistorial = [];
        const laCambios = (sim.cambios.listas_b2b || []).filter(
            x => (!soloCanalNodos || String(x.canal_comercial || '').toUpperCase() === 'NODOS')
                && pasaWhitelistTx(x.articulo_numero)
                && !(Number(x.precio_nuevo || 0) <= 0 && Number(x.precio_actual || 0) > 0)
        );
        if (laCambios.length > 0) {
            const updLaRes = await client.query(
                `UPDATE public.bunker_lista_articulos AS bla
                 SET costo_base_sobrescrito = u.costo_sob,
                     precio_final = u.precio_nuevo,
                     margen_ganancia = CASE WHEN u.es_nodos AND u.tiene_canon_nodo AND u.margen_gan IS NOT NULL THEN u.margen_gan ELSE bla.margen_ganancia END,
                     costo_tiempo = CASE WHEN u.es_nodos THEN u.costo_tiempo ELSE bla.costo_tiempo END,
                     mano_obra_activa = CASE WHEN u.es_nodos THEN u.mo_activa ELSE bla.mano_obra_activa END,
                     tarifa_colaborador_id = CASE WHEN u.es_nodos AND u.tarifa_id IS NOT NULL THEN u.tarifa_id ELSE bla.tarifa_colaborador_id END,
                     minutos_mano_obra = CASE WHEN u.es_nodos AND u.min_mo IS NOT NULL THEN u.min_mo ELSE bla.minutos_mano_obra END,
                     iva = COALESCE(u.iva_aplicado, bla.iva),
                     modo_iva = 'COMPLETO',
                     updated_at = NOW()
                 FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::boolean[], $5::boolean[], $6::numeric[], $7::boolean[], $8::int[], $9::numeric[], $10::boolean[], $11::numeric[], $12::numeric[])
                      AS u(id, costo_sob, precio_nuevo, puede_manual, es_nodos, costo_tiempo, mo_activa, tarifa_id, min_mo, tiene_canon_nodo, margen_gan, iva_aplicado)
                 WHERE bla.id = u.id
                   AND (u.puede_manual = true OR UPPER(BTRIM(COALESCE(bla.modo_calculo, 'AUTOMATIC'))) <> 'MANUAL')
                 RETURNING bla.id`,
                [
                    laCambios.map(x => Number(x.lista_articulo_id)),
                    laCambios.map(x => x.costo_base_sobrescrito_nuevo !== null && x.costo_base_sobrescrito_nuevo !== undefined ? Number(x.costo_base_sobrescrito_nuevo) : null),
                    laCambios.map(x => Number(x.precio_nuevo)),
                    laCambios.map(x => Boolean(permitirManualesTx || incluirManualesOptIn.has(Number(x.lista_articulo_id)))),
                    laCambios.map(x => String(x.canal_comercial || '').toUpperCase() === 'NODOS'),
                    laCambios.map(x => Number(x.costo_tiempo || 0)),
                    laCambios.map(x => Boolean(x.mano_obra_activa)),
                    laCambios.map(x => x.tarifa_colaborador_id ? Number(x.tarifa_colaborador_id) : null),
                    laCambios.map(x => x.minutos_mano_obra !== undefined && x.minutos_mano_obra !== null ? Number(x.minutos_mano_obra) : null),
                    laCambios.map(x => Boolean(x.tiene_canon_nodo || x.es_combo || x.ldn === 'LDN_8')),
                    laCambios.map(x => x.margen_ganancia !== undefined && x.margen_ganancia !== null ? Number(x.margen_ganancia) : null),
                    laCambios.map(x => (x.iva_aplicado !== undefined && x.iva_aplicado !== null && Number.isFinite(Number(x.iva_aplicado))) ? Number(x.iva_aplicado) : null)
                ]
            );
            const updatedLaIds = new Set(updLaRes.rows.map(r => Number(r.id)));
            for (const laC of laCambios) {
                if (updatedLaIds.has(Number(laC.lista_articulo_id)) && String(laC.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS') {
                    const pAnt = Number(laC.precio_actual || 0);
                    const pNue = Number(laC.precio_nuevo || 0);
                    const cAnt = Number(laC.costo_anterior || 0);
                    const cNue = Number(laC.costo_nuevo || 0);
                    if (Math.abs(pNue - pAnt) >= 0.01 || Math.abs(cNue - cAnt) >= 0.01) {
                        listasMayoristasParaHistorial.push({
                            articulo_numero: laC.articulo_numero,
                            lista_id: laC.lista_id,
                            precio_anterior: pAnt,
                            precio_nuevo: pNue,
                            costo_anterior: cAnt,
                            costo_nuevo: cNue,
                            kilos_unidad: laC.kilos_unidad
                        });
                    }
                }
            }
        }

        // Alineación técnica silenciosa de filas AUTOMATIC apagadas (disponible = false) para evitar costos viejos en Packs/LDN2.
        // Jamás inserta en bunker_historial_cambios_precios ni en bunker_notificaciones_cambios_clientes.
        if (!soloCanalNodos && persistirCostosTecnicos) {
            const techApagadas = (Array.isArray(sim._sincronizacionTecnicaListasApagadas) ? sim._sincronizacionTecnicaListasApagadas : []).filter(
                x => pasaWhitelistTx(x.articulo_numero)
                    && Number(x.precio_nuevo || 0) > 0
            );
            if (techApagadas.length > 0) {
                await client.query(
                    `UPDATE public.bunker_lista_articulos AS bla
                     SET costo_base_sobrescrito = u.costo_sob,
                         precio_final = u.precio_nuevo,
                         iva = COALESCE(u.iva_aplicado, bla.iva),
                         modo_iva = 'COMPLETO',
                         updated_at = NOW()
                     FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::numeric[]) AS u(id, costo_sob, precio_nuevo, iva_aplicado)
                     WHERE bla.id = u.id
                       AND COALESCE(bla.disponible, true) = false
                       AND UPPER(BTRIM(COALESCE(bla.modo_calculo, 'AUTOMATIC'))) <> 'MANUAL'`,
                    [
                        techApagadas.map(x => Number(x.lista_articulo_id)),
                        techApagadas.map(x => x.costo_base_sobrescrito_nuevo !== null && x.costo_base_sobrescrito_nuevo !== undefined ? Number(x.costo_base_sobrescrito_nuevo) : null),
                        techApagadas.map(x => Number(x.precio_nuevo)),
                        techApagadas.map(x => (x.iva_nuevo !== undefined && x.iva_nuevo !== null && Number.isFinite(Number(x.iva_nuevo))) ? Number(x.iva_nuevo) : null)
                    ]
                );
            }
        }

        if (listasMayoristasParaHistorial.length > 0) {
            const resHist = await historialPreciosService.registrarCambiosLote({
                client,
                cambios: listasMayoristasParaHistorial,
                origen_cambio: opts.origen_cambio || 'CASCADA_COSTOS',
                usuario: opts.usuario || 'OPERADOR'
            });
            cambiosMayoristasRegistrados = Number(resHist?.insertados || 0);

            const regsHist = Array.isArray(resHist?.registros_insertados) ? resHist.registros_insertados : [];
            if (regsHist.length > 0) {
                const listaIdsAfectados = Array.from(new Set(regsHist.map(r => Number(r.lista_id)).filter(n => n > 0)));
                const cliRes = await client.query(
                    `SELECT DISTINCT
                            bcl.bunker_lista_precio_id AS lista_id,
                            COALESCE(NULLIF(regexp_replace(COALESCE(bc.lomas_soft_id, ''), '\\D', '', 'g'), '')::int, bc.id) AS cliente_id,
                            bc.codigo_bunker_cliente,
                            COALESCE(NULLIF(BTRIM(bc.razon_social), ''), NULLIF(BTRIM(bc.cliente_nombre), ''), bc.codigo_bunker_cliente) AS cliente_nombre
                     FROM public.bunker_cliente_listas_precios bcl
                     JOIN public.bunker_clientes bc ON bc.id = bcl.bunker_cliente_id
                     WHERE bcl.bunker_lista_precio_id = ANY($1::int[])
                       AND COALESCE(bc.codigo_bunker_cliente, '') NOT LIKE 'CB-NODO-%'`,
                    [listaIdsAfectados]
                );

                const clisPorLista = new Map();
                for (const c of cliRes.rows) {
                    const lid = Number(c.lista_id);
                    if (!clisPorLista.has(lid)) clisPorLista.set(lid, []);
                    clisPorLista.get(lid).push(c);
                }

                const nHistIds = [];
                const nArtNums = [];
                const nCliIds = [];
                const nCodBunks = [];
                const nCliNombres = [];
                const nNotas = [];
                const seenNotifPairs = new Set();

                for (const reg of regsHist) {
                    const clientesLista = clisPorLista.get(Number(reg.lista_id)) || [];
                    const notaTxt = `Pendiente de aviso automático por cascada de costos ($${Number(reg.precio_anterior).toFixed(2)} → $${Number(reg.precio_nuevo).toFixed(2)})`;
                    for (const cli of clientesLista) {
                        const cid = Number(cli.cliente_id);
                        const pairKey = `${reg.id}:${cid}`;
                        if (seenNotifPairs.has(pairKey)) continue;
                        seenNotifPairs.add(pairKey);
                        nHistIds.push(reg.id);
                        nArtNums.push(reg.articulo_numero);
                        nCliIds.push(cid);
                        nCodBunks.push(cli.codigo_bunker_cliente || null);
                        nCliNombres.push(cli.cliente_nombre || null);
                        nNotas.push(notaTxt);
                    }
                }

                if (nHistIds.length > 0) {
                    const insNotifRes = await client.query(
                        `INSERT INTO public.bunker_notificaciones_cambios_clientes (
                            historial_cambio_id, articulo_numero, cliente_id, codigo_bunker_cliente,
                            cliente_nombre, estado, canal, notificado_at, notas
                         )
                         SELECT u.hist_id, u.art_num, u.cli_id, u.cod_bunker, u.cli_nombre, 'PENDIENTE', NULL, NULL, u.notas
                         FROM unnest($1::int[], $2::text[], $3::int[], $4::text[], $5::text[], $6::text[])
                              AS u(hist_id, art_num, cli_id, cod_bunker, cli_nombre, notas)
                         ON CONFLICT (historial_cambio_id, cliente_id) DO NOTHING
                         RETURNING id`,
                        [nHistIds, nArtNums, nCliIds, nCodBunks, nCliNombres, nNotas]
                    );
                    notificacionesClientesCreadas = insNotifRes.rowCount || 0;
                }
            }
        }

        const catCambios = (sim.cambios.catalogo_nodos || []).filter(x => pasaWhitelistTx(x.sku_nodo));
        if (catCambios.length > 0) {
            await client.query(
                `UPDATE public.nodos_articulos_catalogo AS nac
                 SET costo_insumo_kg = u.c_kg,
                     costo_insumo_fraccion = u.c_fracc,
                     merma_fraccionamiento_pct = u.merma,
                     costo_envase_aplicado = u.c_env,
                     costo_etiqueta_aplicado = u.c_etq,
                     tarifa_colaborador_id = COALESCE(u.tarifa_id, nac.tarifa_colaborador_id),
                     valor_hora_aplicado = u.vh,
                     segundos_fraccionamiento = u.segs,
                     costo_mano_obra_aplicado = u.c_mo,
                     costo_puro_total = u.c_puro,
                     precio_base_nodo_neto = u.p_neto,
                     precio_base_nodo_final = u.p_final,
                     precio_sugerido_vecino = COALESCE(u.p_sug_vec, nac.precio_sugerido_vecino),
                     updated_at = NOW()
                 FROM unnest(
                     $1::int[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[], $6::numeric[],
                     $7::int[], $8::numeric[], $9::numeric[], $10::numeric[], $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[]
                 ) AS u(id, c_kg, c_fracc, merma, c_env, c_etq, tarifa_id, vh, segs, c_mo, c_puro, p_neto, p_final, p_sug_vec)
                 WHERE nac.id = u.id`,
                [
                    catCambios.map(x => Number(x.catalogo_id)),
                    catCambios.map(x => Number(x.costo_insumo_kg_nuevo)),
                    catCambios.map(x => Number(x.costo_insumo_fraccion_nuevo)),
                    catCambios.map(x => Number(x.merma_fraccionamiento_pct_nuevo ?? 0)),
                    catCambios.map(x => Number(x.costo_envase_aplicado_nuevo)),
                    catCambios.map(x => Number(x.costo_etiqueta_aplicado_nuevo ?? 0)),
                    catCambios.map(x => x.tarifa_colaborador_id_nuevo ? Number(x.tarifa_colaborador_id_nuevo) : null),
                    catCambios.map(x => Number(x.valor_hora_aplicado_nuevo ?? 7000)),
                    catCambios.map(x => Number(x.segundos_fraccionamiento_nuevo ?? 0)),
                    catCambios.map(x => Number(x.costo_mano_obra_aplicado_nuevo ?? 0)),
                    catCambios.map(x => Number(x.costo_puro_total_nuevo)),
                    catCambios.map(x => Number(x.precio_base_nodo_neto_nuevo)),
                    catCambios.map(x => Number(x.precio_base_nodo_final_nuevo)),
                    catCambios.map(x => x.precio_sugerido_vecino_nuevo !== undefined ? Number(x.precio_sugerido_vecino_nuevo) : null)
                ]
            );

            // Sincronizar también bunker_articulos para combos LDN 8 (incluso en soloCanalNodos)
            const combosCatActualizados = catCambios.filter(x => x.ldn === 'LDN_8');
            if (combosCatActualizados.length > 0) {
                await client.query(
                    `UPDATE public.bunker_articulos AS ba
                     SET costo_base = u.c_puro,
                         minutos_mano_obra = u.min_mo,
                         tarifa_colaborador_id = COALESCE(u.tarifa_id, ba.tarifa_colaborador_id),
                         updated_at = NOW()
                     FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::int[])
                          AS u(art_id, c_puro, min_mo, tarifa_id)
                     WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(u.art_id))
                       AND COALESCE(ba.es_combo, false) = true`,
                    [
                        combosCatActualizados.map(x => String(x.sku_nodo)),
                        combosCatActualizados.map(x => Number(x.costo_puro_total_nuevo)),
                        combosCatActualizados.map(x => Number((Number(x.segundos_fraccionamiento_nuevo || 0) / 60).toFixed(4))),
                        combosCatActualizados.map(x => x.tarifa_colaborador_id_nuevo ? Number(x.tarifa_colaborador_id_nuevo) : null)
                    ]
                );
            }
        }

        const nodosSelTxRaw = Array.isArray(opts.nodos_seleccionados)
            ? opts.nodos_seleccionados
            : (Array.isArray(sim.filtros_aplicados?.nodos_seleccionados) ? sim.filtros_aplicados.nodos_seleccionados : null);
        const nodosSelTxSet = nodosSelTxRaw !== null
            ? new Set(nodosSelTxRaw.map(Number).filter(n => Number.isFinite(n) && n > 0))
            : null;
        const ofeCambios = (sim.cambios.ofertas_nodos || []).filter(
            x => pasaWhitelistTx(x.sku_nodo) && (!nodosSelTxSet || nodosSelTxSet.has(Number(x.nodo_id)))
        );
        if (ofeCambios.length > 0) {
            await client.query(
                `UPDATE public.nodos_ofertas_gestor AS og
                 SET precio_venta_vecino_anterior = CASE
                         WHEN ABS(COALESCE(og.precio_venta_vecino, 0) - u.p_vecino) > 0.009 THEN og.precio_venta_vecino
                         ELSE og.precio_venta_vecino_anterior
                     END,
                     precio_base_nodo_snapshot = u.p_base_snap,
                     margen_gestor_pct = u.margen_pct,
                     precio_venta_vecino = u.p_vecino,
                     ganancia_unitaria_gestor = u.gan_unit,
                     modo_fijacion_precio = 'PORCENTAJE',
                     alerta_cambio_costo = false,
                     updated_at = NOW()
                 FROM unnest($1::int[], $2::numeric[], $3::numeric[], $4::numeric[], $5::numeric[])
                      AS u(id, p_base_snap, margen_pct, p_vecino, gan_unit)
                 WHERE og.id = u.id`,
                [
                    ofeCambios.map(x => Number(x.oferta_id)),
                    ofeCambios.map(x => Number(x.precio_base_nodo_snapshot_nuevo)),
                    ofeCambios.map(x => Number(x.margen_gestor_pct_preservado)),
                    ofeCambios.map(x => Number(x.precio_venta_vecino_nuevo)),
                    ofeCambios.map(x => Number(x.ganancia_unitaria_gestor_nuevo))
                ]
            );
        }

        // Reevaluar En Suspenso y caducidad automática de exenciones conscientes sobre las filas impactadas (solo en modo general, nunca en soloCanalNodos)
        const skusTocadosSuspenso = Array.from(new Set([
            ...artCambios.map(x => String(x.articulo_id || '').trim()),
            ...laCambios.map(x => String(x.articulo_numero || '').trim())
        ].filter(Boolean)));
        if (!soloCanalNodos && (ingCambios.length > 0 || artCambios.length > 0 || laCambios.length > 0)) {
            await recalcularYPersistirSuspensoBunker(client, {
                skus: ingCambios.length > 0 ? null : skusTocadosSuspenso
            });
        }

        if (ownClient) await client.query('COMMIT');
    } catch (err) {
        if (ownClient) await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        if (ownClient) client.release();
    }

    let b2bSyncDisparado = false;
    if (!soloCanalNodos && ownClient && opts.omitir_b2b_sync !== true && (cambiosMayoristasRegistrados > 0 || (sim.cambios?.articulos?.length || 0) > 0)) {
        try {
            triggerB2BSync('precios', `Cascada de Costos (${opts.origen_cambio || 'CASCADA_COSTOS'}: ${cambiosMayoristasRegistrados} filas B2B)`);
            b2bSyncDisparado = true;
        } catch (_) {}
    }

    const nodosActualizadosIds = Array.from(new Set(
        (sim.cambios?.ofertas_nodos || [])
            .filter(o => !Array.isArray(opts.nodos_seleccionados) || opts.nodos_seleccionados.map(Number).includes(Number(o.nodo_id)))
            .map(o => Number(o.nodo_id))
            .filter(n => Number.isFinite(n) && n > 0)
    ));
    const totalNodosActivosTx = Number(sim.puerta_nodos_estado?.total_nodos_activos || 0);
    const nodosRetenidosCount = Math.max(0, totalNodosActivosTx - nodosActualizadosIds.length);

    return {
        ok: true,
        aplicado: true,
        resumen: {
            ...sim.resumen,
            cambios_mayoristas_historial: cambiosMayoristasRegistrados,
            notificaciones_clientes_pendientes: notificacionesClientesCreadas,
            nodos_actualizados_ids: nodosActualizadosIds,
            nodos_retenidos_count: nodosRetenidosCount,
            b2b_sync_disparado: b2bSyncDisparado
        },
        alertas_costo_cero: sim.alertas_costo_cero,
        cambios: sim.cambios
    };
}

/**
 * Audita en modo sombra la paridad exacta entre el Grafo unificado y los valores almacenados
 * actualmente en ingredientes, bunker_articulos, bunker_lista_articulos y canal Nodos.
 */
async function auditarParidadPadron(runner = defaultPool, opciones = {}) {
    const q = runner || defaultPool;
    const pisoRaw = opciones?.piso_ganancia_real;
    const pisoParam = Number.isFinite(Number(pisoRaw)) && Number(pisoRaw) >= 0 ? Number(pisoRaw) : undefined;
    const sim = await simularCascada(q, { tipo: 'FULL_GRAPH' }, {
        piso_ganancia_real: pisoParam,
        _incluirMetaSnapshot: Boolean(opciones?._incluirMetaSnapshot)
    });
    return {
        ok: true,
        solo_lectura: true,
        piso_ganancia_real: sim.piso_ganancia_real,
        recetas_huerfanas_omitidas: sim.recetas_huerfanas_omitidas,
        alertas_costo_cero: sim.alertas_costo_cero,
        alertas_costo_cero_wip_internos: sim.alertas_costo_cero_wip_internos || [],
        alertas_ganancia_baja: sim.alertas_ganancia_baja || [],
        alertas_en_suspenso: sim.alertas_en_suspenso || [],
        alertas_nodos_en_suspenso: sim.alertas_nodos_en_suspenso || [],
        alertas_mano_obra: sim.alertas_mano_obra || [],
        alertas_referencia_bulto_ingrediente: sim.alertas_referencia_bulto_ingrediente || [],
        criterios_activos: sim.criterios_activos || [],
        criterios_para_revisar: sim.criterios_para_revisar || [],
        inconsistencias_estructurales: sim.inconsistencias_estructurales || [],
        puerta_nodos_estado: sim.puerta_nodos_estado || null,
        divergencias: sim.cambios,
        resumen: sim.resumen,
        ...(sim._metaSnapshot ? { _metaSnapshot: sim._metaSnapshot } : {})
    };
}

/**
 * Radar Ejecutivo de Impacto de Costos para Consola Única en Pizarra.
 * 100% solo lectura: separa estrictamente listas activas (disponible = true) vs. apagadas (disponible = false),
 * calcula el conteo limpio del badge, alertas de Ganancia Real mínima e incoherencias estructurales.
 */
async function obtenerRadarCostos(runner = defaultPool, opciones = {}) {
    const q = runner || defaultPool;
    const auditoria = await auditarParidadPadron(q, { ...(opciones || {}), _incluirMetaSnapshot: true });
    const metaSnap = auditoria._metaSnapshot || {};
    delete auditoria._metaSnapshot;
    const div = auditoria.divergencias || {};

    const listasMay = (div.listas_b2b || []).filter(
        r => String(r.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS'
    );
    const filasActivasReales = listasMay.filter(
        r => r.disponible === true && Math.abs(Number(r.diff_precio || 0)) > 1.0
    );
    const filasActivasMicro = listasMay.filter(
        r => r.disponible === true && Math.abs(Number(r.diff_precio || 0)) <= 1.0
    );
    const filasApagadasReales = listasMay.filter(
        r => r.disponible !== true && Math.abs(Number(r.diff_precio || 0)) > 1.0
    );
    const filasApagadasMicro = listasMay.filter(
        r => r.disponible !== true && Math.abs(Number(r.diff_precio || 0)) <= 1.0
    );

    const puertaNodosEstado = auditoria.puerta_nodos_estado || {
        total_nodos_activos: 0,
        nodos_con_pendientes: 0,
        total_ofertas_pendientes: 0,
        total_skus_pendientes: 0,
        variacion_pct_promedio: 0,
        por_nodo: []
    };
    const alertasReferenciaBulto = auditoria.alertas_referencia_bulto_ingrediente || [];
    const skusActivosB2B = new Set(filasActivasReales.map(r => normSku(r.articulo_numero)));
    const skusApagadosB2B = new Set(filasApagadasReales.map(r => normSku(r.articulo_numero)));
    // Silencio comercial: solo SKUs con ofertas realmente publicadas/habilitadas en nodos activos (> $1)
    const skusCanalNodos = new Set();
    for (const pn of (puertaNodosEstado.por_nodo || [])) {
        for (const ofItem of (pn.ofertas || [])) {
            skusCanalNodos.add(normSku(ofItem.sku_nodo));
        }
    }
    const skusActivosTotales = new Set([...skusActivosB2B, ...skusCanalNodos]);

    const conteoPorLdn = {
        LDN_1: 0, LDN_2: 0, LDN_3: 0, LDN_4: 0, LDN_5: 0, LDN_6: 0, LDN_8: 0
    };
    const skusLdnContados = new Set();
    for (const r of [...filasActivasReales, ...(div.catalogo_nodos || []), ...(div.ofertas_nodos || [])]) {
        const k = normSku(r.articulo_numero || r.sku_nodo);
        if (!k || skusLdnContados.has(k)) continue;
        skusLdnContados.add(k);
        if (r.ldn && conteoPorLdn[r.ldn] !== undefined) conteoPorLdn[r.ldn] += 1;
    }

    const bunkerSinImpacto = (div.articulos || []).filter(a => !a.impacta_lista_activa);
    const skusSecundariosUnicos = new Set([
        ...Array.from(skusApagadosB2B).filter(k => !skusActivosTotales.has(k)),
        ...bunkerSinImpacto.map(a => normSku(a.articulo_id))
    ]);

    const totalDesfasesActivos = skusActivosTotales.size;
    const totalDesfasesSecundarios = skusSecundariosUnicos.size;
    const totalDesfasesBrutos =
        Number(auditoria.resumen?.ingredientes_modificados || 0)
        + Number(auditoria.resumen?.articulos_modificados || 0)
        + Number(auditoria.resumen?.listas_modificadas || 0)
        + Number(auditoria.resumen?.catalogo_nodos_modificados || 0)
        + Number(auditoria.resumen?.ofertas_nodos_modificadas || 0);

    const alertasCero = auditoria.alertas_costo_cero || [];
    const alertasCeroWipInternos = auditoria.alertas_costo_cero_wip_internos || [];
    const alertasGananciaBaja = auditoria.alertas_ganancia_baja || [];
    const alertasEnSuspenso = auditoria.alertas_en_suspenso || [];
    const alertasNodosEnSuspenso = auditoria.alertas_nodos_en_suspenso || [];
    const alertasManoObra = auditoria.alertas_mano_obra || [];
    const inconsistencias = auditoria.inconsistencias_estructurales || [];

    const resumenEjecutivo = {
        skus_b2b_activos: skusActivosB2B.size,
        filas_b2b_activas: filasActivasReales.length,
        skus_b2b_apagados: skusApagadosB2B.size,
        filas_b2b_apagadas: filasApagadasReales.length,
        filas_b2b_micro_activas: filasActivasMicro.length,
        filas_b2b_micro_apagadas: filasApagadasMicro.length,
        bunker_con_impacto_activo: (div.articulos || []).length - bunkerSinImpacto.length,
        bunker_sin_impacto_activo: bunkerSinImpacto.length,
        canal_nodos_base: (div.catalogo_nodos || []).length,
        canal_nodos_ofertas: (div.ofertas_nodos || []).length,
        nodos_con_pendientes: Number(puertaNodosEstado.nodos_con_pendientes || 0),
        ofertas_nodos_pendientes: Number(puertaNodosEstado.total_ofertas_pendientes || 0),
        skus_nodos_pendientes: Number(puertaNodosEstado.total_skus_pendientes || 0),
        variacion_nodos_pct_promedio: Number(puertaNodosEstado.variacion_pct_promedio || 0),
        alertas_referencia_bulto_count: alertasReferenciaBulto.length,
        criterios_activos_count: (auditoria.criterios_activos || []).length,
        criterios_para_revisar_count: (auditoria.criterios_para_revisar || []).length,
        alertas_costo_cero_activas: alertasCero.filter(a => a.tiene_lista_activa).length,
        alertas_costo_cero_totales: alertasCero.length,
        alertas_costo_cero_wip_internos: alertasCeroWipInternos.length,
        alertas_ganancia_baja_activas: alertasGananciaBaja.filter(a => a.disponible).length,
        alertas_ganancia_baja_apagadas: alertasGananciaBaja.filter(a => !a.disponible).length,
        en_suspenso_activas: alertasEnSuspenso.length,
        en_suspenso_nodos_activas: alertasNodosEnSuspenso.length,
        exenciones_margen_activas: Number(metaSnap.exencionesMargenActivasCount || 0),
        alertas_mano_obra_activas: alertasManoObra.length,
        inconsistencias_activas: inconsistencias.filter(i => i.severidad === 'PRIMARIA_ACTIVA').length,
        inconsistencias_apagadas: inconsistencias.filter(i => i.severidad !== 'PRIMARIA_ACTIVA').length
    };

    let selectores = null;
    if (opciones && opciones.incluirCatalogoSelectores) {
        const [ingRes, bultosRes, listasRes, nodosSelRes] = await Promise.all([
            q.query(`
                SELECT id, codigo, nombre, COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron,
                       COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                       COALESCE(es_insumo, false) AS es_insumo
                FROM public.ingredientes
                ORDER BY nombre ASC
            `),
            q.query(`
                SELECT articulo_id,
                       COALESCE(NULLIF(BTRIM(descripcion_generada), ''), NULLIF(BTRIM(descripcion), ''), articulo_id) AS nombre,
                       COALESCE(costo_base, 0)::numeric(14,2) AS costo_base,
                       COALESCE(kilos_unidad, 1)::numeric(12,4) AS kilos_unidad
                FROM public.bunker_articulos
                ORDER BY articulo_id ASC
            `),
            q.query(`
                SELECT id, nombre, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial
                FROM public.bunker_listas_precios
                WHERE COALESCE(activa, true) = true
                ORDER BY id ASC
            `),
            q.query(`
                SELECT id, codigo_nodo, slug, nombre_marca,
                       COALESCE(margen_lamda_default_pct, 25.00)::numeric(6,2) AS margen_lamda_default_pct,
                       COALESCE(margen_gestor_default_pct, 28.00)::numeric(6,2) AS margen_gestor_default_pct,
                       lista_precio_bunker_id
                FROM public.nodos_maestro
                WHERE COALESCE(activo, true) = true
                ORDER BY id ASC
            `).catch(() => ({ rows: [] }))
        ]);
        selectores = {
            ingredientes: ingRes.rows.map(ing => ({
                ...ing,
                texto_busqueda: construirTextoBusquedaIngrediente(ing)
            })),
            articulos_bunker: bultosRes.rows.map(b => {
                const k = normSku(b.articulo_id);
                return {
                    ...b,
                    ldn: metaSnap.indiceLdn ? clasificarArticuloLdn(metaSnap.indiceLdn, k).codigo : 'LDN_1',
                    texto_busqueda: (metaSnap.indiceBusquedaSku && metaSnap.indiceBusquedaSku[k]) || construirTextoBusquedaArticulo(b)
                };
            }),
            listas: listasRes.rows,
            nodos: nodosSelRes.rows
        };
    }

    return {
        ok: true,
        solo_lectura: true,
        piso_ganancia_real: auditoria.piso_ganancia_real,
        total_desfases: totalDesfasesActivos,
        total_desfases_activos: totalDesfasesActivos,
        total_desfases_secundarios: totalDesfasesSecundarios,
        total_desfases_brutos: totalDesfasesBrutos,
        resumen: auditoria.resumen,
        resumen_ejecutivo: resumenEjecutivo,
        resumen_por_ldn: conteoPorLdn,
        alertas_costo_cero: alertasCero,
        alertas_costo_cero_wip_internos: alertasCeroWipInternos,
        alertas_ganancia_baja: alertasGananciaBaja,
        alertas_en_suspenso: alertasEnSuspenso,
        alertas_nodos_en_suspenso: alertasNodosEnSuspenso,
        alertas_mano_obra: alertasManoObra,
        alertas_referencia_bulto_ingrediente: alertasReferenciaBulto,
        criterios_activos: auditoria.criterios_activos || [],
        criterios_para_revisar: auditoria.criterios_para_revisar || [],
        inconsistencias_estructurales: inconsistencias,
        puerta_nodos_estado: puertaNodosEstado,
        recetas_huerfanas_omitidas: auditoria.recetas_huerfanas_omitidas,
        divergencias: div,
        indice_busqueda_sku: metaSnap.indiceBusquedaSku || {},
        selectores
    };
}

async function obtenerCriteriosActivosIngredientes(runner = defaultPool) {
    const q = runner || defaultPool;
    const sim = await simularCascada(q, { tipo: 'FULL_GRAPH' }, { solo_listas_activas: true });
    const lista = sim.criterios_activos || [];
    const paraRevisar = lista.filter(x => x.estado_salud === 'REVISAR');
    return {
        ok: true,
        solo_lectura: true,
        total: lista.length,
        para_revisar_count: paraRevisar.length,
        vigentes_count: lista.length - paraRevisar.length,
        criterios: lista
    };
}

async function obtenerContextoCriterioIngrediente(runner = defaultPool, ingredienteIdRaw) {
    const q = runner || defaultPool;
    const ingredienteId = Number(ingredienteIdRaw || 0);
    if (!Number.isFinite(ingredienteId) || ingredienteId <= 0) {
        const err = new Error('ID de ingrediente inválido.');
        err.statusCode = 400;
        throw err;
    }

    const simFull = await simularCascada(q, { tipo: 'FULL_GRAPH' }, { solo_listas_activas: true });
    const snapshot = await cargarSnapshotGrafo(q);
    const ing = snapshot.ingById.get(ingredienteId);
    if (!ing) {
        const err = new Error(`Ingrediente #${ingredienteId} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }

    const crit = (simFull.criterios_activos || []).find(c => Number(c.ingrediente_id) === ingredienteId) || null;
    const bultosRaw = snapshot.mpBultosDetalleByIngId.get(ingredienteId) || [];
    const bultosSkus = bultosRaw.map(b => normSku(b.sku)).filter(Boolean);

    const [loteRes, concilRes] = await Promise.all([
        bultosSkus.length > 0
            ? q.query(
                `SELECT UPPER(BTRIM(d.destino_id)) AS sku_key,
                        d.costo_kilo_al_momento::numeric(14,2) AS costo_kilo,
                        d.kilos_asignados::numeric(14,2) AS kilos_asignados,
                        v.proveedor_nombre,
                        v.fecha_vinculacion,
                        v.lote_codigo_corto
                 FROM public.bunker_lotes_destinos d
                 JOIN public.bunker_lotes_vinculos v ON v.id = d.vinculo_id
                 WHERE UPPER(BTRIM(d.destino_id)) = ANY($1::text[])
                    OR (UPPER(COALESCE(d.tipo_destino, '')) = 'INGREDIENTE' AND BTRIM(d.destino_id) = $2)
                 ORDER BY v.fecha_vinculacion DESC NULLS LAST
                 LIMIT 10`,
                [bultosSkus, String(ingredienteId)]
            ).catch(() => ({ rows: [] }))
            : q.query(
                `SELECT NULL::text AS sku_key,
                        d.costo_kilo_al_momento::numeric(14,2) AS costo_kilo,
                        d.kilos_asignados::numeric(14,2) AS kilos_asignados,
                        v.proveedor_nombre,
                        v.fecha_vinculacion,
                        v.lote_codigo_corto
                 FROM public.bunker_lotes_destinos d
                 JOIN public.bunker_lotes_vinculos v ON v.id = d.vinculo_id
                 WHERE UPPER(COALESCE(d.tipo_destino, '')) = 'INGREDIENTE' AND BTRIM(d.destino_id) = $1
                 ORDER BY v.fecha_vinculacion DESC NULLS LAST
                 LIMIT 5`,
                [String(ingredienteId)]
            ).catch(() => ({ rows: [] })),
        bultosSkus.length > 0
            ? q.query(
                `SELECT UPPER(BTRIM(articulo_id)) AS sku_key,
                        articulo_id,
                        proveedor_nombre,
                        codigo_proveedor,
                        descripcion_proveedor,
                        costo_kilo_calculado::numeric(14,2) AS costo_kilo,
                        fecha_conciliacion,
                        fecha_actualizacion_oferta
                 FROM public.bunker_conciliacion_articulos
                 WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])
                    OR ingrediente_id = $2
                 ORDER BY fecha_conciliacion DESC NULLS LAST, id DESC
                 LIMIT 10`,
                [bultosSkus, ingredienteId]
            ).catch(() => ({ rows: [] }))
            : q.query(
                `SELECT UPPER(BTRIM(articulo_id)) AS sku_key,
                        articulo_id,
                        proveedor_nombre,
                        codigo_proveedor,
                        descripcion_proveedor,
                        costo_kilo_calculado::numeric(14,2) AS costo_kilo,
                        fecha_conciliacion,
                        fecha_actualizacion_oferta
                 FROM public.bunker_conciliacion_articulos
                 WHERE ingrediente_id = $1
                 ORDER BY fecha_conciliacion DESC NULLS LAST, id DESC
                 LIMIT 5`,
                [ingredienteId]
            ).catch(() => ({ rows: [] }))
    ]);

    const ultimoLotePorSku = new Map();
    for (const row of (loteRes?.rows || [])) {
        const key = row.sku_key || '__ING__';
        if (!ultimoLotePorSku.has(key)) ultimoLotePorSku.set(key, row);
    }
    const ultimaConcilPorSku = new Map();
    for (const row of (concilRes?.rows || [])) {
        const key = row.sku_key || '__ING__';
        if (!ultimaConcilPorSku.has(key)) ultimaConcilPorSku.set(key, row);
    }

    const bultos = bultosRaw.map(b => {
        const lote = ultimoLotePorSku.get(b.sku_key) || null;
        const concil = ultimaConcilPorSku.get(b.sku_key) || null;
        return {
            ...b,
            ultimo_lote: lote ? {
                costo_kilo: Number(lote.costo_kilo || 0),
                kilos_asignados: Number(lote.kilos_asignados || 0),
                proveedor_nombre: lote.proveedor_nombre || null,
                fecha_vinculacion: lote.fecha_vinculacion || null,
                lote_codigo_corto: lote.lote_codigo_corto || null
            } : null,
            ultima_conciliacion: concil ? {
                costo_kilo: Number(concil.costo_kilo || 0),
                proveedor_nombre: concil.proveedor_nombre || null,
                codigo_proveedor: concil.codigo_proveedor || null,
                descripcion_proveedor: concil.descripcion_proveedor || null,
                fecha_conciliacion: concil.fecha_conciliacion || null
            } : null
        };
    });

    const ultimoLoteIng = (loteRes?.rows || [])[0] || null;
    const ultimaConcilIng = (concilRes?.rows || [])[0] || null;

    const subIng = resolverSubgrafoImpactado(snapshot, { tipo: 'INGREDIENTE', ingrediente_id: ingredienteId });
    const mixesAfectados = [];
    for (const mId of subIng.mixImpactados) {
        const mIng = snapshot.ingById.get(mId);
        if (mIng) mixesAfectados.push({ id: mIng.id, nombre: mIng.nombre });
    }

    return {
        ok: true,
        solo_lectura: true,
        ingrediente: {
            id: ing.id,
            codigo: ing.codigo || null,
            nombre: ing.nombre,
            rol_ingrediente: ing.rol_ingrediente,
            es_insumo: Boolean(ing.es_insumo),
            costo_patron_actual: round2(ing.costo_patron),
            articulo_vinculado_numero: ing.articulo_vinculado_numero || null,
            costo_fuente_tipo: ing.costo_fuente_tipo || 'BULTO_PRIMARIO',
            costo_fuente_detalle: ing.costo_fuente_detalle || null,
            costo_fuente_usuario: ing.costo_fuente_usuario || null,
            costo_fuente_actualizado_en: ing.costo_fuente_actualizado_en || null,
            costo_fuente_revision_dias: ing.costo_fuente_revision_dias,
            costo_fuente_snapshot_json: ing.costo_fuente_snapshot_json || null
        },
        criterio_actual: crit,
        bultos,
        ultimo_lote: ultimoLoteIng ? {
            sku: ultimoLoteIng.sku_key || null,
            costo_kilo: Number(ultimoLoteIng.costo_kilo || 0),
            kilos_asignados: Number(ultimoLoteIng.kilos_asignados || 0),
            proveedor_nombre: ultimoLoteIng.proveedor_nombre || null,
            fecha_vinculacion: ultimoLoteIng.fecha_vinculacion || null,
            lote_codigo_corto: ultimoLoteIng.lote_codigo_corto || null
        } : null,
        ultima_conciliacion: ultimaConcilIng ? {
            sku: ultimaConcilIng.articulo_id || null,
            costo_kilo: Number(ultimaConcilIng.costo_kilo || 0),
            proveedor_nombre: ultimaConcilIng.proveedor_nombre || null,
            codigo_proveedor: ultimaConcilIng.codigo_proveedor || null,
            descripcion_proveedor: ultimaConcilIng.descripcion_proveedor || null,
            fecha_conciliacion: ultimaConcilIng.fecha_conciliacion || null
        } : null,
        mixes_afectados: mixesAfectados,
        sku_principal_reposicion: bultos.find(b => b.es_primario)?.sku || bultos[0]?.sku || ing.articulo_vinculado_numero || null
    };
}

async function decidirCriterioCostoIngrediente(runner = defaultPool, ingredienteIdRaw, payload = {}) {
    const isClient = runner && typeof runner.release === 'function';
    const pool = runner || defaultPool;
    const ownClient = !isClient;
    const ingredienteId = Number(ingredienteIdRaw || 0);
    if (!Number.isFinite(ingredienteId) || ingredienteId <= 0) {
        const err = new Error('ID de ingrediente inválido.');
        err.statusCode = 400;
        throw err;
    }

    const soloSimular = payload.solo_simular === true;
    const modo = String(payload.modo || '').trim().toUpperCase();
    const modosValidos = new Set(['BULTO_PRIMARIO', 'REPOSICION_PROVEEDOR', 'MANUAL_DIRECCION', 'RENOVAR_VIGENCIA', 'VOLVER_AUTOMATICO']);
    if (!modosValidos.has(modo)) {
        const err = new Error(`Modo inválido "${modo}". Use BULTO_PRIMARIO, REPOSICION_PROVEEDOR, MANUAL_DIRECCION, RENOVAR_VIGENCIA o VOLVER_AUTOMATICO.`);
        err.statusCode = 400;
        throw err;
    }

    const usuario = String(payload.usuario || 'OPERADOR_PIZARRA').trim().slice(0, 80);
    const nota = payload.detalle !== undefined && payload.detalle !== null
        ? String(payload.detalle).trim().slice(0, 500) || null
        : null;
    const actualizarTecnico = payload.actualizar_tecnico !== false;

    const parseRevisionDias = (val, defaultVal) => {
        if (val === undefined || val === null || val === '') return defaultVal;
        const n = Number(val);
        if (!Number.isFinite(n) || n < 0) return defaultVal;
        return Math.round(n);
    };

    const client = ownClient ? await pool.connect() : runner;
    try {
        if (!soloSimular) {
            await asegurarEsquemaCriteriosCostoIngredientes(client);
            if (ownClient) await client.query('BEGIN');
        }

        const snapshot = await cargarSnapshotGrafo(client);
        const ing = snapshot.ingById.get(ingredienteId);
        if (!ing) {
            const err = new Error(`Ingrediente #${ingredienteId} no encontrado.`);
            err.statusCode = 404;
            throw err;
        }

        const bultos = snapshot.mpBultosDetalleByIngId.get(ingredienteId) || [];
        const bultosStockSnap = {};
        const bultosCostoSnap = {};
        for (const b of bultos) {
            bultosStockSnap[b.sku_key] = round2(b.stock_bultos || 0);
            bultosCostoSnap[b.sku_key] = round2(b.costo_kg || 0);
        }

        let nuevoCostoPatron = round2(ing.costo_patron);
        let nuevoFuenteTipo = ing.costo_fuente_tipo || 'BULTO_PRIMARIO';
        let nuevoDetalle = nota;
        let nuevoRevisionDias = ing.costo_fuente_revision_dias;
        let bultoSeleccionado = null;
        let snapshotJson = null;

        if (modo === 'BULTO_PRIMARIO') {
            const targetSkuKey = normSku(payload.bunker_articulo_id || payload.bulto_sku);
            if (!targetSkuKey) {
                const err = new Error('Debe indicar el bulto/calibre a fijar como referencia primaria.');
                err.statusCode = 400;
                throw err;
            }
            const artTarget = snapshot.artBySku.get(targetSkuKey);
            if (!artTarget) {
                const err = new Error(`Artículo Búnker "${payload.bunker_articulo_id || payload.bulto_sku}" no encontrado.`);
                err.statusCode = 404;
                throw err;
            }
            const estaVinculado = bultos.some(b => b.sku_key === targetSkuKey);
            if (!estaVinculado && payload.permitir_vincular !== true) {
                const err = new Error(`El artículo "${artTarget.articulo_id}" no está vinculado al ingrediente #${ingredienteId}.`);
                err.statusCode = 400;
                throw err;
            }
            const kgTarget = Math.max(0.001, Number(artTarget.kilos_unidad || 1));
            const costoKgTarget = round2(Number(artTarget.costo_base || 0) / kgTarget);
            if (costoKgTarget <= 0) {
                const err = new Error(`El bulto "${artTarget.articulo_id}" tiene costo base $0,00.`);
                err.statusCode = 400;
                throw err;
            }
            bultoSeleccionado = {
                sku: artTarget.articulo_id,
                sku_key: targetSkuKey,
                costo_kg: costoKgTarget,
                stock_bultos: snapshot.stockBySku.has(targetSkuKey) ? round2(snapshot.stockBySku.get(targetSkuKey)) : 0
            };
            nuevoCostoPatron = costoKgTarget;
            nuevoFuenteTipo = 'BULTO_PRIMARIO';
            nuevoRevisionDias = parseRevisionDias(payload.revision_dias, null);
            snapshotJson = {
                bulto_sku: artTarget.articulo_id,
                bulto_costo_kg_en_decision: costoKgTarget,
                bulto_stock_en_decision: bultoSeleccionado.stock_bultos,
                bultos_stock: bultosStockSnap,
                bultos_costo_kg: bultosCostoSnap,
                decidido_en: new Date().toISOString()
            };
        } else if (modo === 'REPOSICION_PROVEEDOR' || modo === 'MANUAL_DIRECCION') {
            const costoVal = round2(Number(payload.costo_kilo ?? payload.nuevo_costo_patron ?? 0));
            if (!Number.isFinite(costoVal) || costoVal <= 0) {
                const err = new Error('Debe indicar un costo por kilo mayor a $0,00.');
                err.statusCode = 400;
                throw err;
            }
            nuevoCostoPatron = costoVal;
            nuevoFuenteTipo = modo;
            nuevoRevisionDias = parseRevisionDias(payload.revision_dias, 30);
            const primAct = bultos.find(b => b.es_primario) || bultos[0] || null;
            snapshotJson = {
                bulto_sku: primAct ? primAct.sku : null,
                bulto_costo_kg_en_decision: primAct ? primAct.costo_kg : null,
                bulto_stock_en_decision: primAct ? primAct.stock_bultos : null,
                bultos_stock: bultosStockSnap,
                bultos_costo_kg: bultosCostoSnap,
                proveedor_nombre: payload.proveedor_nombre ? String(payload.proveedor_nombre).trim().slice(0, 120) : null,
                codigo_proveedor: payload.codigo_proveedor ? String(payload.codigo_proveedor).trim().slice(0, 60) : null,
                descripcion_proveedor: payload.descripcion_proveedor ? String(payload.descripcion_proveedor).trim().slice(0, 200) : null,
                origen_label: payload.origen_label ? String(payload.origen_label).trim().slice(0, 160) : null,
                fecha_referencia: payload.fecha_referencia || null,
                decidido_en: new Date().toISOString()
            };
            if (!nuevoDetalle && payload.proveedor_nombre) {
                nuevoDetalle = `Reposición: ${payload.proveedor_nombre}`;
            }
        } else if (modo === 'RENOVAR_VIGENCIA') {
            nuevoCostoPatron = round2(ing.costo_patron);
            nuevoFuenteTipo = ing.costo_fuente_tipo || 'BULTO_PRIMARIO';
            nuevoDetalle = nota !== null ? nota : (ing.costo_fuente_detalle || null);
            const defaultRev = (nuevoFuenteTipo === 'REPOSICION_PROVEEDOR' || nuevoFuenteTipo === 'MANUAL_DIRECCION') ? 30 : null;
            nuevoRevisionDias = payload.revision_dias !== undefined
                ? parseRevisionDias(payload.revision_dias, defaultRev)
                : (ing.costo_fuente_revision_dias !== null && ing.costo_fuente_revision_dias !== undefined ? Number(ing.costo_fuente_revision_dias) : defaultRev);
            const prevSnap = (ing.costo_fuente_snapshot_json && typeof ing.costo_fuente_snapshot_json === 'object')
                ? ing.costo_fuente_snapshot_json
                : {};
            const primAct = bultos.find(b => b.es_primario) || bultos[0] || null;
            snapshotJson = {
                ...prevSnap,
                bulto_sku: primAct ? primAct.sku : (prevSnap.bulto_sku || null),
                bulto_costo_kg_en_decision: primAct ? primAct.costo_kg : (prevSnap.bulto_costo_kg_en_decision ?? null),
                bulto_stock_en_decision: primAct ? primAct.stock_bultos : (prevSnap.bulto_stock_en_decision ?? null),
                bultos_stock: bultosStockSnap,
                bultos_costo_kg: bultosCostoSnap,
                decidido_en: new Date().toISOString()
            };
        } else if (modo === 'VOLVER_AUTOMATICO') {
            const primAct = bultos.find(b => b.es_primario) || (bultos.length === 1 ? bultos[0] : null);
            if (primAct && primAct.costo_kg > 0) {
                nuevoCostoPatron = primAct.costo_kg;
            }
            nuevoFuenteTipo = 'BULTO_PRIMARIO';
            nuevoDetalle = null;
            nuevoRevisionDias = null;
            snapshotJson = null;
        }

        // Vista previa / simulación exacta del impacto potencial (0 escrituras comerciales)
        const simImpacto = await simularCascada(
            client,
            { tipo: 'INGREDIENTE', ingrediente_id: ingredienteId, nuevo_costo_patron: nuevoCostoPatron },
            { incluir_canal_nodos: true, solo_listas_activas: true }
        );
        const listasMayActivas = (simImpacto.cambios?.listas_b2b || []).filter(
            r => r.disponible === true && String(r.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS'
        );
        const bultosKeys = new Set(bultos.map(b => b.sku_key));
        const subDown = resolverSubgrafoImpactado(snapshot, { tipo: 'INGREDIENTE', ingrediente_id: ingredienteId });
        const skusActivosDownstream = new Set();
        for (const sKey of subDown.artImpactados) {
            if (bultosKeys.has(sKey)) continue;
            const rowsSku = snapshot.listaArticulosBySku.get(sKey) || [];
            if (rowsSku.some(r => r.disponible === true && String(snapshot.listaById.get(r.lista_id)?.canal_comercial || 'MAYORISTA').toUpperCase() !== 'NODOS')) {
                skusActivosDownstream.add(sKey);
            }
        }
        const skusPendientesSet = new Set();
        for (const r of listasMayActivas) {
            const k = normSku(r.articulo_numero);
            if (bultosKeys.has(k)) continue;
            if (Math.abs(Number(r.diff_precio || 0)) > 1.0) skusPendientesSet.add(k);
        }
        const skusAlDiaSet = new Set();
        for (const k of skusActivosDownstream) {
            if (!skusPendientesSet.has(k)) skusAlDiaSet.add(k);
        }

        const ofertasNodosPendientes = simImpacto.puerta_nodos_estado && simImpacto.puerta_nodos_estado.total_ofertas_pendientes !== undefined
            ? Number(simImpacto.puerta_nodos_estado.total_ofertas_pendientes || 0)
            : (simImpacto.cambios?.ofertas_nodos || []).filter(
                o => o.publicado_tienda === true && o.habilitado_lamda !== false && Math.abs(Number(o.diff_vecino ?? o.diff_precio_vecino ?? 0)) > 1.0
            ).length;

        const preview = {
            costo_patron_anterior: round2(ing.costo_patron),
            costo_patron_nuevo: nuevoCostoPatron,
            diff_kg: round2(nuevoCostoPatron - Number(ing.costo_patron || 0)),
            skus_que_quedan_al_dia: skusAlDiaSet.size,
            skus_mayoristas_con_pendiente: skusPendientesSet.size,
            nodos_ofertas_pendientes: ofertasNodosPendientes,
            mixes_afectados: (simImpacto.cambios?.ingredientes || []).filter(x => Number(x.ingrediente_id) !== ingredienteId).length,
            articulos_tecnicos_afectados: (simImpacto.cambios?.articulos || []).length,
            precios_comerciales_modificados: 0
        };

        if (soloSimular) {
            return {
                ok: true,
                solo_simular: true,
                ingrediente_id: ingredienteId,
                modo,
                bulto_seleccionado: bultoSeleccionado,
                ...preview
            };
        }

        // Aplicar cambios únicamente en ingrediente (+ vínculo primario scoped a ingrediente_id)
        if (modo === 'BULTO_PRIMARIO' && bultoSeleccionado) {
            await client.query(
                `INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario)
                 VALUES ($1, $2, false)
                 ON CONFLICT (ingrediente_id, bunker_articulo_id) DO NOTHING`,
                [ingredienteId, bultoSeleccionado.sku]
            );
            // CRÍTICO: limpiar solo dentro de este ingrediente_id (NO por bunker_articulo_id)
            await client.query(
                `UPDATE public.ingrediente_bunker_articulos
                 SET es_vinculo_costo_primario = false
                 WHERE ingrediente_id = $1`,
                [ingredienteId]
            );
            await client.query(
                `UPDATE public.ingrediente_bunker_articulos
                 SET es_vinculo_costo_primario = true
                 WHERE ingrediente_id = $1
                   AND UPPER(BTRIM(bunker_articulo_id)) = UPPER(BTRIM($2))`,
                [ingredienteId, bultoSeleccionado.sku]
            );
            await client.query(
                `UPDATE public.ingredientes
                 SET articulo_vinculado_numero = $2
                 WHERE id = $1`,
                [ingredienteId, bultoSeleccionado.sku]
            );
        }

        await client.query(
            `UPDATE public.ingredientes
             SET costo_patron = $2,
                 costo_fuente_tipo = $3,
                 costo_fuente_detalle = $4,
                 costo_fuente_usuario = $5,
                 costo_fuente_actualizado_en = $6,
                 costo_fuente_revision_dias = $7,
                 costo_fuente_snapshot_json = $8::jsonb
             WHERE id = $1`,
            [
                ingredienteId,
                nuevoCostoPatron,
                nuevoFuenteTipo,
                nuevoDetalle,
                usuario,
                modo === 'VOLVER_AUTOMATICO' ? null : new Date().toISOString(),
                nuevoRevisionDias,
                snapshotJson ? JSON.stringify(snapshotJson) : null
            ]
        );

        // Propagación TÉCNICA únicamente (ingredientes.costo_patron de mixes/puentes y bunker_articulos.costo_base).
        // PROHIBIDO tocar bunker_lista_articulos, nodos_articulos_catalogo o nodos_ofertas_gestor aquí.
        let tecnicosIngActualizados = 0;
        let tecnicosArtActualizados = 0;
        if (actualizarTecnico && Math.abs(nuevoCostoPatron - Number(ing.costo_patron || 0)) > 0.009) {
            const simTec = await simularCascada(
                client,
                { tipo: 'INGREDIENTE', ingrediente_id: ingredienteId, nuevo_costo_patron: nuevoCostoPatron },
                { incluir_canal_nodos: false, solo_listas_activas: false }
            );
            const ingDown = (simTec.cambios?.ingredientes || []).filter(x => Number(x.ingrediente_id) !== ingredienteId);
            if (ingDown.length > 0) {
                await client.query(
                    `UPDATE public.ingredientes AS i
                     SET costo_patron = u.costo_nuevo
                     FROM unnest($1::int[], $2::numeric[]) AS u(id, costo_nuevo)
                     WHERE i.id = u.id`,
                    [
                        ingDown.map(x => Number(x.ingrediente_id)),
                        ingDown.map(x => Number(x.costo_nuevo))
                    ]
                );
                tecnicosIngActualizados = ingDown.length;
            }
            const artDown = simTec.cambios?.articulos || [];
            if (artDown.length > 0) {
                await client.query(
                    `UPDATE public.bunker_articulos AS ba
                     SET costo_base = u.costo_base_nuevo,
                         updated_at = NOW()
                     FROM unnest($1::text[], $2::numeric[]) AS u(art_id, costo_base_nuevo)
                     WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(u.art_id))`,
                    [
                        artDown.map(x => String(x.articulo_id)),
                        artDown.map(x => Number(x.costo_base_nuevo))
                    ]
                );
                tecnicosArtActualizados = artDown.length;
            }
        }

        if (ownClient) await client.query('COMMIT');

        return {
            ok: true,
            aplicado: true,
            ingrediente_id: ingredienteId,
            modo,
            costo_fuente_tipo: nuevoFuenteTipo,
            costo_fuente_revision_dias: nuevoRevisionDias,
            bulto_seleccionado: bultoSeleccionado,
            tecnicos_ingredientes_actualizados: tecnicosIngActualizados,
            tecnicos_articulos_actualizados: tecnicosArtActualizados,
            ...preview
        };
    } catch (err) {
        if (ownClient) await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        if (ownClient) client.release();
    }
}

module.exports = {
    GANANCIA_REAL_MINIMA_DEFAULT,
    COLUMNAS_CRITERIO_COSTO_ING,
    asegurarEsquemaCriteriosCostoIngredientes,
    cargarSnapshotGrafo,
    calcularCostosVivosCatalogo,
    clasificarLdnArticulo,
    resolverSubgrafoImpactado,
    simularCascada,
    aplicarCascada,
    auditarParidadPadron,
    obtenerRadarCostos,
    obtenerCriteriosActivosIngredientes,
    obtenerContextoCriterioIngrediente,
    decidirCriterioCostoIngrediente,
    calcularPrecioB2BLista,
    calcularGananciaRealB2B,
    calcularEscalon2OfertaGestor
};
