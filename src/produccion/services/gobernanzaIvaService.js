'use strict';

/**
 * ============================================================================
 * SERVICIO CENTRAL DE GOBERNANZA FISCAL E IVA (LAMDA)
 * ============================================================================
 * Single Source of Truth para:
 *   1. Esquema aditivo idempotente (ingredientes, bunker_articulos,
 *      nodos_pedidos_items, nodos_ofertas_gestor).
 *   2. Motor matemático puro de IVA compra real, cobertura fiscal informal
 *      opt-in (Modalidad A paridad exacta de ganancia real / Modalidad B tasa
 *      fija) y costo fiscalmente equivalente para comparar proveedores.
 *   3. Perfiles fiscales históricos de proveedores (Motorhome solo lectura) y
 *      sugerencia en 3 niveles al actualizar costos desde listas sin factura.
 *   4. Propagador atómico transversal de IVA Venta maestro
 *      (`sincronizarIvaMaestroTransversal`) hacia toda la familia de
 *      presentaciones hermanas, packs, listas, legacy e historial.
 *   5. Monitor de Salud Fiscal (4 contadores auditables, 100% solo lectura).
 *   6. Simulacro (`dry-run`) y Ejecución auditable de Saneamiento Ola A.
 *
 * Blindajes:
 *   - En Laboratorio (`etiquetas_pruebas` / `LAMDA_MODO_LABORATORIO=true`),
 *     jamás dispara escrituras a Supabase B2B productivo.
 *   - Hacia Motorhome solo ejecuta lectura vía `facturasProveedoresSupabaseService`.
 *   - La cobertura fiscal informal arranca SIEMPRE apagada (`false`).
 */

const historialPreciosService = require('./historialPreciosService');
const facturasSvc = require('./facturasProveedoresSupabaseService');
const {
    desglosarRetencionFiscalExcedente,
    normalizarAlicuotaFiscal,
    obtenerFactorNetoMargen
} = require('./nodosCostosCanonicoService');

const ALICUOTAS_IVA_VALIDAS = new Set([0, 10.5, 21, 27]);
const round2 = (n) => {
    const val = Number(n) || 0;
    return Math.round((val + Math.sign(val) * 1e-11) * 100) / 100;
};
const round4 = (n) => Number((Number(n) || 0).toFixed(4));

let esquemaGobernanzaAsegurado = false;

function esModoLaboratorioEnv() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function normalizarAlicuotaIva(val, fallback = 21) {
    if (val === undefined || val === null || val === '') return Number(fallback);
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0 || n > 90) return Number(fallback);
    return Number(n.toFixed(2));
}

function normalizarModoCoberturaInformal(modo) {
    const m = String(modo || '').trim().toUpperCase();
    if (m === 'TASA_FIJA' || m === 'FIJA' || m === 'MODALIDAD_B') return 'TASA_FIJA';
    return 'PARIDAD_GANANCIA';
}

function normalizarEstadoFiscalCompra(estado) {
    const e = String(estado || '').trim().toUpperCase();
    if (['VALIDADO_FACTURA', 'ESTIMADO_PROVEEDOR', 'DEFINIDO_OPERADOR', 'SIN_VALIDAR'].includes(e)) return e;
    return 'SIN_VALIDAR';
}

/**
 * Crea columnas aditivas de forma idempotente (fast-path en RAM).
 * Jamás altera precios, costos ni alícuotas existentes.
 */
async function asegurarEsquemaGobernanzaIva(poolOrClient, opciones = {}) {
    const forzar = Boolean(opciones && opciones.forzar);
    if (esquemaGobernanzaAsegurado && !forzar) return true;
    await poolOrClient.query(`
        ALTER TABLE public.ingredientes
            ADD COLUMN IF NOT EXISTS alicuota_iva_venta NUMERIC(5,2) NULL,
            ADD COLUMN IF NOT EXISTS alicuota_iva_compra_real NUMERIC(5,2) NULL,
            ADD COLUMN IF NOT EXISTS compra_tiene_credito_fiscal BOOLEAN NOT NULL DEFAULT true,
            ADD COLUMN IF NOT EXISTS estado_fiscal_compra VARCHAR(32) NOT NULL DEFAULT 'SIN_VALIDAR',
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_activa BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_modo VARCHAR(24) NOT NULL DEFAULT 'PARIDAD_GANANCIA',
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_pct NUMERIC(6,2) NULL;

        ALTER TABLE public.bunker_articulos
            ADD COLUMN IF NOT EXISTS alicuota_iva_compra_real NUMERIC(5,2) NULL,
            ADD COLUMN IF NOT EXISTS compra_tiene_credito_fiscal BOOLEAN NOT NULL DEFAULT true,
            ADD COLUMN IF NOT EXISTS estado_fiscal_compra VARCHAR(32) NOT NULL DEFAULT 'SIN_VALIDAR',
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_activa BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_modo VARCHAR(24) NOT NULL DEFAULT 'PARIDAD_GANANCIA',
            ADD COLUMN IF NOT EXISTS cobertura_fiscal_informal_pct NUMERIC(6,2) NULL;

        ALTER TABLE public.nodos_pedidos_items
            ADD COLUMN IF NOT EXISTS alicuota_iva_pct NUMERIC(5,2) NULL,
            ADD COLUMN IF NOT EXISTS retencion_iva_item NUMERIC(14,2) NULL,
            ADD COLUMN IF NOT EXISTS retencion_iibb_item NUMERIC(14,2) NULL;

        ALTER TABLE public.nodos_ofertas_gestor
            ADD COLUMN IF NOT EXISTS modo_fijacion_precio VARCHAR(24) NOT NULL DEFAULT 'PORCENTAJE';
    `);
    esquemaGobernanzaAsegurado = true;
    return true;
}

/**
 * Calcula la cobertura fiscal informal (opt-in, apagada por defecto).
 * - Modalidad A (`PARIDAD_GANANCIA`):
 *     cobertura_pct = iva / (1 - iva - iibb * (1 + iva))
 *     -> 21% IVA, 4% IIBB => +28.32% sobre costo (exact parity de ganancia_real).
 *     -> 10.5% IVA, 4% IIBB => +12.34% sobre costo.
 * - Modalidad B (`TASA_FIJA`): porcentaje fijo configurado por Dirección/Contador.
 */
function calcularCoberturaFiscalInformal({
    costoBulto = 0,
    ivaVentaPct = 21,
    iibbPct = 4,
    tieneCreditoFiscal = true,
    coberturaActiva = false,
    modo = 'PARIDAD_GANANCIA',
    tasaFijaPct = null
} = {}) {
    const modoNorm = normalizarModoCoberturaInformal(modo);
    const costo = Number(costoBulto || 0);
    if (tieneCreditoFiscal !== false || !coberturaActiva || !Number.isFinite(costo) || costo <= 0) {
        return {
            activa: false,
            modo: modoNorm,
            cobertura_pct: 0,
            cobertura_factor: 0,
            cobertura_monto: 0
        };
    }

    const iva = Math.max(0, normalizarAlicuotaIva(ivaVentaPct, 21)) / 100;
    const iibb = Math.max(0, Number(iibbPct ?? 4)) / 100;

    let factor = 0;
    if (modoNorm === 'TASA_FIJA') {
        const tasa = Math.max(0, Number(tasaFijaPct ?? 0));
        factor = tasa / 100;
    } else {
        const denom = 1 - iva - (iibb * (1 + iva));
        factor = denom > 0.05 ? (iva / denom) : iva;
    }

    return {
        activa: true,
        modo: modoNorm,
        cobertura_pct: Number((factor * 100).toFixed(2)),
        cobertura_factor: factor,
        cobertura_monto: round2(costo * factor)
    };
}

/**
 * Comparador de Costo Fiscalmente Equivalente para Conciliar IA.
 * Permite comparar una oferta informal ($1.000 sin CAE) contra una formal ($1.080 + IVA).
 */
function calcularCostoFiscalmenteEquivalente({
    costoKilo = 0,
    ivaVentaPct = 21,
    iibbPct = 4,
    tieneCreditoFiscal = true,
    modo = 'PARIDAD_GANANCIA',
    tasaFijaPct = null
} = {}) {
    const nominal = Number(costoKilo || 0);
    if (!Number.isFinite(nominal) || nominal <= 0 || tieneCreditoFiscal !== false) {
        return {
            costo_nominal_kg: round2(Math.max(0, nominal)),
            costo_equivalente_kg: round2(Math.max(0, nominal)),
            recargo_fiscal_kg: 0,
            recargo_fiscal_pct: 0
        };
    }
    const cob = calcularCoberturaFiscalInformal({
        costoBulto: nominal,
        ivaVentaPct,
        iibbPct,
        tieneCreditoFiscal: false,
        coberturaActiva: true,
        modo,
        tasaFijaPct
    });
    return {
        costo_nominal_kg: round2(nominal),
        costo_equivalente_kg: round2(nominal + cob.cobertura_monto),
        recargo_fiscal_kg: round2(cob.cobertura_monto),
        recargo_fiscal_pct: cob.cobertura_pct
    };
}

/**
 * Calcula el IVA Compra real (crédito fiscal) de un artículo o mix.
 * Reemplaza definitivamente el hardcode `costoBulto * 0.21`.
 */
function calcularIvaCompraReal({
    costoBulto = 0,
    ivaVentaPct = 21,
    ivaCompraRealPct = null,
    tieneCreditoFiscal = true,
    fraccionInformalPeso = 0
} = {}) {
    const costo = Number(costoBulto || 0);
    if (!Number.isFinite(costo) || costo <= 0) return 0;
    if (tieneCreditoFiscal === false) return 0;

    const alicRaw = (ivaCompraRealPct !== null && ivaCompraRealPct !== undefined && ivaCompraRealPct !== '' && Number.isFinite(Number(ivaCompraRealPct)))
        ? Number(ivaCompraRealPct)
        : Number(ivaVentaPct ?? 21);
    const alic = Math.max(0, alicRaw);
    if (alic <= 0) return 0;

    const fracInf = Math.min(1, Math.max(0, Number(fraccionInformalPeso || 0)));
    const proporcionFormal = Math.max(0, 1 - fracInf);
    return round2(costo * proporcionFormal * (alic / 100));
}

/**
 * Calcula el precio neto y final de una lista aplicando cobertura fiscal informal
 * SIN multiplicar el margen sobre el impuesto de cobertura.
 */
function calcularPrecioListaConCobertura({
    costoBulto = 0,
    margenPct = 0,
    costoTiempo = 0,
    manoObraActiva = true,
    ivaVentaPct = 21,
    coberturaMonto = 0,
    redondeoEntero = false
} = {}) {
    const cBulto = Math.max(0, Number(costoBulto || 0));
    const margen = Number(margenPct || 0);
    const mo = manoObraActiva !== false ? Number(costoTiempo || 0) : 0;
    const cob = Math.max(0, Number(coberturaMonto || 0));
    const iva = Math.max(0, normalizarAlicuotaIva(ivaVentaPct, 21));

    const precioNeto = (cBulto * (1 + (margen / 100))) + cob + mo;
    const rawFinal = precioNeto * (1 + (iva / 100));
    const precioFinal = redondeoEntero ? Math.round(rawFinal) : round2(rawFinal);

    return {
        precio_neto: round2(precioNeto),
        precio_final: precioFinal,
        iva_pct: iva,
        cobertura_monto: round2(cob)
    };
}

/**
 * Calcula el % en peso de ingredientes sin crédito fiscal dentro de un mix/receta compuesta.
 */
function calcularFraccionInformalCompuesto(ingIdOrList, ingById, mixCompByMixId, visited = new Set()) {
    if (!ingById || !mixCompByMixId) return 0;
    let totalPeso = 0;
    let pesoInformal = 0;

    const items = Array.isArray(ingIdOrList)
        ? ingIdOrList
        : (mixCompByMixId.get(Number(ingIdOrList)) || []);

    for (const it of items) {
        const iid = Number(it.ingrediente_id || it.ing_id);
        const cant = Number(it.cantidad || it.cant || 0);
        if (!Number.isFinite(iid) || cant <= 0) continue;
        const ing = ingById.get(iid);
        if (ing && (ing.es_insumo === true || ing.es_insumo === 't')) continue;

        totalPeso += cant;
        if (mixCompByMixId.has(iid) && !visited.has(iid)) {
            visited.add(iid);
            const subFrac = calcularFraccionInformalCompuesto(iid, ingById, mixCompByMixId, visited);
            visited.delete(iid);
            pesoInformal += cant * subFrac;
        } else if (ing && ing.compra_tiene_credito_fiscal === false) {
            pesoInformal += cant;
        }
    }

    if (totalPeso <= 0) return 0;
    return Number((pesoInformal / totalPeso).toFixed(4));
}

/**
 * Construye perfiles fiscales históricos por proveedor desde Motorhome (100% solo lectura).
 */
function construirPerfilesFiscalesProveedores(datasetMotorhome) {
    const map = new Map();
    const lineas = Array.isArray(datasetMotorhome?.lineas) ? datasetMotorhome.lineas : [];
    for (const ln of lineas) {
        if (ln.es_nota_credito) continue;
        const pNorm = ln.proveedor_norm || facturasSvc.normalizarNombreProveedor(ln.proveedor_nombre || '');
        if (!pNorm) continue;
        if (!map.has(pNorm)) {
            map.set(pNorm, {
                proveedor_norm: pNorm,
                proveedor_nombre: ln.proveedor_nombre || pNorm,
                facturas_set: new Set(),
                total_lineas: 0,
                formal_21: 0,
                formal_105: 0,
                formal_otros: 0,
                informal_0: 0
            });
        }
        const entry = map.get(pNorm);
        entry.total_lineas++;
        if (ln.factura_id) entry.facturas_set.add(ln.factura_id);
        if (ln.tiene_credito_fiscal === false && Number(ln.iva_real) === 0) {
            entry.informal_0++;
        } else if (Number(ln.iva_real) === 10.5) {
            entry.formal_105++;
        } else if (Number(ln.iva_real) === 21) {
            entry.formal_21++;
        } else if (ln.tiene_credito_fiscal) {
            entry.formal_otros++;
        }
    }

    const out = {};
    for (const [pNorm, entry] of map.entries()) {
        const formales = entry.formal_21 + entry.formal_105 + entry.formal_otros;
        let perfil = 'MIXTO';
        if (entry.informal_0 === 0 && formales > 0) perfil = 'FORMAL_100';
        else if (formales === 0 && entry.informal_0 > 0) perfil = 'INFORMAL_HABITUAL';
        else if (entry.informal_0 >= formales) perfil = 'INFORMAL_HABITUAL';

        const tieneCfSugerido = perfil !== 'INFORMAL_HABITUAL';
        out[pNorm] = {
            proveedor_norm: pNorm,
            proveedor_nombre: entry.proveedor_nombre,
            facturas_count: entry.facturas_set.size,
            total_lineas: entry.total_lineas,
            formal_21: entry.formal_21,
            formal_105: entry.formal_105,
            formal_otros: entry.formal_otros,
            informal_0: entry.informal_0,
            perfil,
            tiene_credito_fiscal_sugerido: tieneCfSugerido
        };
    }
    return out;
}

/**
 * Sugiere la condición fiscal de compra en 3 niveles para una lista de proveedor sin factura:
 *   - Nivel 1: Última factura real de ESE proveedor + SKU/ingrediente en Motorhome (`VALIDADO_FACTURA`).
 *   - Nivel 2: Perfil fiscal histórico de ESE proveedor en Motorhome (`ESTIMADO_PROVEEDOR`).
 *   - Nivel 3: Proveedor sin historial -> formal con IVA compra = IVA venta maestro (`ESTIMADO_PROVEEDOR`, `pendiente_validar_factura: true`).
 */
function sugerirCondicionFiscalCompra({
    proveedorNombre = '',
    sku = '',
    artLamda = null,
    datasetMotorhome = null,
    mapaLocal = null,
    perfilesProveedores = null
} = {}) {
    const ivaVentaMaestro = (artLamda?.porcentaje_iva !== null && artLamda?.porcentaje_iva !== undefined && Number.isFinite(Number(artLamda.porcentaje_iva)))
        ? Number(artLamda.porcentaje_iva)
        : 21;
    const pNorm = facturasSvc.normalizarNombreProveedor(proveedorNombre || '');
    const perfiles = perfilesProveedores || construirPerfilesFiscalesProveedores(datasetMotorhome);
    const perfilProv = pNorm ? (perfiles[pNorm] || null) : null;

    // Nivel 1: Buscar última factura real de ese proveedor vinculada al SKU
    if (pNorm && datasetMotorhome?.lineas?.length && mapaLocal && sku) {
        const resMatch = facturasSvc.resolverLineasParaSku(mapaLocal, datasetMotorhome, {
            articuloId: sku,
            artLamda,
            incluirNivel3: false
        });
        const hitProv = (resMatch.vinculados || []).find(v => !v.es_nota_credito && v.proveedor_norm === pNorm);
        if (hitProv) {
            const tieneCf = Boolean(hitProv.tiene_credito_fiscal);
            return {
                nivel: 1,
                origen: 'HISTORIAL_EXACTO_PROVEEDOR_SKU',
                tiene_credito_fiscal: tieneCf,
                alicuota_iva_compra_real: tieneCf ? (hitProv.iva_real ?? ivaVentaMaestro) : 0,
                estado_fiscal_compra: 'VALIDADO_FACTURA',
                perfil_proveedor: perfilProv ? perfilProv.perfil : (tieneCf ? 'FORMAL_100' : 'INFORMAL_HABITUAL'),
                pendiente_validar_factura: false,
                iva_venta_maestro: ivaVentaMaestro,
                detalle: `Última compra real a ${hitProv.proveedor_nombre} (${hitProv.fecha_emision || 's/f'} · ${hitProv.tipo_comprobante || 'Cbte'}): ${tieneCf ? `IVA ${hitProv.iva_real}% c/CF` : '0% Informal sin CF'}`
            };
        }
    }

    // Nivel 2: Perfil fiscal histórico de ese proveedor en Motorhome
    if (perfilProv) {
        const tieneCf = perfilProv.tiene_credito_fiscal_sugerido;
        let alicEstimada = ivaVentaMaestro;
        if (!tieneCf) {
            alicEstimada = 0;
        } else if (perfilProv.formal_21 === 0 && perfilProv.formal_105 > 0) {
            alicEstimada = 10.5;
        }
        return {
            nivel: 2,
            origen: 'PERFIL_HISTORICO_PROVEEDOR',
            tiene_credito_fiscal: tieneCf,
            alicuota_iva_compra_real: alicEstimada,
            estado_fiscal_compra: 'ESTIMADO_PROVEEDOR',
            perfil_proveedor: perfilProv.perfil,
            pendiente_validar_factura: true,
            iva_venta_maestro: ivaVentaMaestro,
            detalle: `Perfil histórico de ${perfilProv.proveedor_nombre}: ${perfilProv.formal_21 + perfilProv.formal_105} formales / ${perfilProv.informal_0} informales (${tieneCf ? `sugiere Formal IVA ${alicEstimada}%` : 'sugiere Informal 0% sin CF'})`
        };
    }

    // Nivel 3: Proveedor nuevo sin historial en Motorhome
    return {
        nivel: 3,
        origen: 'DEFAULT_PROVEEDOR_NUEVO',
        tiene_credito_fiscal: true,
        alicuota_iva_compra_real: ivaVentaMaestro,
        estado_fiscal_compra: 'ESTIMADO_PROVEEDOR',
        perfil_proveedor: 'SIN_HISTORIAL',
        pendiente_validar_factura: true,
        iva_venta_maestro: ivaVentaMaestro,
        detalle: `Proveedor sin historial fiscal en Motorhome: se asume Formal (IVA ${ivaVentaMaestro}% = IVA venta maestro). Pendiente validar con factura.`
    };
}

/**
 * Resuelve la familia fiscal completa de un SKU:
 *   - El SKU objetivo
 *   - Su(s) ingrediente(s) madre si es mono-ingrediente
 *   - Todas las presentaciones hermanas (articulo_vinculado_numero, junction, recetas mono)
 *   - Todos los packs derivados (pack_hijo_codigo recursivo)
 */
async function resolverFamiliaFiscalSku(runner, skuObjetivo) {
    const skuClean = String(skuObjetivo || '').trim();
    const skuUp = skuClean.toUpperCase();
    const [artRes, ingRelRes] = await Promise.all([
        runner.query(`
            SELECT ba.articulo_id, COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.descripcion) AS descripcion,
                   ba.porcentaje_iva, ba.kilos_unidad, ba.costo_base, ba.pack_hijo_codigo,
                   COALESCE(bf.nombre, '') AS familia_nombre
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        `),
        runner.query(`
            WITH rec_mono AS (
                SELECT r.articulo_numero AS sku,
                       MIN(ri.ingrediente_id) AS ingrediente_id
                FROM public.recetas r
                JOIN public.receta_ingredientes ri ON ri.receta_id = r.id
                JOIN public.ingredientes i ON i.id = ri.ingrediente_id
                WHERE COALESCE(i.es_insumo, false) = false
                  AND COALESCE(BTRIM(r.articulo_numero), '') <> ''
                GROUP BY r.articulo_numero
                HAVING COUNT(DISTINCT ri.ingrediente_id) = 1
            )
            SELECT i.id AS ingrediente_id,
                   i.nombre AS ingrediente_nombre,
                   i.articulo_vinculado_numero AS sku_primario,
                   iba.bunker_articulo_id AS sku_junction,
                   rm.sku AS sku_receta_mono
            FROM public.ingredientes i
            LEFT JOIN public.ingrediente_bunker_articulos iba ON iba.ingrediente_id = i.id
            LEFT JOIN rec_mono rm ON rm.ingrediente_id = i.id
        `)
    ]);

    const artByUp = new Map();
    const packsByHijoUp = new Map();
    for (const a of artRes.rows) {
        const up = String(a.articulo_id || '').trim().toUpperCase();
        if (!up) continue;
        artByUp.set(up, a);
        const hUp = a.pack_hijo_codigo ? String(a.pack_hijo_codigo).trim().toUpperCase() : '';
        if (hUp && hUp !== up) {
            if (!packsByHijoUp.has(hUp)) packsByHijoUp.set(hUp, []);
            packsByHijoUp.get(hUp).push(up);
        }
    }

    const ingsBySkuUp = new Map();
    const skusByIngId = new Map();
    const addRel = (sRaw, iid) => {
        const up = String(sRaw || '').trim().toUpperCase();
        const id = Number(iid);
        if (!up || !Number.isFinite(id) || !artByUp.has(up)) return;
        if (!ingsBySkuUp.has(up)) ingsBySkuUp.set(up, new Set());
        ingsBySkuUp.get(up).add(id);
        if (!skusByIngId.has(id)) skusByIngId.set(id, new Set());
        skusByIngId.get(id).add(up);
    };
    for (const r of ingRelRes.rows) {
        addRel(r.sku_primario, r.ingrediente_id);
        addRel(r.sku_junction, r.ingrediente_id);
        addRel(r.sku_receta_mono, r.ingrediente_id);
    }

    const esProduccionInterna = (up) => {
        const a = artByUp.get(up);
        if (!a) return true;
        const fam = String(a.familia_nombre || '').toLowerCase().trim();
        const desc = String(a.descripcion || '').toLowerCase().trim();
        return fam === 'produccion' || desc === 'articulo puente' || desc === 'unidad productiva' || up.startsWith('PROD');
    };

    const skusFamilia = new Set();
    const ingIdsFamilia = new Set();
    const queue = [];

    if (artByUp.has(skuUp)) {
        skusFamilia.add(skuUp);
        queue.push(skuUp);
    }
    // También incluir si es un pack hijo para propagar hacia arriba
    while (queue.length > 0) {
        const cur = queue.shift();
        const ings = ingsBySkuUp.get(cur);
        if (ings) {
            for (const iid of ings) {
                if (!ingIdsFamilia.has(iid)) {
                    ingIdsFamilia.add(iid);
                    const sibs = skusByIngId.get(iid);
                    if (sibs) {
                        for (const sUp of sibs) {
                            if (!skusFamilia.has(sUp) && !esProduccionInterna(sUp)) {
                                skusFamilia.add(sUp);
                                queue.push(sUp);
                            }
                        }
                    }
                }
            }
        }
        const packs = packsByHijoUp.get(cur);
        if (packs) {
            for (const pUp of packs) {
                if (!skusFamilia.has(pUp) && !esProduccionInterna(pUp)) {
                    skusFamilia.add(pUp);
                    queue.push(pUp);
                }
            }
        }
    }

    return {
        ingrediente_ids: [...ingIdsFamilia],
        skus: [...skusFamilia].map(up => artByUp.get(up)).filter(Boolean)
    };
}

/**
 * Hereda el porcentaje_iva maestro desde un ingrediente o artículo hermano.
 */
async function resolverIvaMaestroHeredado(runner, { ingredienteId = null, skuHermano = null, fallback = 21 } = {}) {
    if (ingredienteId) {
        const resIng = await runner.query(
            `SELECT i.alicuota_iva_venta,
                    ba.porcentaje_iva AS iva_bulto
             FROM public.ingredientes i
             LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(i.articulo_vinculado_numero))
             WHERE i.id = $1 LIMIT 1`,
            [Number(ingredienteId)]
        );
        if (resIng.rows[0]) {
            const r = resIng.rows[0];
            if (r.alicuota_iva_venta !== null && r.alicuota_iva_venta !== undefined) return Number(r.alicuota_iva_venta);
            if (r.iva_bulto !== null && r.iva_bulto !== undefined) return Number(r.iva_bulto);
        }
        const resSib = await runner.query(
            `SELECT ba.porcentaje_iva
             FROM public.ingrediente_bunker_articulos iba
             JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(iba.bunker_articulo_id))
             WHERE iba.ingrediente_id = $1 AND ba.porcentaje_iva IS NOT NULL
             ORDER BY ba.kilos_unidad DESC NULLS LAST
             LIMIT 1`,
            [Number(ingredienteId)]
        );
        if (resSib.rows[0]?.porcentaje_iva !== undefined && resSib.rows[0]?.porcentaje_iva !== null) {
            return Number(resSib.rows[0].porcentaje_iva);
        }
    }
    if (skuHermano) {
        const resArt = await runner.query(
            `SELECT porcentaje_iva FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1)) LIMIT 1`,
            [String(skuHermano).trim()]
        );
        if (resArt.rows[0]?.porcentaje_iva !== undefined && resArt.rows[0]?.porcentaje_iva !== null) {
            return Number(resArt.rows[0].porcentaje_iva);
        }
    }
    return Number(fallback);
}

/**
 * Recalcula todas las filas de `bunker_lista_articulos` de un SKU dado con un IVA maestro,
 * preservando intactos el Precio Neto y `margen_ganancia`, normalizando `modo_iva = 'COMPLETO'`.
 */
async function recalcularListasDeSkuConIvaMaestro(client, {
    skuOficial,
    nuevoIva,
    usuario = 'OPERADOR',
    origenCambio = 'GOBERNANZA_IVA_MAESTRO',
    articulosNodosActualizados = new Set(),
    cambiosHistorial = [],
    soloSiDifiere = false
}) {
    const resArt = await client.query(
        `SELECT articulo_id, costo_base, kilos_unidad, porcentaje_iva,
                compra_tiene_credito_fiscal,
                cobertura_fiscal_informal_activa,
                cobertura_fiscal_informal_modo,
                cobertura_fiscal_informal_pct
         FROM public.bunker_articulos
         WHERE LOWER(TRIM(articulo_id)) = LOWER(TRIM($1))
         LIMIT 1`,
        [skuOficial]
    );
    if (resArt.rows.length === 0) return { listas_recalculadas: 0, cambios: [] };

    const art = resArt.rows[0];
    const skuExacto = art.articulo_id;
    const kilosUnidad = parseFloat(art.kilos_unidad) || 1;
    const costoBase = parseFloat(art.costo_base) || 0;
    const costoKilo = kilosUnidad > 0 ? Number((costoBase / kilosUnidad).toFixed(4)) : costoBase;

    const resListas = await client.query(
        `SELECT la.id, la.lista_id, la.costo_tiempo, COALESCE(la.mano_obra_activa, true) AS mano_obra_activa,
                la.margen_ganancia, la.iva, COALESCE(la.modo_iva, 'COMPLETO') AS modo_iva,
                la.precio_final, la.costo_base_sobrescrito, COALESCE(la.disponible, true) AS disponible,
                COALESCE(la.en_suspenso, false) AS en_suspenso,
                COALESCE(blp.canal_comercial, 'MAYORISTA') AS canal_comercial,
                blp.nombre AS lista_nombre
         FROM public.bunker_lista_articulos la
         JOIN public.bunker_listas_precios blp ON blp.id = la.lista_id
         WHERE LOWER(TRIM(la.articulo_numero)) = LOWER(TRIM($1))`,
        [skuExacto]
    );

    let listasModificadas = 0;
    const detalles = [];
    for (const la of resListas.rows) {
        const ivaAnteriorFila = la.iva !== null && la.iva !== undefined ? Number(la.iva) : null;
        const modoAnterior = String(la.modo_iva || 'COMPLETO').toUpperCase();
        if (soloSiDifiere && ivaAnteriorFila !== null && Math.abs(ivaAnteriorFila - nuevoIva) < 0.01 && modoAnterior === 'COMPLETO') {
            continue;
        }

        const esCanalNodos = String(la.canal_comercial || '').toUpperCase() === 'NODOS';
        if (esCanalNodos && la.disponible === true) {
            articulosNodosActualizados.add(String(skuExacto));
        }

        const resInsLista = await client.query(
            `SELECT SUM(COALESCE(li.cantidad, 0) * COALESCE(ing.costo_patron, ba.costo_base, li.costo_unitario_capturado, 0)) AS total_insumos
             FROM public.bunker_lista_insumos li
             LEFT JOIN public.ingredientes ing ON ing.id::text = li.insumo_articulo_numero
             LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = li.insumo_articulo_numero
             WHERE li.lista_articulo_id = $1 AND COALESCE(li.incluido, true) = true`,
            [la.id]
        );
        const costoInsumosLista = parseFloat(resInsLista.rows[0]?.total_insumos) || 0;
        const costoTiempo = la.mano_obra_activa !== false ? (parseFloat(la.costo_tiempo) || 0) : 0;
        const margen = parseFloat(la.margen_ganancia) || 0;
        const baseCostoLista = (la.costo_base_sobrescrito !== null && la.costo_base_sobrescrito !== undefined && parseFloat(la.costo_base_sobrescrito) > 0)
            ? Number((parseFloat(la.costo_base_sobrescrito) * kilosUnidad).toFixed(2))
            : costoBase;

        const costoTotalConInsumos = baseCostoLista + costoInsumosLista;
        const cob = calcularCoberturaFiscalInformal({
            costoBulto: costoTotalConInsumos,
            ivaVentaPct: nuevoIva,
            iibbPct: 4,
            tieneCreditoFiscal: art.compra_tiene_credito_fiscal !== false,
            coberturaActiva: art.cobertura_fiscal_informal_activa === true,
            modo: art.cobertura_fiscal_informal_modo || 'PARIDAD_GANANCIA',
            tasaFijaPct: art.cobertura_fiscal_informal_pct
        });

        const calcPrecio = calcularPrecioListaConCobertura({
            costoBulto: costoTotalConInsumos,
            margenPct: margen,
            costoTiempo,
            manoObraActiva: la.mano_obra_activa !== false,
            ivaVentaPct: nuevoIva,
            coberturaMonto: cob.cobertura_monto,
            redondeoEntero: esCanalNodos
        });

        const pfAnterior = Number(la.precio_final || 0);
        // Preservar precio_final si es $0 en fila inactiva/suspenso sin costo
        const pfNuevo = (pfAnterior === 0 && !la.disponible && costoTotalConInsumos === 0) ? 0 : calcPrecio.precio_final;

        await client.query(
            `UPDATE public.bunker_lista_articulos
             SET iva = $1,
                 modo_iva = 'COMPLETO',
                 precio_final = $2,
                 updated_at = NOW()
             WHERE id = $3`,
            [nuevoIva, pfNuevo, la.id]
        );

        cambiosHistorial.push({
            articulo_numero: skuExacto,
            lista_id: la.lista_id,
            costo_anterior: Number(la.costo_base_sobrescrito || costoKilo || 0),
            costo_nuevo: Number(la.costo_base_sobrescrito || costoKilo || 0),
            precio_anterior: pfAnterior,
            precio_nuevo: pfNuevo,
            porcentaje_iva: nuevoIva,
            origen_cambio: origenCambio,
            usuario
        });

        detalles.push({
            lista_id: la.lista_id,
            lista_nombre: la.lista_nombre,
            disponible: la.disponible,
            en_suspenso: la.en_suspenso,
            iva_anterior: ivaAnteriorFila,
            iva_nuevo: nuevoIva,
            precio_anterior: pfAnterior,
            precio_nuevo: pfNuevo
        });
        listasModificadas++;
    }

    return { listas_recalculadas: listasModificadas, cambios: detalles };
}

/**
 * Propagador Atómico Transversal de IVA Venta maestro.
 * Actualiza en UNA sola transacción:
 *   - ingrediente madre (si es mono-ingrediente)
 *   - SKU objetivo + hermanos + packs (si `propagarFamilia !== false`)
 *   - TODAS las filas de `bunker_lista_articulos` (activas, suspenso e inactivas, modo_iva='COMPLETO')
 *   - `public.precios_articulos.iva`
 *   - auditoría en `bunker_historial_cambios_precios`
 */
async function sincronizarIvaMaestroTransversal(client, {
    articuloId,
    nuevoIva,
    skusAdicionales = [],
    propagarFamilia = true,
    usuario = 'OPERADOR',
    origenCambio = 'ALINEACION_IVA_FACTURA_REAL',
    registrarHistorial = true,
    articulosNodosActualizados = new Set(),
    cambiosHistorial = []
}) {
    await asegurarEsquemaGobernanzaIva(client);
    const ivaNum = Number(nuevoIva);
    if (!Number.isFinite(ivaNum) || !ALICUOTAS_IVA_VALIDAS.has(ivaNum)) {
        const err = new Error(`Alícuota de IVA inválida (${nuevoIva}). Valores admitidos: 0, 10.5, 21 o 27.`);
        err.statusCode = 400;
        throw err;
    }

    const skusTargetMap = new Map();
    const ingIdsTarget = new Set();

    const addSku = async (skuRaw) => {
        const clean = String(skuRaw || '').trim();
        if (!clean) return;
        const fam = propagarFamilia
            ? await resolverFamiliaFiscalSku(client, clean)
            : { ingrediente_ids: [], skus: [] };

        if (fam.skus.length > 0) {
            for (const s of fam.skus) skusTargetMap.set(s.articulo_id.toUpperCase(), s);
            for (const iid of fam.ingrediente_ids) ingIdsTarget.add(iid);
        } else {
            const r = await client.query(
                `SELECT articulo_id, porcentaje_iva FROM public.bunker_articulos WHERE LOWER(TRIM(articulo_id)) = LOWER(TRIM($1)) LIMIT 1`,
                [clean]
            );
            if (r.rows[0]) skusTargetMap.set(r.rows[0].articulo_id.toUpperCase(), r.rows[0]);
        }
    };

    await addSku(articuloId);
    if (Array.isArray(skusAdicionales)) {
        for (const extra of skusAdicionales) {
            await addSku(extra);
        }
    }

    if (skusTargetMap.size === 0) {
        return { actualizados: [], ingrediente_ids_actualizados: [], articulos_nodos_actualizados: [] };
    }

    if (ingIdsTarget.size > 0) {
        await client.query(
            `UPDATE public.ingredientes
             SET alicuota_iva_venta = $1
             WHERE id = ANY($2::int[])`,
            [ivaNum, [...ingIdsTarget]]
        );
    }

    const actualizados = [];
    const skusModificados = [];

    for (const artInfo of skusTargetMap.values()) {
        const skuOficial = artInfo.articulo_id;
        const ivaAnterior = artInfo.porcentaje_iva !== null && artInfo.porcentaje_iva !== undefined ? Number(artInfo.porcentaje_iva) : null;
        const cambioBaIva = ivaAnterior === null || Math.abs(ivaAnterior - ivaNum) >= 0.05;

        if (cambioBaIva) {
            await client.query(
                `UPDATE public.bunker_articulos
                 SET porcentaje_iva = $1,
                     updated_at = NOW()
                 WHERE TRIM(articulo_id) = TRIM($2)`,
                [ivaNum, skuOficial]
            );
        }

        const recRes = await recalcularListasDeSkuConIvaMaestro(client, {
            skuOficial,
            nuevoIva: ivaNum,
            usuario,
            origenCambio,
            articulosNodosActualizados,
            cambiosHistorial,
            soloSiDifiere: true
        });

        if (cambioBaIva || recRes.listas_recalculadas > 0) {
            await client.query(
                `UPDATE public.precios_articulos
                 SET iva = $1
                 WHERE UPPER(TRIM(articulo)) = UPPER(TRIM($2))`,
                [ivaNum, skuOficial]
            );

            skusModificados.push(skuOficial);
            actualizados.push({
                articulo_id: skuOficial,
                iva_anterior: ivaAnterior,
                iva_nuevo: ivaNum,
                listas_recalculadas: recRes.listas_recalculadas,
                detalles_listas: recRes.cambios
            });
        }
    }

    if (registrarHistorial && cambiosHistorial.length > 0) {
        await historialPreciosService.registrarCambiosLote({
            client,
            cambios: cambiosHistorial,
            origen_cambio: origenCambio,
            usuario
        });
    }

    return {
        actualizados,
        skus_modificados: skusModificados,
        ingrediente_ids_actualizados: [...ingIdsTarget],
        articulos_nodos_actualizados: [...articulosNodosActualizados]
    };
}

/**
 * Hooks post-commit transversales tras cambios de IVA maestro.
 * - Canal Nodos: recalcula `nodos_articulos_catalogo` y ofertas respetando `modo_fijacion_precio`.
 * - Combos: recalcula combos compuestos afectados.
 * - Portal B2B (Supabase): SOLO corre en Producción (`!esModoLaboratorioEnv()`).
 */
async function ejecutarHooksPostCommitIva(pool, {
    articulosNodosActualizados = [],
    skusModificados = []
} = {}) {
    const resultado = { nodos: 0, combos: 0, sync_b2b: 'OMITIDO' };

    if (Array.isArray(articulosNodosActualizados) && articulosNodosActualizados.length > 0) {
        try {
            const nodosBarrialesService = require('./nodosBarrialesService');
            for (const artId of articulosNodosActualizados) {
                await nodosBarrialesService.sincronizarCatalogoNodoDesdeBunker(artId);
                resultado.nodos++;
            }
        } catch (err) {
            console.warn('⚠️ [GOBERNANZA-IVA] Aviso sincronizando Nodos:', err.message);
        }
    }

    if (Array.isArray(skusModificados) && skusModificados.length > 0) {
        try {
            const combosCompuestosService = require('./combosCompuestosService');
            await combosCompuestosService.recalcularCombosAfectadosPorCambio(pool, {
                skusModificados
            });
            resultado.combos = skusModificados.length;
        } catch (err) {
            console.warn('⚠️ [GOBERNANZA-IVA] Aviso recalculando combos:', err.message);
        }
    }

    if (esModoLaboratorioEnv()) {
        resultado.sync_b2b = 'OMITIDO_LABORATORIO';
    } else if (Array.isArray(skusModificados) && skusModificados.length > 0) {
        try {
            const { sincronizarB2BPrecios } = require('../../actualizaPrecios/syncB2BPrecios');
            setImmediate(() => {
                Promise.resolve(sincronizarB2BPrecios()).catch(e => {
                    console.warn('⚠️ [GOBERNANZA-IVA] Aviso en syncB2BPrecios post-commit:', e.message);
                });
            });
            resultado.sync_b2b = 'DISPARADO_ASYNC';
        } catch (err) {
            resultado.sync_b2b = `ERROR: ${err.message}`;
        }
    }

    return resultado;
}

/**
 * Helper interno que cruza `bunker_articulos` + `ingredientes` + `lotes` + `precios_articulos`
 * contra Motorhome (100% solo lectura) para el Monitor de Salud Fiscal y el Simulacro Ola A.
 */
async function recolectarDiagnosticoFiscalCompleto(runner, { forzarRefresco = false } = {}) {
    await asegurarEsquemaGobernanzaIva(runner);

    const [
        dataset,
        mapa,
        listasRes,
        blaRes,
        baRes,
        nodosCatRes,
        nodosOfertasRes,
        nodosMaestroRes,
        lotesRes,
        paRes
    ] = await Promise.all([
        facturasSvc.obtenerDatasetFacturasMotorhome({ forzarRefresco }),
        facturasSvc.cargarMapaRelacionalLocal(runner),
        runner.query(`SELECT id, nombre, activa, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial FROM public.bunker_listas_precios ORDER BY id`),
        runner.query(`
            SELECT bla.id, bla.lista_id, bla.articulo_numero, bla.iva, bla.modo_iva,
                   bla.precio_final, bla.margen_ganancia, bla.costo_tiempo,
                   bla.costo_base_sobrescrito,
                   COALESCE(bla.mano_obra_activa, true) AS mano_obra_activa,
                   COALESCE(bla.disponible, true) AS disponible,
                   COALESCE(bla.en_suspenso, false) AS en_suspenso,
                   ba.porcentaje_iva AS ba_iva,
                   ba.costo_base AS ba_costo_base,
                   ba.kilos_unidad AS ba_kilos,
                   COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.descripcion) AS descripcion,
                   blp.nombre AS lista_nombre,
                   COALESCE(blp.canal_comercial, 'MAYORISTA') AS canal_comercial,
                   COALESCE(blp.activa, true) AS lista_activa
            FROM public.bunker_lista_articulos bla
            JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(bla.articulo_numero))
            JOIN public.bunker_listas_precios blp ON blp.id = bla.lista_id
        `),
        runner.query(`
            SELECT ba.articulo_id, COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.descripcion) AS descripcion,
                   ba.porcentaje_iva, ba.costo_base, ba.kilos_unidad, ba.pack_hijo_codigo,
                   ba.alicuota_iva_compra_real, ba.compra_tiene_credito_fiscal, ba.estado_fiscal_compra,
                   ba.cobertura_fiscal_informal_activa, ba.cobertura_fiscal_informal_modo, ba.cobertura_fiscal_informal_pct,
                   COALESCE(bf.nombre, '') AS familia_nombre
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        `),
        runner.query(`
            SELECT id, sku_nodo, nombre_publico, iva_pct, precio_base_nodo_neto, precio_base_nodo_final, activo
            FROM public.nodos_articulos_catalogo
        `),
        runner.query(`
            SELECT nog.id, nog.nodo_id, nog.articulo_catalogo_id, nog.margen_gestor_pct,
                   nog.precio_base_nodo_snapshot, nog.precio_venta_vecino, nog.ganancia_unitaria_gestor,
                   COALESCE(nog.publicado_tienda, false) AS publicado_tienda,
                   COALESCE(nog.modo_fijacion_precio, 'PORCENTAJE') AS modo_fijacion_precio,
                   nm.nombre_marca, COALESCE(nm.modo_prueba, false) AS modo_prueba,
                   COALESCE(nm.alicuota_iva_margen_pct, 21) AS alicuota_iva_margen_pct,
                   COALESCE(nm.alicuota_iibb_margen_pct, 4) AS alicuota_iibb_margen_pct
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
        `),
        runner.query(`SELECT id, nombre_marca, COALESCE(modo_prueba, false) AS modo_prueba, activo FROM public.nodos_maestro ORDER BY id`),
        runner.query(`
            SELECT id, lote_id_supabase, lote_codigo_corto, proveedor_nombre, articulo_descripcion,
                   impuesto_iva, costo_kilo_calculado
            FROM public.bunker_lotes_vinculos
        `),
        runner.query(`SELECT articulo, iva FROM public.precios_articulos`)
    ]);

    const baByUp = new Map();
    for (const a of baRes.rows) baByUp.set(String(a.articulo_id || '').trim().toUpperCase(), a);

    // 1. Descalces internos ba.porcentaje_iva != bla.iva OR modo_iva != 'COMPLETO'
    const internos = [];
    for (const row of blaRes.rows) {
        const baIva = row.ba_iva !== null && row.ba_iva !== undefined ? Number(row.ba_iva) : 21;
        const laIva = row.iva !== null && row.iva !== undefined ? Number(row.iva) : 21;
        const modo = String(row.modo_iva || 'COMPLETO').toUpperCase();
        if (Math.abs(baIva - laIva) >= 0.05 || modo !== 'COMPLETO') {
            internos.push({
                id: row.id,
                lista_id: Number(row.lista_id),
                lista_nombre: row.lista_nombre,
                canal_comercial: row.canal_comercial,
                lista_activa: Boolean(row.lista_activa),
                articulo_numero: row.articulo_numero,
                descripcion: row.descripcion,
                disponible: Boolean(row.disponible),
                en_suspenso: Boolean(row.en_suspenso),
                ba_iva: baIva,
                la_iva: laIva,
                modo_iva: modo,
                precio_final_actual: Number(row.precio_final || 0),
                margen_ganancia: Number(row.margen_ganancia || 0),
                costo_tiempo: Number(row.costo_tiempo || 0),
                mano_obra_activa: Boolean(row.mano_obra_activa),
                costo_base_sobrescrito: row.costo_base_sobrescrito !== null ? Number(row.costo_base_sobrescrito) : null
            });
        }
    }

    // 2. Hermanos / packs en conflicto interno dentro de bunker_articulos
    const hermanosConflicto = [];
    for (const [iid, skuSet] of mapa.skusByIngId.entries()) {
        const famSkus = [];
        for (const sUp of skuSet) {
            const art = baByUp.get(sUp);
            if (!art) continue;
            const famNom = String(art.familia_nombre || '').toLowerCase().trim();
            if (famNom === 'produccion' || sUp.startsWith('PROD')) continue;
            famSkus.push({
                sku: art.articulo_id,
                descripcion: art.descripcion,
                iva: art.porcentaje_iva !== null && art.porcentaje_iva !== undefined ? Number(art.porcentaje_iva) : 21,
                pack: Boolean(art.pack_hijo_codigo)
            });
        }
        const ivasUnicos = [...new Set(famSkus.map(x => x.iva))];
        if (ivasUnicos.length > 1) {
            hermanosConflicto.push({
                ingrediente_id: iid,
                ingrediente_nombre: mapa.ingInfoById.get(iid)?.nombre || `Ing #${iid}`,
                ivas: ivasUnicos,
                skus: famSkus
            });
        }
    }

    // 3. Nodos catálogo vs ba.porcentaje_iva / Lista 8
    const l8ByUp = new Map();
    for (const row of blaRes.rows) {
        if (String(row.canal_comercial || '').toUpperCase() === 'NODOS') {
            l8ByUp.set(String(row.articulo_numero || '').trim().toUpperCase(), row);
        }
    }
    const nodosDescalce = [];
    for (const nc of nodosCatRes.rows) {
        if (!nc.activo) continue;
        const up = String(nc.sku_nodo || '').trim().toUpperCase();
        const ba = baByUp.get(up);
        const l8 = l8ByUp.get(up);
        const ncIva = Number(nc.iva_pct ?? 21);
        const baIva = ba ? Number(ba.porcentaje_iva ?? 21) : null;
        const l8Iva = l8 ? Number(l8.iva ?? 21) : null;
        if ((baIva !== null && Math.abs(baIva - ncIva) >= 0.05) || (l8Iva !== null && Math.abs(l8Iva - ncIva) >= 0.05)) {
            nodosDescalce.push({ sku: nc.sku_nodo, nombre: nc.nombre_publico, nc_iva: ncIva, ba_iva: baIva, l8_iva: l8Iva });
        }
    }

    // 3b. Legacy precios_articulos.iva vs ba.porcentaje_iva
    const legacyDescalce = [];
    for (const p of paRes.rows) {
        const up = String(p.articulo || '').trim().toUpperCase();
        const ba = baByUp.get(up);
        if (!ba || p.iva === null || p.iva === undefined) continue;
        const baIva = Number(ba.porcentaje_iva ?? 21);
        const paIva = Number(p.iva);
        if (Math.abs(baIva - paIva) >= 0.05) {
            legacyDescalce.push({ sku: ba.articulo_id, pa_iva: paIva, ba_iva: baIva });
        }
    }

    // 3c. Lotes vinculados vs Motorhome
    const lotesDescalce = [];
    if (dataset?.ok && dataset?.byRecepcionItemId instanceof Map) {
        for (const lv of lotesRes.rows) {
            const uuid = String(lv.lote_id_supabase || '').trim();
            if (!uuid) continue;
            const f = dataset.byRecepcionItemId.get(uuid);
            if (!f || f.iva_real === null || f.iva_real === undefined) continue;
            const lvIva = Number(lv.impuesto_iva ?? 21);
            if (Math.abs(lvIva - Number(f.iva_real)) >= 0.1) {
                lotesDescalce.push({
                    id: lv.id,
                    lote_codigo_corto: lv.lote_codigo_corto,
                    proveedor_nombre: lv.proveedor_nombre,
                    articulo_descripcion: lv.articulo_descripcion,
                    lote_iva: lvIva,
                    factura_iva: Number(f.iva_real),
                    origen_iva: f.origen_iva,
                    tiene_credito_fiscal: Boolean(f.tiene_credito_fiscal)
                });
            }
        }
    }

    // 4. Descalces formales y compras informales en Motorhome (incluyendo packs!)
    const descalcesMotorhome = [];
    const comprasInformales = [];
    const metadataCompraUpdates = [];
    if (dataset?.ok) {
        for (const [up, art] of baByUp.entries()) {
            const famNom = String(art.familia_nombre || '').toLowerCase().trim();
            if (famNom === 'produccion' || up.startsWith('PROD')) continue;

            const { ingIds, vinculados } = facturasSvc.resolverLineasParaSku(mapa, dataset, {
                articuloId: art.articulo_id,
                artLamda: art,
                incluirNivel3: false
            });
            const ult = vinculados.find(v => !v.es_nota_credito) || null;
            if (!ult) continue;

            const ivaBa = art.porcentaje_iva !== null && art.porcentaje_iva !== undefined ? Number(art.porcentaje_iva) : 21;
            const tieneCf = Boolean(ult.tiene_credito_fiscal);
            const ivaFact = ult.iva_real;

            if (ivaFact !== null && ivaFact !== undefined) {
                metadataCompraUpdates.push({
                    articulo_id: art.articulo_id,
                    ingrediente_ids: ingIds,
                    alicuota_iva_compra_real: Number(ivaFact),
                    compra_tiene_credito_fiscal: tieneCf,
                    estado_fiscal_compra: 'VALIDADO_FACTURA'
                });
            }

            if (tieneCf && ivaFact !== null && Math.abs(Number(ivaFact) - ivaBa) >= 0.1) {
                descalcesMotorhome.push({
                    articulo_id: art.articulo_id,
                    descripcion: art.descripcion,
                    familia: art.familia_nombre,
                    pack: Boolean(art.pack_hijo_codigo),
                    ingrediente_ids: ingIds,
                    iva_bunker: ivaBa,
                    iva_factura: Number(ivaFact),
                    proveedor: ult.proveedor_nombre,
                    fecha_emision: ult.fecha_emision,
                    tipo_comprobante: ult.tipo_comprobante,
                    numero_comprobante_fmt: ult.numero_comprobante_fmt,
                    nivel_match: ult.nivel_match,
                    propagado_desde_sku: ult.propagado_desde_sku || null
                });
            } else if (!tieneCf && Number(ivaFact) === 0) {
                comprasInformales.push({
                    articulo_id: art.articulo_id,
                    descripcion: art.descripcion,
                    familia: art.familia_nombre,
                    iva_venta_actual: ivaBa,
                    proveedor: ult.proveedor_nombre,
                    fecha_emision: ult.fecha_emision,
                    tipo_comprobante: ult.tipo_comprobante,
                    numero_comprobante_fmt: ult.numero_comprobante_fmt,
                    cobertura_activa: Boolean(art.cobertura_fiscal_informal_activa)
                });
            }
        }
    }

    return {
        dataset,
        mapa,
        listas: listasRes.rows,
        blaRows: blaRes.rows,
        baByUp,
        nodosCatRows: nodosCatRes.rows,
        nodosOfertasRows: nodosOfertasRes.rows,
        nodosMaestroRows: nodosMaestroRes.rows,
        internos,
        hermanosConflicto,
        nodosDescalce,
        legacyDescalce,
        lotesDescalce,
        descalcesMotorhome,
        comprasInformales,
        metadataCompraUpdates
    };
}

/**
 * Monitor de Salud Fiscal (4 contadores auditables, 100% solo lectura).
 */
async function obtenerMonitorSaludFiscal(runner, { forzarRefresco = false } = {}) {
    const diag = await recolectarDiagnosticoFiscalCompleto(runner, { forzarRefresco });
    const internosActivos = diag.internos.filter(x => x.disponible && !x.en_suspenso);
    const internosSuspenso = diag.internos.filter(x => x.disponible && x.en_suspenso);
    const internosInactivos = diag.internos.filter(x => !x.disponible);

    const totalSatelites = diag.nodosDescalce.length + diag.legacyDescalce.length + diag.lotesDescalce.length;

    return {
        ok: true,
        motorhome_ok: Boolean(diag.dataset?.ok),
        motorhome_mensaje: diag.dataset?.mensaje || null,
        entorno: esModoLaboratorioEnv() ? 'LABORATORIO' : 'PRODUCCION',
        fetched_at: new Date().toISOString(),
        contadores: {
            descalces_internos_ba_vs_bla: diag.internos.length,
            descalces_internos_activos: internosActivos.length,
            descalces_internos_suspenso: internosSuspenso.length,
            descalces_internos_inactivos: internosInactivos.length,
            hermanos_en_conflicto: diag.hermanosConflicto.length,
            descalces_nodos_y_satelites: totalSatelites,
            descalces_nodos: diag.nodosDescalce.length,
            descalces_legacy_precios: diag.legacyDescalce.length,
            descalces_lotes: diag.lotesDescalce.length,
            descalces_motorhome: diag.descalcesMotorhome.length,
            compras_informales_sin_cf: diag.comprasInformales.length
        },
        saludable: diag.internos.length === 0
            && diag.hermanosConflicto.length === 0
            && totalSatelites === 0
            && diag.descalcesMotorhome.length === 0,
        detalle: {
            internos: diag.internos,
            hermanos_en_conflicto: diag.hermanosConflicto,
            nodos_descalce: diag.nodosDescalce,
            legacy_descalce: diag.legacyDescalce,
            lotes_descalce: diag.lotesDescalce,
            descalces_motorhome: diag.descalcesMotorhome,
            compras_informales: diag.comprasInformales
        }
    };
}

/**
 * Simulacro (`dry-run`) 100% SOLO LECTURA de la Ola A determinista.
 * No modifica ninguna tabla ni dato.
 */
async function simularSaneamientoOlaA(runner, { forzarRefresco = false } = {}) {
    const diag = await recolectarDiagnosticoFiscalCompleto(runner, { forzarRefresco });
    const monitorActual = await obtenerMonitorSaludFiscal(runner, { forzarRefresco: false });

    // Mapa objetivo SKU -> nuevo IVA maestro (solo Bloque 1 internos y Bloque 2 Factura A formal)
    const targetIvaPorSkuUp = new Map();
    const skusBloque1Internos = new Set();
    const skusBloque2Motorhome = new Set();

    for (const d of diag.descalcesMotorhome) {
        const up = String(d.articulo_id || '').trim().toUpperCase();
        targetIvaPorSkuUp.set(up, Number(d.iva_factura));
        skusBloque2Motorhome.add(up);
    }
    for (const i of diag.internos) {
        const up = String(i.articulo_numero || '').trim().toUpperCase();
        skusBloque1Internos.add(up);
        if (!targetIvaPorSkuUp.has(up)) {
            targetIvaPorSkuUp.set(up, Number(i.ba_iva));
        }
    }

    // Impacto por lista
    const impactoPorLista = {};
    for (const l of diag.listas) {
        impactoPorLista[Number(l.id)] = {
            lista_id: Number(l.id),
            nombre: l.nombre,
            canal: l.canal_comercial,
            filas_afectadas_activas: 0,
            filas_afectadas_suspenso: 0,
            filas_afectadas_inactivas: 0,
            suma_final_antes: 0,
            suma_final_despues: 0,
            variacion_pct_promedio: 0,
            ejemplos: []
        };
    }

    const portalB2bProyectado = [];
    const skusNodosAfectados = new Map();

    for (const row of diag.blaRows) {
        const up = String(row.articulo_numero || '').trim().toUpperCase();
        if (!targetIvaPorSkuUp.has(up)) continue;

        const nuevoIva = targetIvaPorSkuUp.get(up);
        const laIva = row.iva !== null && row.iva !== undefined ? Number(row.iva) : 21;
        const modo = String(row.modo_iva || 'COMPLETO').toUpperCase();
        if (Math.abs(laIva - nuevoIva) < 0.05 && modo === 'COMPLETO') continue;

        const pfAntes = Number(row.precio_final || 0);
        const esCanalNodos = String(row.canal_comercial || '').toUpperCase() === 'NODOS';
        const netoAntes = pfAntes > 0 ? (pfAntes / (1 + (laIva / 100))) : 0;
        const pfDespuesRaw = pfAntes > 0 ? (netoAntes * (1 + (nuevoIva / 100))) : 0;
        const pfDespues = esCanalNodos ? Math.round(pfDespuesRaw) : round2(pfDespuesRaw);
        const varPct = pfAntes > 0 ? round2(((pfDespues - pfAntes) / pfAntes) * 100) : 0;

        const bucket = impactoPorLista[Number(row.lista_id)];
        if (bucket) {
            if (row.disponible && !row.en_suspenso) {
                bucket.filas_afectadas_activas++;
                bucket.suma_final_antes = round2(bucket.suma_final_antes + pfAntes);
                bucket.suma_final_despues = round2(bucket.suma_final_despues + pfDespues);
                if (bucket.ejemplos.length < 15) {
                    bucket.ejemplos.push({
                        sku: row.articulo_numero,
                        descripcion: row.descripcion,
                        bloque: skusBloque2Motorhome.has(up) ? 'MOTORHOME_105' : 'INTERNO_BA_VS_BLA',
                        iva_antes: laIva,
                        iva_despues: nuevoIva,
                        precio_antes: round2(pfAntes),
                        precio_despues: pfDespues,
                        var_pct: varPct
                    });
                }
            } else if (row.disponible && row.en_suspenso) {
                bucket.filas_afectadas_suspenso++;
            } else {
                bucket.filas_afectadas_inactivas++;
            }
        }

        if (row.disponible && !row.en_suspenso) {
            const baIva = Number(row.ba_iva ?? 21);
            if (Math.abs(baIva - nuevoIva) >= 0.05) {
                portalB2bProyectado.push({
                    lista_id: Number(row.lista_id),
                    sku: row.articulo_numero,
                    iva_b2b_antes: baIva,
                    iva_b2b_despues: nuevoIva,
                    precio_antes: round2(pfAntes),
                    precio_despues: pfDespues
                });
            }
        }

        if (esCanalNodos && row.disponible) {
            skusNodosAfectados.set(up, { nuevoIva, laIva, pfAntes, pfDespues });
        }
    }

    for (const b of Object.values(impactoPorLista)) {
        if (b.suma_final_antes > 0) {
            b.variacion_pct_promedio = round2(((b.suma_final_despues - b.suma_final_antes) / b.suma_final_antes) * 100);
        }
    }

    // Impacto exacto en Canal Nodos (catálogo + ofertas de Paraíso/Ágape/prueba con retención ítem por ítem 1:1 ARCA)
    const nodosImpacto = [];
    for (const nc of diag.nodosCatRows) {
        if (!nc.activo) continue;
        const up = String(nc.sku_nodo || '').trim().toUpperCase();
        if (!targetIvaPorSkuUp.has(up)) continue;
        const nuevoIva = targetIvaPorSkuUp.get(up);
        const ivaAntes = Number(nc.iva_pct ?? 21);
        if (Math.abs(ivaAntes - nuevoIva) < 0.05) continue;

        const baseNeto = Number(nc.precio_base_nodo_neto || 0);
        const baseFinalAntes = Math.round(Number(nc.precio_base_nodo_final || 0));
        const baseFinalDespues = Math.round(baseNeto * (1 + (nuevoIva / 100)));
        const ofertas = diag.nodosOfertasRows.filter(o => Number(o.articulo_catalogo_id) === Number(nc.id) && o.publicado_tienda);

        const ofertasSim = ofertas.map(of => {
            const modoFij = String(of.modo_fijacion_precio || 'PORCENTAJE').toUpperCase();
            const iibb = normalizarAlicuotaFiscal(of.alicuota_iibb_margen_pct, 4);
            const ivaMargenAntes = normalizarAlicuotaFiscal(of.alicuota_iva_margen_pct, 21);
            const pvvAntes = Math.round(Number(of.precio_venta_vecino || 0));
            const excAntes = Math.max(0, pvvAntes - baseFinalAntes);
            const retAntes = desglosarRetencionFiscalExcedente(excAntes, ivaMargenAntes, iibb);

            let pvvDespues = pvvAntes;
            if (modoFij === 'PORCENTAJE') {
                pvvDespues = Math.max(baseFinalDespues, Math.round(baseFinalDespues * (1 + Number(of.margen_gestor_pct || 0) / 100)));
            } else if (modoFij === 'GANANCIA_FIJA') {
                const factorNuevo = obtenerFactorNetoMargen(nuevoIva, iibb);
                pvvDespues = Math.max(baseFinalDespues, Math.round(baseFinalDespues + (Number(of.ganancia_unitaria_gestor || 0) / factorNuevo)));
            } else {
                pvvDespues = Math.max(baseFinalDespues, pvvAntes);
            }
            const excDespues = Math.max(0, pvvDespues - baseFinalDespues);
            const retDespues = desglosarRetencionFiscalExcedente(excDespues, nuevoIva, iibb);

            return {
                oferta_id: of.id,
                nodo: of.nombre_marca,
                modo_prueba: Boolean(of.modo_prueba),
                modo_fijacion_precio: modoFij,
                margen_gestor_pct: Number(of.margen_gestor_pct || 0),
                precio_vecino_antes: pvvAntes,
                precio_vecino_despues: pvvDespues,
                ganancia_neta_antes: retAntes.ganancia_neta,
                ganancia_neta_despues: retDespues.ganancia_neta,
                retencion_iva_antes: retAntes.iva_excedente,
                retencion_iva_despues: retDespues.iva_excedente
            };
        });

        nodosImpacto.push({
            sku: nc.sku_nodo,
            nombre: nc.nombre_publico,
            iva_antes: ivaAntes,
            iva_despues: nuevoIva,
            base_neto: round2(baseNeto),
            base_final_antes: baseFinalAntes,
            base_final_despues: baseFinalDespues,
            var_pct: baseFinalAntes > 0 ? round2(((baseFinalDespues - baseFinalAntes) / baseFinalAntes) * 100) : 0,
            ofertas_publicadas: ofertasSim
        });
    }

    // Proyección del Monitor de Salud Fiscal post-Ola A
    const skusResueltosUp = new Set([...targetIvaPorSkuUp.keys()]);
    const hermanosRestantes = diag.hermanosConflicto.filter(h => {
        const ivasPost = new Set(h.skus.map(s => {
            const up = s.sku.toUpperCase();
            return skusResueltosUp.has(up) ? targetIvaPorSkuUp.get(up) : s.iva;
        }));
        return ivasPost.size > 1;
    }).length;

    const proyeccionMonitor = {
        descalces_internos_ba_vs_bla: 0,
        hermanos_en_conflicto: hermanosRestantes,
        descalces_nodos: 0,
        descalces_legacy_precios: 0,
        descalces_lotes: 0,
        descalces_motorhome: 0,
        compras_informales_sin_cf_identificadas: diag.comprasInformales.length,
        cobertura_informal_activada: 0
    };

    return {
        ok: true,
        modo: 'DRY_RUN_SOLO_LECTURA',
        generated_at: new Date().toISOString(),
        entorno: esModoLaboratorioEnv() ? 'LABORATORIO' : 'PRODUCCION',
        resumen_bloques: {
            bloque_1_internos_skus: [...skusBloque1Internos],
            bloque_1_internos_filas: diag.internos.length,
            bloque_2_motorhome_skus: diag.descalcesMotorhome.map(d => d.articulo_id),
            bloque_2_motorhome_count: diag.descalcesMotorhome.length,
            bloque_3_lotes_count: diag.lotesDescalce.length,
            bloque_3_legacy_precios_count: diag.legacyDescalce.length,
            bloque_4_metadata_compra_skus: diag.metadataCompraUpdates.length,
            bloque_4_informales_marcados_sin_cf: diag.comprasInformales.length
        },
        por_lista: Object.values(impactoPorLista),
        portal_b2b_proyectado: {
            filas_con_cambio_iva: portalB2bProyectado.length,
            filas_doble_lista_cerradas: diag.internos.filter(x => x.disponible && !x.en_suspenso).length,
            muestra: portalB2bProyectado.slice(0, 20)
        },
        canal_nodos: {
            skus_afectados: nodosImpacto.length,
            ofertas_publicadas_reales: nodosImpacto.reduce((s, n) => s + n.ofertas_publicadas.filter(o => !o.modo_prueba).length, 0),
            ofertas_publicadas_prueba: nodosImpacto.reduce((s, n) => s + n.ofertas_publicadas.filter(o => o.modo_prueba).length, 0),
            detalle: nodosImpacto
        },
        lotes_a_alinear: diag.lotesDescalce,
        monitor_antes: monitorActual.contadores,
        monitor_proyectado_despues: proyeccionMonitor,
        fuera_de_ola_a: {
            compras_informales_sin_cambio_precio: diag.comprasInformales,
            nota: 'Los artículos informales 0% solo reciben metadata fiscal (compra_tiene_credito_fiscal = false) con cobertura_fiscal_informal_activa = false hasta decisión en Ola B.'
        }
    };
}

/**
 * Ejecuta el saneamiento determinista de la Ola A.
 * Soporta `clientExterno` para pruebas transaccionales `BEGIN ... ROLLBACK`.
 */
async function ejecutarSaneamientoOlaA(pool, {
    confirmacionExplicita = false,
    usuario = 'OPERADOR',
    clientExterno = null
} = {}) {
    if (confirmacionExplicita !== true) {
        const err = new Error('La ejecución del Saneamiento Ola A requiere confirmación explícita del operador.');
        err.statusCode = 400;
        throw err;
    }

    const ownClient = !clientExterno;
    const client = clientExterno || await pool.connect();

    try {
        if (ownClient) await client.query('BEGIN');
        await asegurarEsquemaGobernanzaIva(client);

        const diag = await recolectarDiagnosticoFiscalCompleto(client, { forzarRefresco: false });
        const articulosNodosActualizados = new Set();
        const cambiosHistorial = [];
        const skusModificadosSet = new Set();

        // Bloque 1: Descalces internos ba.porcentaje_iva != bla.iva (sin cambiar ba.porcentaje_iva)
        let filasInternasAlineadas = 0;
        const skusInternos = [...new Set(diag.internos.map(x => x.articulo_numero))];
        for (const sku of skusInternos) {
            const ba = diag.baByUp.get(sku.toUpperCase());
            if (!ba) continue;
            const ivaMaestro = Number(ba.porcentaje_iva ?? 21);
            const rec = await recalcularListasDeSkuConIvaMaestro(client, {
                skuOficial: ba.articulo_id,
                nuevoIva: ivaMaestro,
                usuario,
                origenCambio: 'OLA_A_SANEAMIENTO_INTERNO',
                articulosNodosActualizados,
                cambiosHistorial,
                soloSiDifiere: true
            });
            filasInternasAlineadas += rec.listas_recalculadas;
            if (rec.listas_recalculadas > 0) skusModificadosSet.add(ba.articulo_id);
        }

        // Bloque 2: SKUs con Factura A ARCA formal en Motorhome (propaga familia/packs)
        const skusMotorhomeRes = [];
        const yaProcesados = new Set();
        for (const d of diag.descalcesMotorhome) {
            const up = String(d.articulo_id || '').trim().toUpperCase();
            if (yaProcesados.has(up)) continue;
            const rTrans = await sincronizarIvaMaestroTransversal(client, {
                articuloId: d.articulo_id,
                nuevoIva: Number(d.iva_factura),
                propagarFamilia: true,
                usuario,
                origenCambio: 'OLA_A_ALINEACION_FACTURA_A',
                registrarHistorial: false,
                articulosNodosActualizados,
                cambiosHistorial
            });
            for (const s of rTrans.skus_modificados || []) {
                yaProcesados.add(s.toUpperCase());
                skusModificadosSet.add(s);
            }
            skusMotorhomeRes.push(...(rTrans.actualizados || []));
        }

        // Bloque 3a: Lotes vinculados descalzados vs Motorhome
        let lotesActualizados = 0;
        for (const ld of diag.lotesDescalce) {
            await client.query(
                `UPDATE public.bunker_lotes_vinculos SET impuesto_iva = $1 WHERE id = $2`,
                [ld.factura_iva, ld.id]
            );
            lotesActualizados++;
        }

        // Bloque 3b: Tabla legacy precios_articulos.iva
        const legacyRes = await client.query(`
            UPDATE public.precios_articulos pa
            SET iva = ba.porcentaje_iva
            FROM public.bunker_articulos ba
            WHERE UPPER(BTRIM(pa.articulo)) = UPPER(BTRIM(ba.articulo_id))
              AND ABS(COALESCE(pa.iva, -1) - COALESCE(ba.porcentaje_iva, 21)) >= 0.05
        `);
        const legacyActualizados = legacyRes.rowCount || 0;

        // Bloque 4: Metadata de compra real (CERO cambio de precios, cobertura_activa sigue en false)
        let metadataArticulosActualizados = 0;
        const ingMetaDone = new Set();
        for (const m of diag.metadataCompraUpdates) {
            await client.query(
                `UPDATE public.bunker_articulos
                 SET alicuota_iva_compra_real = $1,
                     compra_tiene_credito_fiscal = $2,
                     estado_fiscal_compra = $3
                 WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($4))`,
                [m.alicuota_iva_compra_real, m.compra_tiene_credito_fiscal, m.estado_fiscal_compra, m.articulo_id]
            );
            metadataArticulosActualizados++;

            for (const iid of (m.ingrediente_ids || [])) {
                if (ingMetaDone.has(iid)) continue;
                ingMetaDone.add(iid);
                await client.query(
                    `UPDATE public.ingredientes
                     SET alicuota_iva_compra_real = $1,
                         compra_tiene_credito_fiscal = $2,
                         estado_fiscal_compra = $3
                     WHERE id = $4`,
                    [m.alicuota_iva_compra_real, m.compra_tiene_credito_fiscal, m.estado_fiscal_compra, iid]
                );
            }
        }

        // Sincronizar nodos_articulos_catalogo y nodos_ofertas_gestor dentro de la misma tx con paridad exacta vs dry-run
        for (const nd of diag.nodosDescalce) {
            if (nd.sku) skusModificadosSet.add(nd.sku);
        }
        let nodosCatAlineados = 0;
        const skusUpList = [...new Set([...skusModificadosSet].map(s => String(s || '').trim().toUpperCase()).filter(Boolean))];
        if (skusUpList.length > 0) {
            const catRes = await client.query(
                `SELECT nac.id, nac.sku_nodo, nac.iva_pct,
                        COALESCE(nac.precio_base_nodo_neto, 0) AS precio_base_nodo_neto,
                        COALESCE(ba.porcentaje_iva, 21) AS ba_iva
                 FROM public.nodos_articulos_catalogo nac
                 JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(nac.sku_nodo))
                 WHERE UPPER(BTRIM(nac.sku_nodo)) = ANY($1::text[])
                   AND nac.activo = true
                   AND ABS(COALESCE(nac.iva_pct, 21) - COALESCE(ba.porcentaje_iva, 21)) >= 0.05`,
                [skusUpList]
            );
            for (const nc of catRes.rows) {
                const ivaN = Number(nc.ba_iva ?? 21);
                const pbnN = Number(nc.precio_base_nodo_neto || 0);
                const pbfN = Math.round(pbnN * (1 + (ivaN / 100)));

                await client.query(
                    `UPDATE public.nodos_articulos_catalogo
                     SET iva_pct = $1,
                         precio_base_nodo_final = $2,
                         updated_at = NOW()
                     WHERE id = $3`,
                    [ivaN, pbfN, nc.id]
                );
                nodosCatAlineados++;

                const ofs = await client.query(
                    `SELECT nog.id, nog.margen_gestor_pct, nog.precio_venta_vecino, nog.ganancia_unitaria_gestor,
                            COALESCE(nog.modo_fijacion_precio, 'PORCENTAJE') AS modo_fijacion_precio,
                            COALESCE(nm.alicuota_iibb_margen_pct, 4) AS iibb_pct
                     FROM public.nodos_ofertas_gestor nog
                     JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
                     WHERE nog.articulo_catalogo_id = $1`,
                    [nc.id]
                );
                for (const ofRow of ofs.rows) {
                    const modoFij = String(ofRow.modo_fijacion_precio || 'PORCENTAJE').toUpperCase();
                    const iibb = normalizarAlicuotaFiscal(ofRow.iibb_pct, 4);
                    const factorNuevo = obtenerFactorNetoMargen(ivaN, iibb);
                    let pvv = Math.round(Number(ofRow.precio_venta_vecino || 0));
                    let margen = Number(ofRow.margen_gestor_pct || 0);
                    if (modoFij === 'PRECIO_FIJO') {
                        pvv = Math.max(pbfN, pvv);
                        margen = pbfN > 0 ? round2(((pvv - pbfN) / pbfN) * 100) : 0;
                    } else if (modoFij === 'GANANCIA_FIJA') {
                        pvv = Math.max(pbfN, Math.round(pbfN + (Number(ofRow.ganancia_unitaria_gestor || 0) / factorNuevo)));
                        margen = pbfN > 0 ? round2(((pvv - pbfN) / pbfN) * 100) : 0;
                    } else {
                        pvv = Math.max(pbfN, Math.round(pbfN * (1 + (margen / 100))));
                    }
                    const ret = desglosarRetencionFiscalExcedente(Math.max(0, pvv - pbfN), ivaN, iibb);
                    await client.query(
                        `UPDATE public.nodos_ofertas_gestor
                         SET precio_base_nodo_snapshot = $2,
                             precio_venta_vecino = $3,
                             margen_gestor_pct = $4,
                             ganancia_unitaria_gestor = $5,
                             alerta_cambio_costo = true,
                             updated_at = NOW()
                         WHERE id = $1`,
                        [ofRow.id, pbfN, pvv, margen, ret.ganancia_neta]
                    );
                }
            }
        }

        if (cambiosHistorial.length > 0) {
            await historialPreciosService.registrarCambiosLote({
                client,
                cambios: cambiosHistorial,
                origen_cambio: 'OLA_A_SANEAMIENTO_DETERMINISTA',
                usuario
            });
        }

        const monitorPostTx = ownClient ? null : await obtenerMonitorSaludFiscal(client, { forzarRefresco: false });

        if (ownClient) {
            await client.query('COMMIT');
            const hooks = await ejecutarHooksPostCommitIva(pool, {
                articulosNodosActualizados: [],
                skusModificados: [...skusModificadosSet]
            });
            const monitorPost = await obtenerMonitorSaludFiscal(pool, { forzarRefresco: false });
            return {
                ok: true,
                filas_internas_alineadas: filasInternasAlineadas,
                skus_motorhome_alineados: skusMotorhomeRes.length,
                lotes_actualizados: lotesActualizados,
                legacy_actualizados: legacyActualizados,
                nodos_catalogo_alineados: nodosCatAlineados,
                metadata_compra_actualizados: metadataArticulosActualizados,
                hooks,
                monitor_despues: monitorPost.contadores,
                saludable_despues: monitorPost.saludable
            };
        }

        return {
            ok: true,
            transaccion_externa: true,
            filas_internas_alineadas: filasInternasAlineadas,
            skus_motorhome_alineados: skusMotorhomeRes.length,
            lotes_actualizados: lotesActualizados,
            legacy_actualizados: legacyActualizados,
            nodos_catalogo_alineados: nodosCatAlineados,
            metadata_compra_actualizados: metadataArticulosActualizados,
            monitor_despues: monitorPostTx.contadores,
            saludable_despues: monitorPostTx.saludable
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

/**
 * ============================================================================
 * DEFINICIÓN CERRADA Y AUDITABLE — SANEAMIENTO FISCAL OLA B
 * ============================================================================
 * Bloque A: 7 legumbres secas crudas (21% -> 10.5%, CF = true, sin cobertura).
 * Bloque B: 6 informales ya validados (CF = false, cobertura Mod. A activa).
 * Bloque C: 3 harinas de trigo integral (10.5%, CF = false, Mod. A) +
 *           3 mieles puras (21% defensivo, CF = false, Mod. A, escalera física
 *           +$500/envase sobre $6.000/kg balde) + sinceramiento Ing #187 y #136.
 * Control:  EMB-67EZ0G y EMB-DB8K8E (aceite de coco) NO se tocan (inactivos).
 */
const DEFINICION_OLA_B = Object.freeze({
    bloque_a_legumbres: Object.freeze([
        { sku: 'LNCNLx5', ingrediente_id: 96, nuevo_iva: 10.5 },
        { sku: 'PCDx5', ingrediente_id: 192, nuevo_iva: 10.5, costo_base_normalizado: 9322.38 },
        { sku: 'PCx5', ingrediente_id: 105, nuevo_iva: 10.5 },
        { sku: 'PCx25', ingrediente_id: 105, nuevo_iva: 10.5, asegurar_vinculo_ingrediente: true },
        { sku: 'PCBX30', ingrediente_id: 105, nuevo_iva: 10.5 },
        { sku: 'PoMx5', ingrediente_id: 103, nuevo_iva: 10.5 },
        { sku: 'EMB-IZUKM2', ingrediente_id: 100, nuevo_iva: 10.5, costo_base_normalizado: 2310.76 }
    ]),
    ingredientes_bloque_a: Object.freeze([96, 100, 103, 105, 192]),
    bloque_b_informales: Object.freeze([
        { sku: 'PALUx5', iva: 10.5 },
        { sku: 'PALUX1', iva: 10.5 },
        { sku: 'PALUX500G', iva: 10.5 },
        { sku: 'HDMCX5', iva: 21 },
        { sku: 'HMAX5', iva: 21 },
        {
            sku: 'FGNTx2K',
            iva: 21,
            costo_base_normalizado: 33000.00,
            margenes_por_lista: Object.freeze({ 1: 12, 5: 20, 2: 22, 7: 25 })
        }
    ]),
    bloque_c_harinas_integrales: Object.freeze([
        { sku: 'HIOX5', ingrediente_id: 187, nuevo_iva: 10.5 },
        { sku: 'HIOX1', ingrediente_id: 187, nuevo_iva: 10.5 },
        { sku: 'HIOX500G', ingrediente_id: 187, nuevo_iva: 10.5 }
    ]),
    bloque_c_mieles: Object.freeze([
        {
            sku: 'EMB-P2VF21',
            iva: 21,
            costo_base_normalizado: 30000.00,
            preservar_estado_validado: true,
            fix_costo_sob_lista5: 6000
        },
        {
            sku: 'M6x1',
            ingrediente_id: 136,
            iva: 21,
            costo_base_normalizado: 39000.00, // 6kg * $6.000 + 6 envases * $500 = $6.500/kg
            limpiar_costo_sob_listas: true
        },
        {
            sku: 'M12x500',
            iva: 21,
            costo_base_normalizado: 42000.00, // 6kg * $6.000 + 12 envases * $500 = $7.000/kg
            limpiar_costo_sob_listas: true
        }
    ]),
    ingredientes_bloque_c: Object.freeze([
        { id: 187, alicuota_iva_venta: 10.50, alicuota_iva_compra_real: 0.00, compra_tiene_credito_fiscal: false, estado_fiscal_compra: 'DEFINIDO_OPERADOR' },
        { id: 136, alicuota_iva_venta: 21.00, alicuota_iva_compra_real: 0.00, compra_tiene_credito_fiscal: false, estado_fiscal_compra: 'DEFINIDO_OPERADOR' }
    ]),
    control_no_modificar: Object.freeze(['EMB-67EZ0G', 'EMB-DB8K8E'])
});

function construirPlanSkusOlaB() {
    const items = [];
    for (const leg of DEFINICION_OLA_B.bloque_a_legumbres) {
        items.push({
            bloque: 'A_LEGUMBRES',
            sku: leg.sku,
            ingrediente_id: leg.ingrediente_id,
            nuevo_iva: leg.nuevo_iva,
            costo_base_normalizado: leg.costo_base_normalizado ?? null,
            asegurar_vinculo_ingrediente: Boolean(leg.asegurar_vinculo_ingrediente),
            compra_tiene_credito_fiscal: true,
            alicuota_iva_compra_real: 10.5,
            preservar_estado_validado: true,
            cobertura_activa: false,
            cobertura_modo: 'PARIDAD_GANANCIA',
            cobertura_pct: null,
            margenes_por_lista: null,
            fix_costo_sob_lista5: null,
            limpiar_costo_sob_listas: false
        });
    }
    for (const inf of DEFINICION_OLA_B.bloque_b_informales) {
        items.push({
            bloque: 'B_INFORMALES',
            sku: inf.sku,
            ingrediente_id: null,
            nuevo_iva: inf.iva,
            costo_base_normalizado: inf.costo_base_normalizado ?? null,
            asegurar_vinculo_ingrediente: false,
            compra_tiene_credito_fiscal: false,
            alicuota_iva_compra_real: 0,
            preservar_estado_validado: true,
            cobertura_activa: true,
            cobertura_modo: 'PARIDAD_GANANCIA',
            cobertura_pct: null,
            margenes_por_lista: inf.margenes_por_lista || null,
            fix_costo_sob_lista5: null,
            limpiar_costo_sob_listas: false
        });
    }
    for (const hi of DEFINICION_OLA_B.bloque_c_harinas_integrales) {
        items.push({
            bloque: 'C_HARINAS_INTEGRALES',
            sku: hi.sku,
            ingrediente_id: hi.ingrediente_id,
            nuevo_iva: hi.nuevo_iva,
            costo_base_normalizado: null,
            asegurar_vinculo_ingrediente: false,
            compra_tiene_credito_fiscal: false,
            alicuota_iva_compra_real: 0,
            preservar_estado_validado: false,
            cobertura_activa: true,
            cobertura_modo: 'PARIDAD_GANANCIA',
            cobertura_pct: null,
            margenes_por_lista: null,
            fix_costo_sob_lista5: null,
            limpiar_costo_sob_listas: false
        });
    }
    for (const m of DEFINICION_OLA_B.bloque_c_mieles) {
        items.push({
            bloque: 'C_MIELES',
            sku: m.sku,
            ingrediente_id: m.ingrediente_id ?? null,
            nuevo_iva: m.iva,
            costo_base_normalizado: m.costo_base_normalizado ?? null,
            asegurar_vinculo_ingrediente: false,
            compra_tiene_credito_fiscal: false,
            alicuota_iva_compra_real: 0,
            preservar_estado_validado: Boolean(m.preservar_estado_validado),
            cobertura_activa: true,
            cobertura_modo: 'PARIDAD_GANANCIA',
            cobertura_pct: null,
            margenes_por_lista: null,
            fix_costo_sob_lista5: m.fix_costo_sob_lista5 ?? null,
            limpiar_costo_sob_listas: Boolean(m.limpiar_costo_sob_listas)
        });
    }
    return items;
}

function calcularGananciaRealFilaOlaB({
    precioFinal,
    costoBulto,
    costoTiempo,
    ivaVentaPct,
    tieneCreditoFiscal,
    alicuotaIvaCompraReal,
    iibbPct = 4
}) {
    const pFinal = Number(precioFinal || 0);
    const cBulto = Number(costoBulto || 0);
    const cTiempo = Number(costoTiempo || 0);
    const ivaV = Math.max(0, Number(ivaVentaPct ?? 21));
    const ivaC = tieneCreditoFiscal ? Math.max(0, Number(alicuotaIvaCompraReal ?? ivaV)) : 0;
    const neto = ivaV > 0 ? (pFinal / (1 + ivaV / 100)) : pFinal;
    const iibb = pFinal * (Number(iibbPct || 4) / 100);
    const ivaVentaMto = neto * (ivaV / 100);
    const ivaCompraMto = tieneCreditoFiscal ? (cBulto * (ivaC / 100)) : 0;
    const saldoIva = Math.max(0, ivaVentaMto - ivaCompraMto);
    const ganReal = round2(neto - cTiempo - cBulto - iibb - saldoIva);
    const ganPct = neto > 0 ? round2((ganReal / neto) * 100) : 0;
    return { neto: round2(neto), iibb: round2(iibb), saldo_iva: round2(saldoIva), ganancia_real: ganReal, ganancia_pct: ganPct };
}

/**
 * Simulacro (`dry-run`) 100% SOLO LECTURA de la Ola B completa.
 * No modifica ninguna tabla ni dato.
 */
async function simularSaneamientoOlaB(runner, { forzarRefresco = false } = {}) {
    const planItems = construirPlanSkusOlaB();
    const allSkusUp = [...planItems.map(p => p.sku.toUpperCase()), ...DEFINICION_OLA_B.control_no_modificar.map(s => s.toUpperCase())];

    const [baRes, blaRes, insRes, ingRes, nodosCatRes, nodosOfRes, monitorAntes] = await Promise.all([
        runner.query(`
            SELECT articulo_id, COALESCE(NULLIF(BTRIM(descripcion_generada), ''), descripcion) AS descripcion,
                   costo_base, kilos_unidad, porcentaje_iva,
                   alicuota_iva_compra_real, compra_tiene_credito_fiscal, estado_fiscal_compra,
                   cobertura_fiscal_informal_activa, cobertura_fiscal_informal_modo, cobertura_fiscal_informal_pct
            FROM public.bunker_articulos
            WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])
        `, [allSkusUp]),
        runner.query(`
            SELECT la.id, la.lista_id, la.articulo_numero, la.margen_ganancia,
                   la.costo_base_sobrescrito, la.costo_tiempo,
                   COALESCE(la.mano_obra_activa, true) AS mano_obra_activa,
                   la.iva, COALESCE(la.modo_iva, 'COMPLETO') AS modo_iva,
                   la.precio_final, COALESCE(la.disponible, true) AS disponible,
                   COALESCE(la.en_suspenso, false) AS en_suspenso,
                   COALESCE(blp.canal_comercial, 'MAYORISTA') AS canal_comercial,
                   blp.nombre AS lista_nombre
            FROM public.bunker_lista_articulos la
            JOIN public.bunker_listas_precios blp ON blp.id = la.lista_id
            WHERE UPPER(BTRIM(la.articulo_numero)) = ANY($1::text[])
            ORDER BY la.articulo_numero, la.lista_id
        `, [allSkusUp]),
        runner.query(`
            SELECT li.lista_articulo_id,
                   SUM(COALESCE(li.cantidad, 0) * COALESCE(ing.costo_patron, ba.costo_base, li.costo_unitario_capturado, 0)) AS total_insumos
            FROM public.bunker_lista_insumos li
            JOIN public.bunker_lista_articulos la ON la.id = li.lista_articulo_id
            LEFT JOIN public.ingredientes ing ON ing.id::text = li.insumo_articulo_numero
            LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = li.insumo_articulo_numero
            WHERE UPPER(BTRIM(la.articulo_numero)) = ANY($1::text[])
              AND COALESCE(li.incluido, true) = true
            GROUP BY li.lista_articulo_id
        `, [allSkusUp]),
        runner.query(`
            SELECT id, codigo, nombre, articulo_vinculado_numero, costo_patron,
                   alicuota_iva_venta, alicuota_iva_compra_real, compra_tiene_credito_fiscal, estado_fiscal_compra
            FROM public.ingredientes
            WHERE id = ANY($1::int[])
            ORDER BY id
        `, [[96, 100, 103, 105, 136, 187, 192]]),
        runner.query(`
            SELECT id, sku_nodo, nombre_publico, iva_pct, precio_base_nodo_neto, precio_base_nodo_final, activo
            FROM public.nodos_articulos_catalogo
            WHERE UPPER(BTRIM(sku_nodo)) = ANY($1::text[]) AND activo = true
        `, [allSkusUp]),
        runner.query(`
            SELECT nog.id, nog.articulo_catalogo_id, nog.margen_gestor_pct, nog.precio_venta_vecino,
                   nog.ganancia_unitaria_gestor, COALESCE(nog.modo_fijacion_precio, 'PORCENTAJE') AS modo_fijacion_precio,
                   COALESCE(nog.publicado_tienda, false) AS publicado_tienda,
                   nm.nombre_marca, COALESCE(nm.modo_prueba, false) AS modo_prueba,
                   COALESCE(nm.alicuota_iibb_margen_pct, 4) AS iibb_pct
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
            JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
            WHERE UPPER(BTRIM(nac.sku_nodo)) = ANY($1::text[])
        `, [allSkusUp]),
        obtenerMonitorSaludFiscal(runner, { forzarRefresco })
    ]);

    const baByUp = new Map(baRes.rows.map(r => [String(r.articulo_id || '').trim().toUpperCase(), r]));
    const insByLaId = new Map(insRes.rows.map(r => [Number(r.lista_articulo_id), Number(r.total_insumos || 0)]));
    const blaByUp = new Map();
    for (const r of blaRes.rows) {
        const up = String(r.articulo_numero || '').trim().toUpperCase();
        if (!blaByUp.has(up)) blaByUp.set(up, []);
        blaByUp.get(up).push(r);
    }

    const porSku = [];
    let filasActivasAPerdidaDespues = 0;
    const filasPerdidaDetalle = [];
    const l8PostByUp = new Map();

    for (const plan of planItems) {
        const up = plan.sku.toUpperCase();
        const ba = baByUp.get(up);
        if (!ba) {
            porSku.push({ bloque: plan.bloque, sku: plan.sku, faltante_en_db: true });
            continue;
        }
        const kg = parseFloat(ba.kilos_unidad) || 1;
        const costoBaseAntes = parseFloat(ba.costo_base) || 0;
        const costoBaseDespues = plan.costo_base_normalizado !== null ? Number(plan.costo_base_normalizado) : costoBaseAntes;
        const ivaAntes = Number(ba.porcentaje_iva ?? 21);
        const cfAntes = ba.compra_tiene_credito_fiscal !== false;
        const ivaCompraAntes = ba.alicuota_iva_compra_real !== null && ba.alicuota_iva_compra_real !== undefined ? Number(ba.alicuota_iva_compra_real) : null;
        const cobAntes = ba.cobertura_fiscal_informal_activa === true;

        const listas = [];
        for (const la of (blaByUp.get(up) || [])) {
            const lid = Number(la.lista_id);
            const esNodos = String(la.canal_comercial || '').toUpperCase() === 'NODOS';
            const cIns = insByLaId.get(Number(la.id)) || 0;
            const cMo = la.mano_obra_activa !== false ? (parseFloat(la.costo_tiempo) || 0) : 0;
            const cSobAntes = la.costo_base_sobrescrito !== null && la.costo_base_sobrescrito !== undefined && parseFloat(la.costo_base_sobrescrito) > 0
                ? parseFloat(la.costo_base_sobrescrito)
                : null;
            const cBultoAntes = (cSobAntes !== null ? Number((cSobAntes * kg).toFixed(2)) : costoBaseAntes) + cIns;
            const pfAntes = Number(la.precio_final || 0);
            const ivaRowAntes = la.iva !== null && la.iva !== undefined ? Number(la.iva) : ivaAntes;
            const mgAntes = parseFloat(la.margen_ganancia) || 0;

            let cSobDespues = cSobAntes;
            if (plan.limpiar_costo_sob_listas) cSobDespues = null;
            else if (plan.fix_costo_sob_lista5 !== null && lid === 5 && cSobAntes !== null && cSobAntes > 10000) {
                cSobDespues = plan.fix_costo_sob_lista5;
            }
            const cBultoDespues = (cSobDespues !== null ? Number((cSobDespues * kg).toFixed(2)) : costoBaseDespues) + cIns;
            const mgDespues = (plan.margenes_por_lista && plan.margenes_por_lista[lid] !== undefined)
                ? Number(plan.margenes_por_lista[lid])
                : mgAntes;

            const cobDespues = calcularCoberturaFiscalInformal({
                costoBulto: cBultoDespues,
                ivaVentaPct: plan.nuevo_iva,
                iibbPct: 4,
                tieneCreditoFiscal: plan.compra_tiene_credito_fiscal,
                coberturaActiva: plan.cobertura_activa,
                modo: plan.cobertura_modo,
                tasaFijaPct: plan.cobertura_pct
            });
            const calcDespues = calcularPrecioListaConCobertura({
                costoBulto: cBultoDespues,
                margenPct: mgDespues,
                costoTiempo: cMo,
                manoObraActiva: la.mano_obra_activa !== false,
                ivaVentaPct: plan.nuevo_iva,
                coberturaMonto: cobDespues.cobertura_monto,
                redondeoEntero: esNodos
            });
            const pfDespues = (pfAntes === 0 && !la.disponible && cBultoDespues === 0) ? 0 : calcDespues.precio_final;

            const ganAntes = calcularGananciaRealFilaOlaB({
                precioFinal: pfAntes,
                costoBulto: cBultoAntes,
                costoTiempo: cMo,
                ivaVentaPct: ivaRowAntes,
                tieneCreditoFiscal: cfAntes,
                alicuotaIvaCompraReal: ivaCompraAntes
            });
            const ganDespues = calcularGananciaRealFilaOlaB({
                precioFinal: pfDespues,
                costoBulto: cBultoDespues,
                costoTiempo: cMo,
                ivaVentaPct: plan.nuevo_iva,
                tieneCreditoFiscal: plan.compra_tiene_credito_fiscal,
                alicuotaIvaCompraReal: plan.alicuota_iva_compra_real
            });

            if (la.disponible && !la.en_suspenso && ganDespues.ganancia_real <= 0) {
                filasActivasAPerdidaDespues++;
                filasPerdidaDetalle.push({ sku: ba.articulo_id, lista_id: lid, pf_despues: pfDespues, gan_real_despues: ganDespues.ganancia_real });
            }
            if (esNodos && la.disponible) {
                l8PostByUp.set(up, { pf: pfDespues, iva: plan.nuevo_iva });
            }

            listas.push({
                lista_id: lid,
                lista_nombre: la.lista_nombre,
                disponible: Boolean(la.disponible),
                en_suspenso: Boolean(la.en_suspenso),
                margen_antes: mgAntes,
                margen_despues: mgDespues,
                costo_sob_antes: cSobAntes,
                costo_sob_despues: cSobDespues,
                iva_antes: ivaRowAntes,
                iva_despues: plan.nuevo_iva,
                cobertura_mto: cobDespues.cobertura_monto,
                precio_antes: round2(pfAntes),
                precio_despues: round2(pfDespues),
                precio_kg_despues: kg > 0 ? round2(pfDespues / kg) : round2(pfDespues),
                var_pct: pfAntes > 0 ? round2(((pfDespues - pfAntes) / pfAntes) * 100) : 0,
                gan_real_antes: ganAntes.ganancia_real,
                gan_real_despues: ganDespues.ganancia_real,
                gan_pct_despues: ganDespues.ganancia_pct
            });
        }

        porSku.push({
            bloque: plan.bloque,
            sku: ba.articulo_id,
            descripcion: ba.descripcion,
            kilos_unidad: kg,
            costo_base_antes: round2(costoBaseAntes),
            costo_base_despues: round2(costoBaseDespues),
            costo_kg_despues: kg > 0 ? round2(costoBaseDespues / kg) : round2(costoBaseDespues),
            iva_antes: ivaAntes,
            iva_despues: plan.nuevo_iva,
            cf_antes: cfAntes,
            cf_despues: plan.compra_tiene_credito_fiscal,
            cob_antes: cobAntes,
            cob_despues: plan.cobertura_activa,
            listas
        });
    }

    const escaleraMielesL5 = ['EMB-P2VF21', 'M6X1', 'M12X500'].map(up => {
        const entry = porSku.find(x => x.sku && x.sku.toUpperCase() === up);
        const l5 = entry?.listas?.find(l => l.lista_id === 5);
        return entry ? {
            sku: entry.sku,
            kilos_unidad: entry.kilos_unidad,
            costo_base_despues: entry.costo_base_despues,
            costo_kg_despues: entry.costo_kg_despues,
            l5_margen: l5?.margen_despues ?? null,
            l5_precio_antes: l5?.precio_antes ?? null,
            l5_precio_despues: l5?.precio_despues ?? null,
            l5_precio_kg_despues: l5?.precio_kg_despues ?? null,
            l5_gan_real_despues: l5?.gan_real_despues ?? null
        } : null;
    }).filter(Boolean);

    const nodosProyectado = nodosCatRes.rows.map(nc => {
        const up = String(nc.sku_nodo || '').trim().toUpperCase();
        const post = l8PostByUp.get(up);
        if (!post) return null;
        const baseFinalDespues = Math.round(post.pf);
        const baseNetoDespues = round2(baseFinalDespues / (1 + post.iva / 100));
        const ofertas = nodosOfRes.rows.filter(o => Number(o.articulo_catalogo_id) === Number(nc.id)).map(ofRow => {
            const modoFij = String(ofRow.modo_fijacion_precio || 'PORCENTAJE').toUpperCase();
            const iibb = normalizarAlicuotaFiscal(ofRow.iibb_pct, 4);
            const factor = obtenerFactorNetoMargen(post.iva, iibb);
            let pvvDesp = Math.round(Number(ofRow.precio_venta_vecino || 0));
            if (modoFij === 'PORCENTAJE') {
                pvvDesp = Math.max(baseFinalDespues, Math.round(baseFinalDespues * (1 + Number(ofRow.margen_gestor_pct || 0) / 100)));
            } else if (modoFij === 'GANANCIA_FIJA') {
                pvvDesp = Math.max(baseFinalDespues, Math.round(baseFinalDespues + (Number(ofRow.ganancia_unitaria_gestor || 0) / factor)));
            } else {
                pvvDesp = Math.max(baseFinalDespues, pvvDesp);
            }
            const ret = desglosarRetencionFiscalExcedente(Math.max(0, pvvDesp - baseFinalDespues), post.iva, iibb);
            return {
                oferta_id: ofRow.id,
                nodo: ofRow.nombre_marca,
                modo_prueba: Boolean(ofRow.modo_prueba),
                publicado_tienda: Boolean(ofRow.publicado_tienda),
                precio_vecino_antes: Math.round(Number(ofRow.precio_venta_vecino || 0)),
                precio_vecino_despues: pvvDesp,
                ganancia_neta_despues: ret.ganancia_neta
            };
        });
        return {
            sku: nc.sku_nodo,
            iva_antes: Number(nc.iva_pct ?? 21),
            iva_despues: post.iva,
            base_final_antes: Math.round(Number(nc.precio_base_nodo_final || 0)),
            base_final_despues: baseFinalDespues,
            base_neto_despues: baseNetoDespues,
            ofertas
        };
    }).filter(Boolean);

    const ingredientesActualizados = ingRes.rows.map(ing => {
        const cfgC = DEFINICION_OLA_B.ingredientes_bloque_c.find(x => x.id === Number(ing.id));
        return {
            id: Number(ing.id),
            nombre: ing.nombre,
            iva_venta_antes: ing.alicuota_iva_venta !== null ? Number(ing.alicuota_iva_venta) : null,
            iva_venta_despues: cfgC ? cfgC.alicuota_iva_venta : 10.50,
            cf_antes: ing.compra_tiene_credito_fiscal !== false,
            cf_despues: cfgC ? cfgC.compra_tiene_credito_fiscal : (ing.compra_tiene_credito_fiscal !== false),
            iva_compra_antes: ing.alicuota_iva_compra_real !== null ? Number(ing.alicuota_iva_compra_real) : null,
            iva_compra_despues: cfgC ? cfgC.alicuota_iva_compra_real : (ing.alicuota_iva_compra_real !== null ? Number(ing.alicuota_iva_compra_real) : 10.50)
        };
    });

    const controlNoModificar = DEFINICION_OLA_B.control_no_modificar.map(sku => {
        const ba = baByUp.get(sku.toUpperCase());
        const filasActivas = (blaByUp.get(sku.toUpperCase()) || []).filter(r => r.disponible).length;
        return ba ? {
            sku: ba.articulo_id,
            costo_base: round2(ba.costo_base),
            cf: ba.compra_tiene_credito_fiscal !== false,
            cob: ba.cobertura_fiscal_informal_activa === true,
            filas_activas: filasActivas
        } : { sku, faltante_en_db: true };
    });

    return {
        ok: true,
        modo: 'DRY_RUN_SOLO_LECTURA',
        generated_at: new Date().toISOString(),
        entorno: esModoLaboratorioEnv() ? 'LABORATORIO' : 'PRODUCCION',
        skus_alcanzados: porSku.filter(x => !x.faltante_en_db).length,
        filas_activas_a_perdida_despues: filasActivasAPerdidaDespues,
        filas_perdida_detalle: filasPerdidaDetalle,
        escalera_mieles_l5: escaleraMielesL5,
        ingredientes_actualizados: ingredientesActualizados,
        nodos_proyectado: nodosProyectado,
        control_no_modificar: controlNoModificar,
        monitor_antes: monitorAntes.contadores,
        por_sku: porSku
    };
}

/**
 * Ejecución atómica, auditable e idempotente del Saneamiento Fiscal Ola B.
 * Soporta `clientExterno` para pruebas transaccionales `BEGIN ... ROLLBACK`.
 */
async function ejecutarSaneamientoOlaB(pool, {
    confirmacionExplicita = false,
    usuario = 'OPERADOR',
    clientExterno = null
} = {}) {
    if (confirmacionExplicita !== true) {
        const err = new Error('La ejecución del Saneamiento Ola B requiere confirmación explícita del operador.');
        err.statusCode = 400;
        throw err;
    }

    const ownClient = !clientExterno;
    const client = clientExterno || await pool.connect();

    try {
        if (ownClient) await client.query('BEGIN');
        await asegurarEsquemaGobernanzaIva(client);

        const planItems = construirPlanSkusOlaB();
        const articulosNodosActualizados = new Set();
        const cambiosHistorialRaw = [];
        const skusModificados = [];
        const resumenSkus = [];
        let vinculosCreados = 0;
        let legacyActualizados = 0;

        // 1. Vincular idempotentemente (105, 'PCx25', false) en ingrediente_bunker_articulos
        const vRes = await client.query(
            `INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id, es_vinculo_costo_primario)
             SELECT 105, ba.articulo_id, false
             FROM public.bunker_articulos ba
             WHERE UPPER(BTRIM(ba.articulo_id)) = 'PCX25'
             ON CONFLICT (ingrediente_id, bunker_articulo_id) DO NOTHING`
        );
        vinculosCreados += vRes.rowCount || 0;

        // 2. Actualizar ingredientes Bloque A y Bloque C (#187, #136)
        await client.query(
            `UPDATE public.ingredientes
             SET alicuota_iva_venta = 10.50,
                 alicuota_iva_compra_real = COALESCE(alicuota_iva_compra_real, 10.50),
                 estado_fiscal_compra = CASE WHEN estado_fiscal_compra = 'SIN_VALIDAR' THEN 'DEFINIDO_OPERADOR' ELSE estado_fiscal_compra END
             WHERE id = ANY($1::int[])`,
            [[...DEFINICION_OLA_B.ingredientes_bloque_a]]
        );
        for (const ic of DEFINICION_OLA_B.ingredientes_bloque_c) {
            await client.query(
                `UPDATE public.ingredientes
                 SET alicuota_iva_venta = $1,
                     alicuota_iva_compra_real = $2,
                     compra_tiene_credito_fiscal = $3,
                     estado_fiscal_compra = $4
                 WHERE id = $5`,
                [ic.alicuota_iva_venta, ic.alicuota_iva_compra_real, ic.compra_tiene_credito_fiscal, ic.estado_fiscal_compra, ic.id]
            );
        }

        // 3. Procesar cada uno de los 19 SKUs de Ola B
        for (const plan of planItems) {
            const artPrevRes = await client.query(
                `SELECT articulo_id, porcentaje_iva, costo_base, compra_tiene_credito_fiscal,
                        alicuota_iva_compra_real, estado_fiscal_compra,
                        cobertura_fiscal_informal_activa, cobertura_fiscal_informal_modo,
                        cobertura_fiscal_informal_pct
                 FROM public.bunker_articulos
                 WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))
                 LIMIT 1`,
                [plan.sku]
            );
            if (artPrevRes.rows.length === 0) {
                resumenSkus.push({ sku: plan.sku, bloque: plan.bloque, omitido: 'NO_ENCONTRADO' });
                continue;
            }
            const artPrev = artPrevRes.rows[0];
            const skuOficial = artPrev.articulo_id;
            const nuevoCostoBase = plan.costo_base_normalizado !== null
                ? Number(plan.costo_base_normalizado)
                : Number(artPrev.costo_base || 0);
            const nuevoEstadoFiscal = plan.preservar_estado_validado
                ? (artPrev.estado_fiscal_compra === 'SIN_VALIDAR' ? 'DEFINIDO_OPERADOR' : artPrev.estado_fiscal_compra)
                : 'DEFINIDO_OPERADOR';

            // Snapshot previo de iva por lista_id para detectar cambios reales de IVA (idempotencia)
            const prevListasRes = await client.query(
                `SELECT lista_id, iva, COALESCE(modo_iva, 'COMPLETO') AS modo_iva, precio_final
                 FROM public.bunker_lista_articulos
                 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))`,
                [skuOficial]
            );
            const prevListaMap = new Map(prevListasRes.rows.map(r => [Number(r.lista_id), {
                iva: r.iva !== null && r.iva !== undefined ? Number(r.iva) : null,
                modo_iva: String(r.modo_iva || 'COMPLETO').toUpperCase(),
                precio_final: Number(r.precio_final || 0)
            }]));

            await client.query(
                `UPDATE public.bunker_articulos
                 SET porcentaje_iva = $1,
                     costo_base = $2,
                     compra_tiene_credito_fiscal = $3,
                     alicuota_iva_compra_real = $4,
                     estado_fiscal_compra = $5,
                     cobertura_fiscal_informal_activa = $6,
                     cobertura_fiscal_informal_modo = $7,
                     cobertura_fiscal_informal_pct = $8,
                     updated_at = NOW()
                 WHERE TRIM(articulo_id) = TRIM($9)`,
                [
                    plan.nuevo_iva,
                    nuevoCostoBase,
                    plan.compra_tiene_credito_fiscal,
                    plan.alicuota_iva_compra_real,
                    nuevoEstadoFiscal,
                    plan.cobertura_activa,
                    plan.cobertura_modo,
                    plan.cobertura_pct,
                    skuOficial
                ]
            );

            // Overrides puntuales en bunker_lista_articulos ANTES de recalcular
            if (plan.fix_costo_sob_lista5 !== null) {
                await client.query(
                    `UPDATE public.bunker_lista_articulos
                     SET costo_base_sobrescrito = $1, updated_at = NOW()
                     WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                       AND lista_id = 5
                       AND costo_base_sobrescrito > 10000`,
                    [plan.fix_costo_sob_lista5, skuOficial]
                );
            }
            if (plan.limpiar_costo_sob_listas) {
                await client.query(
                    `UPDATE public.bunker_lista_articulos
                     SET costo_base_sobrescrito = NULL, updated_at = NOW()
                     WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                       AND costo_base_sobrescrito IS NOT NULL`,
                    [skuOficial]
                );
            }
            if (plan.margenes_por_lista) {
                for (const [lidStr, mgVal] of Object.entries(plan.margenes_por_lista)) {
                    await client.query(
                        `UPDATE public.bunker_lista_articulos
                         SET margen_ganancia = $1, updated_at = NOW()
                         WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                           AND lista_id = $3
                           AND ABS(COALESCE(margen_ganancia, -1) - $1) >= 0.001`,
                        [Number(mgVal), skuOficial, Number(lidStr)]
                    );
                }
            }

            const histSku = [];
            const recRes = await recalcularListasDeSkuConIvaMaestro(client, {
                skuOficial,
                nuevoIva: plan.nuevo_iva,
                usuario,
                origenCambio: 'OLA_B_SANEAMIENTO_FISCAL',
                articulosNodosActualizados,
                cambiosHistorial: histSku,
                soloSiDifiere: false
            });

            // Filtrar solo cambios reales de precio (>= $0.01) o de IVA/modo_iva para idempotencia estricta
            const cambiosRealesSku = histSku.filter(ch => {
                const prev = prevListaMap.get(Number(ch.lista_id));
                if (!prev) return true;
                const cambioPrecio = Math.abs(Number(prev.precio_final) - Number(ch.precio_nuevo)) >= 0.01;
                const cambioIva = prev.iva === null || Math.abs(prev.iva - Number(ch.porcentaje_iva)) >= 0.05;
                const cambioModo = prev.modo_iva !== 'COMPLETO';
                return cambioPrecio || cambioIva || cambioModo;
            });
            // Asegurar precio_anterior real previo a cualquier override de esta pasada
            for (const ch of cambiosRealesSku) {
                const prev = prevListaMap.get(Number(ch.lista_id));
                if (prev) ch.precio_anterior = prev.precio_final;
                cambiosHistorialRaw.push(ch);
            }

            // Sincronizar tabla legacy precios_articulos.iva donde difiera
            const paRes = await client.query(
                `UPDATE public.precios_articulos
                 SET iva = $1
                 WHERE UPPER(BTRIM(articulo)) = UPPER(BTRIM($2))
                   AND ABS(COALESCE(iva, -1) - $1) >= 0.05`,
                [plan.nuevo_iva, skuOficial]
            );
            legacyActualizados += paRes.rowCount || 0;

            skusModificados.push(skuOficial);
            resumenSkus.push({
                sku: skuOficial,
                bloque: plan.bloque,
                iva_nuevo: plan.nuevo_iva,
                costo_base_nuevo: nuevoCostoBase,
                cf: plan.compra_tiene_credito_fiscal,
                cob: plan.cobertura_activa,
                listas_recalculadas: recRes.listas_recalculadas,
                cambios_reales: cambiosRealesSku.length
            });
        }

        // 4. Registrar en historial SOLO si hubo cambios reales (idempotente en 2da corrida)
        if (cambiosHistorialRaw.length > 0) {
            await historialPreciosService.registrarCambiosLote({
                client,
                cambios: cambiosHistorialRaw,
                origen_cambio: 'OLA_B_SANEAMIENTO_FISCAL',
                usuario
            });
        }

        // 5. Sincronizar transaccionalmente Canal Nodos (mismo client)
        const nodosSincronizados = [];
        if (articulosNodosActualizados.size > 0) {
            const nodosBarrialesService = require('./nodosBarrialesService');
            for (const skuNodo of articulosNodosActualizados) {
                const syncRes = await nodosBarrialesService.sincronizarCatalogoNodoDesdeBunker(skuNodo, client);
                nodosSincronizados.push({ sku: skuNodo, ...syncRes });
            }
        }

        // 6. Verificar escalera final de mieles en Lista 5
        const mielesCheckRes = await client.query(`
            SELECT ba.articulo_id AS sku, ba.kilos_unidad, ba.costo_base,
                   la.margen_ganancia, la.costo_base_sobrescrito, la.precio_final
            FROM public.bunker_articulos ba
            JOIN public.bunker_lista_articulos la ON UPPER(BTRIM(la.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE UPPER(BTRIM(ba.articulo_id)) IN ('EMB-P2VF21','M6X1','M12X500')
              AND la.lista_id = 5
            ORDER BY (ba.costo_base / NULLIF(ba.kilos_unidad, 0)) ASC
        `);
        const escaleraMielesL5 = mielesCheckRes.rows.map(r => {
            const kg = Number(r.kilos_unidad || 1);
            const cBase = Number(r.costo_base || 0);
            const pf = Number(r.precio_final || 0);
            return {
                sku: r.sku,
                kilos_unidad: kg,
                costo_base: round2(cBase),
                costo_kg: round2(cBase / kg),
                margen_l5: Number(r.margen_ganancia || 0),
                costo_sob_l5: r.costo_base_sobrescrito !== null ? Number(r.costo_base_sobrescrito) : null,
                precio_final_l5: round2(pf),
                precio_kg_l5: round2(pf / kg)
            };
        });

        const monitorPostTx = ownClient ? null : await obtenerMonitorSaludFiscal(client, { forzarRefresco: false });

        if (ownClient) {
            await client.query('COMMIT');
            const hooks = await ejecutarHooksPostCommitIva(pool, {
                articulosNodosActualizados: [],
                skusModificados
            });
            const monitorPost = await obtenerMonitorSaludFiscal(pool, { forzarRefresco: false });
            return {
                ok: true,
                skus_procesados: skusModificados.length,
                cambios_precio_o_iva_registrados: cambiosHistorialRaw.length,
                vinculos_ingrediente_creados: vinculosCreados,
                legacy_actualizados: legacyActualizados,
                nodos_sincronizados: nodosSincronizados,
                escalera_mieles_l5: escaleraMielesL5,
                resumen_skus: resumenSkus,
                hooks,
                monitor_despues: monitorPost.contadores,
                saludable_despues: monitorPost.saludable
            };
        }

        return {
            ok: true,
            transaccion_externa: true,
            skus_procesados: skusModificados.length,
            cambios_precio_o_iva_registrados: cambiosHistorialRaw.length,
            vinculos_ingrediente_creados: vinculosCreados,
            legacy_actualizados: legacyActualizados,
            nodos_sincronizados: nodosSincronizados,
            escalera_mieles_l5: escaleraMielesL5,
            resumen_skus: resumenSkus,
            monitor_despues: monitorPostTx.contadores,
            saludable_despues: monitorPostTx.saludable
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

module.exports = {
    ALICUOTAS_IVA_VALIDAS,
    DEFINICION_OLA_B,
    esModoLaboratorioEnv,
    normalizarAlicuotaIva,
    normalizarModoCoberturaInformal,
    normalizarEstadoFiscalCompra,
    asegurarEsquemaGobernanzaIva,
    calcularCoberturaFiscalInformal,
    calcularCostoFiscalmenteEquivalente,
    calcularIvaCompraReal,
    calcularPrecioListaConCobertura,
    calcularFraccionInformalCompuesto,
    construirPerfilesFiscalesProveedores,
    sugerirCondicionFiscalCompra,
    resolverFamiliaFiscalSku,
    resolverIvaMaestroHeredado,
    recalcularListasDeSkuConIvaMaestro,
    sincronizarIvaMaestroTransversal,
    ejecutarHooksPostCommitIva,
    obtenerMonitorSaludFiscal,
    simularSaneamientoOlaA,
    ejecutarSaneamientoOlaA,
    simularSaneamientoOlaB,
    ejecutarSaneamientoOlaB
};
