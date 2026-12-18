const { supabaseFetch } = require('../utils/supabaseHelper');
const {
    normalizarTextoToken,
    extraerTokensSignificativos
} = require('./recepcionesPendientesSupabaseService');

const SUPABASE_BASE_URL = 'https://wofttcnpipozwupmpuul.supabase.co/rest/v1';
const CACHE_TTL_MS = 90 * 1000;

let cacheDataset = null;
let cacheTimestamp = 0;
let inFlightPromise = null;
let esquemaEquivalenciasAsegurado = false;

const GRUPOS_DISCRIMINANTES_FACTURA = [
    ['rubia', 'flame', 'sultanina', 'jumbo', 'morocha', 'negra', 'moscatel'],
    ['mariposa', 'cuarto', 'mitad', 'mitades', 'cascara', 'entera', 'entero', 'partido', 'partida', 'fileteada', 'laminada', 'harina', 'polvo', 'ramillada'],
    ['extralight', 'light', 'ambar', 'dorada'],
    ['tostada', 'tostado', 'salada', 'salado', 'cruda', 'crudo', 'confitada', 'banada'],
    ['nonpareil', 'guara', 'carmel', 'pecan', 'chandler', 'medjoul', 'medjool', 'deglet', 'sayer'],
    ['lechoso', 'sauco', 'alubia', 'pallar', 'lentejon', 'lenteja'],
    ['almendra', 'nuez', 'pasa', 'ciruela', 'higo', 'datil', 'arandano', 'castana', 'pistacho', 'mani', 'avellana', 'pecan', 'semilla', 'coco', 'quinoa', 'sesamo', 'chia', 'girasol', 'avena', 'garbanzo', 'lino']
];

const PESO_MAP_CONVERSION_IGNORE = new Set([
    'a', 'b', 'c', 's1', 's2', 'w3', 'w4', 'w5', 'p3'
]);

/**
 * Crea de forma idempotente la tabla local `public.bunker_factura_sku_equivalencias`
 * en PostgreSQL LAMDA (con fast-path en RAM) para persistir vínculos manuales de facturas.
 * Nunca escribe en Supabase Motorhome.
 */
async function asegurarEsquemaFacturaSkuEquivalencias(pool) {
    if (esquemaEquivalenciasAsegurado) return true;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS public.bunker_factura_sku_equivalencias (
            id SERIAL PRIMARY KEY,
            proveedor_nombre TEXT NOT NULL,
            codigo_factura TEXT NOT NULL DEFAULT '',
            descripcion_factura_norm TEXT NOT NULL,
            descripcion_factura_original TEXT,
            articulo_id TEXT NOT NULL,
            ingrediente_id INTEGER NULL,
            usuario_id TEXT DEFAULT 'OPERADOR',
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uq_bunker_factura_sku_equiv_clave
            ON public.bunker_factura_sku_equivalencias (
                LOWER(BTRIM(proveedor_nombre)),
                LOWER(BTRIM(codigo_factura)),
                LOWER(BTRIM(descripcion_factura_norm)),
                UPPER(BTRIM(articulo_id))
            );
        CREATE INDEX IF NOT EXISTS idx_bunker_factura_sku_equiv_art
            ON public.bunker_factura_sku_equivalencias (UPPER(BTRIM(articulo_id)));
    `);
    esquemaEquivalenciasAsegurado = true;
    return true;
}

/**
 * Guarda o actualiza una equivalencia manual operador -> SKU LAMDA en PostgreSQL local.
 */
async function guardarEquivalenciaFacturaSku(pool, payload = {}) {
    await asegurarEsquemaFacturaSkuEquivalencias(pool);
    const proveedorNombre = String(payload.proveedor_nombre || '').trim();
    const codigoFactura = String(payload.codigo_factura || '').trim();
    const descripcionOriginal = String(payload.descripcion_factura || payload.descripcion_factura_original || '').trim();
    const descripcionNorm = normalizarTextoToken(payload.descripcion_factura_norm || descripcionOriginal);
    const articuloId = String(payload.articulo_id || '').trim();
    const ingredienteId = payload.ingrediente_id ? parseInt(payload.ingrediente_id, 10) : null;
    const usuarioId = String(payload.usuario_id || 'OPERADOR').trim();

    if (!proveedorNombre || (!codigoFactura && !descripcionNorm) || !articuloId) {
        const err = new Error('Faltan datos requeridos para vincular la equivalencia (proveedor, descripción o código y SKU LAMDA).');
        err.statusCode = 400;
        throw err;
    }

    const res = await pool.query(
        `INSERT INTO public.bunker_factura_sku_equivalencias (
            proveedor_nombre, codigo_factura, descripcion_factura_norm,
            descripcion_factura_original, articulo_id, ingrediente_id, usuario_id, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (
            LOWER(BTRIM(proveedor_nombre)),
            LOWER(BTRIM(codigo_factura)),
            LOWER(BTRIM(descripcion_factura_norm)),
            UPPER(BTRIM(articulo_id))
        ) DO UPDATE SET
            descripcion_factura_original = COALESCE(NULLIF(EXCLUDED.descripcion_factura_original, ''), public.bunker_factura_sku_equivalencias.descripcion_factura_original),
            ingrediente_id = COALESCE(EXCLUDED.ingrediente_id, public.bunker_factura_sku_equivalencias.ingrediente_id),
            usuario_id = EXCLUDED.usuario_id,
            updated_at = NOW()
        RETURNING *`,
        [
            proveedorNombre,
            codigoFactura,
            descripcionNorm || normalizarTextoToken(codigoFactura),
            descripcionOriginal || codigoFactura,
            articuloId,
            Number.isFinite(ingredienteId) ? ingredienteId : null,
            usuarioId
        ]
    );
    return res.rows[0];
}

/**
 * Elimina una equivalencia manual local por ID.
 */
async function eliminarEquivalenciaFacturaSku(pool, id) {
    await asegurarEsquemaFacturaSkuEquivalencias(pool);
    const cleanId = parseInt(id, 10);
    if (!Number.isFinite(cleanId) || cleanId <= 0) {
        const err = new Error('ID de equivalencia inválido.');
        err.statusCode = 400;
        throw err;
    }
    const res = await pool.query(
        `DELETE FROM public.bunker_factura_sku_equivalencias WHERE id = $1 RETURNING id`,
        [cleanId]
    );
    return res.rows.length > 0;
}

/**
 * Invalida la caché en RAM de facturas reales de Motorhome.
 */
function invalidarCacheFacturasProveedores() {
    cacheDataset = null;
    cacheTimestamp = 0;
    inFlightPromise = null;
}

function normalizarNombreProveedor(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\b(s\.?r\.?l\.?|s\.?a\.?|s\.?a\.?s\.?)\b/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function hayContradiccionDiscriminante(tokensA = [], tokensB = []) {
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    for (const grupo of GRUPOS_DISCRIMINANTES_FACTURA) {
        const hitA = grupo.filter(g => setA.has(g));
        const hitB = grupo.filter(g => setB.has(g));
        if (hitA.length > 0 && hitB.length > 0) {
            const inter = hitA.some(g => hitB.includes(g));
            if (!inter) return true;
        }
    }
    return false;
}

function resolverEstadoArca(factura) {
    const hasCae = Boolean(factura && factura.cae && String(factura.cae).trim().length > 0);
    const stExtra = String(factura?.datos_extraidos?.status_arca || '').trim().toUpperCase();
    const stConc = String(factura?.status_conciliacion || '').trim().toUpperCase();
    const tipoStr = String(factura?.tipo_comprobante || '').trim().toUpperCase();
    const esDocInformalPorTipo = /REMITO|PRESUPUESTO|NO\s+V[ÁA]LIDO/.test(tipoStr);

    if (stExtra === 'CONSTATADO_ARCA_OK' || stConc === 'CONSTATADO_ARCA_OK') {
        return {
            status_arca: 'CONSTATADO_ARCA_OK',
            has_cae: hasCae,
            es_informal: false
        };
    }
    if (stExtra === 'RECHAZADO_ARCA' || stConc === 'RECHAZADO_ARCA') {
        return {
            status_arca: 'RECHAZADO_ARCA',
            has_cae: hasCae,
            es_informal: !hasCae
        };
    }
    if (hasCae && !esDocInformalPorTipo) {
        return {
            status_arca: 'CON_CAE',
            has_cae: true,
            es_informal: false
        };
    }
    return {
        status_arca: 'INFORMAL_SIN_CAE',
        has_cae: false,
        es_informal: true
    };
}

/**
 * Motor determinista de resolución de alícuotas de IVA por línea de factura en memoria.
 * Jamás inventa 21% ante facturas informales o mixtas irresolubles.
 */
function resolverIvasLineasFactura(factura, items = []) {
    const iva21 = Number(factura?.importe_iva_21 || 0);
    const iva105 = Number(factura?.importe_iva_105 || 0);
    const iva27 = Number(factura?.importe_iva_27 || 0);
    const arcaInfo = resolverEstadoArca(factura);
    const tipoUpper = String(factura?.tipo_comprobante || '').toUpperCase();
    const esNotaCredito = /NOTA\s+DE\s+CR[EÉ]DITO|\bNC\b/.test(tipoUpper);

    if (!Array.isArray(items) || items.length === 0) return [];

    if (arcaInfo.es_informal && iva21 <= 0 && iva105 <= 0 && iva27 <= 0) {
        return items.map(() => ({
            iva_real: 0,
            origen_iva: 'INFORMAL_SIN_IVA',
            tiene_credito_fiscal: false,
            error_cierre_iva: 0,
            es_nota_credito: esNotaCredito
        }));
    }

    const activeRates = [];
    if (iva21 > 0.01) activeRates.push(21);
    if (iva105 > 0.01) activeRates.push(10.5);
    if (iva27 > 0.01) activeRates.push(27);

    if (activeRates.length === 0) {
        return items.map(() => ({
            iva_real: 0,
            origen_iva: arcaInfo.has_cae ? 'FACTURA_SIN_IVA_DISCRIMINADO' : 'INFORMAL_SIN_IVA',
            tiene_credito_fiscal: false,
            error_cierre_iva: 0,
            es_nota_credito: esNotaCredito
        }));
    }

    if (activeRates.length === 1) {
        const singleRate = activeRates[0];
        return items.map(() => ({
            iva_real: singleRate,
            origen_iva: 'CABECERA_UNICA',
            tiene_credito_fiscal: arcaInfo.has_cae && !esNotaCredito,
            error_cierre_iva: 0,
            es_nota_credito: esNotaCredito
        }));
    }

    // Factura Mixta (múltiples alícuotas en cabecera): backtracking exacto sobre subtotales
    const N = items.length;
    if (N > 20) {
        return items.map(() => ({
            iva_real: null,
            origen_iva: 'MIXTA_REVISAR',
            tiene_credito_fiscal: arcaInfo.has_cae && !esNotaCredito,
            error_cierre_iva: null,
            es_nota_credito: esNotaCredito
        }));
    }

    const subs = items.map(it => Math.max(0, Number(it?.subtotal || 0)));
    const sumSubs = subs.reduce((a, b) => a + b, 0);
    const neto = Number(factura?.importe_neto_gravado || 0);
    const scale = (sumSubs > 0 && neto > 0 && Math.abs(sumSubs - neto) / neto > 0.02)
        ? (neto / sumSubs)
        : 1;

    const scaledSubs = subs.map(s => s * scale);
    const ordenIdx = scaledSubs
        .map((v, i) => ({ v, i }))
        .sort((a, b) => b.v - a.v)
        .map(x => x.i);

    const remaining = new Array(N + 1).fill(0);
    for (let k = N - 1; k >= 0; k--) {
        remaining[k] = remaining[k + 1] + scaledSubs[ordenIdx[k]];
    }

    const TOL_PRUNE = 25;
    let calls = 0;
    let bestErr = Infinity;
    let bestAssign = null;
    const current = new Array(N).fill(0);

    function dfs(k, s21, s105, s27) {
        calls++;
        if (calls > 50000) return;

        if (s21 * 0.21 > iva21 + TOL_PRUNE) return;
        if (s105 * 0.105 > iva105 + TOL_PRUNE) return;
        if (s27 * 0.27 > iva27 + TOL_PRUNE) return;

        const rem = remaining[k];
        if (iva21 > 0 && (s21 + rem) * 0.21 < iva21 - TOL_PRUNE) return;
        if (iva105 > 0 && (s105 + rem) * 0.105 < iva105 - TOL_PRUNE) return;
        if (iva27 > 0 && (s27 + rem) * 0.27 < iva27 - TOL_PRUNE) return;

        if (k === N) {
            const err = Math.abs(s21 * 0.21 - iva21) + Math.abs(s105 * 0.105 - iva105) + Math.abs(s27 * 0.27 - iva27);
            if (err < bestErr) {
                bestErr = err;
                bestAssign = [...current];
            }
            return;
        }

        const origIdx = ordenIdx[k];
        const sub = scaledSubs[origIdx];
        if (iva21 > 0.01) {
            current[origIdx] = 21;
            dfs(k + 1, s21 + sub, s105, s27);
        }
        if (iva105 > 0.01) {
            current[origIdx] = 10.5;
            dfs(k + 1, s21, s105 + sub, s27);
        }
        if (iva27 > 0.01) {
            current[origIdx] = 27;
            dfs(k + 1, s21, s105, s27 + sub);
        }
        current[origIdx] = 0;
        dfs(k + 1, s21, s105, s27);
    }

    dfs(0, 0, 0, 0);

    if (bestAssign && bestErr < 25) {
        return bestAssign.map(rate => ({
            iva_real: rate,
            origen_iva: 'MIXTA_RESUELTA',
            tiene_credito_fiscal: arcaInfo.has_cae && rate > 0 && !esNotaCredito,
            error_cierre_iva: Number(bestErr.toFixed(2)),
            es_nota_credito: esNotaCredito
        }));
    }

    return items.map(() => ({
        iva_real: null,
        origen_iva: 'MIXTA_REVISAR',
        tiene_credito_fiscal: arcaInfo.has_cae && !esNotaCredito,
        error_cierre_iva: Number.isFinite(bestErr) ? Number(bestErr.toFixed(2)) : null,
        es_nota_credito: esNotaCredito
    }));
}

/**
 * Extrae peso del bulto en kg evitando falsos positivos con calibres (25/27 X 10 KG)
 * o grados (W4x22,68kg).
 */
function inferirPesoBultoKg(desc = '', item = {}, pedItem = null) {
    if (pedItem && Number(pedItem.cant_valor) > 0 && /kilo|kg/i.test(String(pedItem.unidad_ref || ''))) {
        const cantBultPed = Number(pedItem.cant_bult || 1);
        const wPed = cantBultPed > 0 ? Number(pedItem.cant_valor) : Number(pedItem.cant_valor);
        if (wPed > 0) return wPed;
    }

    const txt = `${desc || ''} ${pedItem?.producto_descripcion || ''}`
        .replace(/(\d+)\s*\/\s*\d+/g, ' '); // Quitar calibres tipo 25/27 o 30/32 antes de buscar packs

    // Pack real tipo "CUM 10X1kg" o "2 x 5 kg" (exige límite no alfabético o prefijo CUM/CAJA, nunca W4x22.68)
    const packMatch = txt.match(/(?:^|[\s(]|CUM)(\d{1,2})\s*[xX*]\s*(\d+(?:[.,]\d+)?)\s*k(?:g|ilo)s?\b/i);
    if (packMatch) {
        const n1 = parseFloat(packMatch[1]);
        const n2 = parseFloat(packMatch[2].replace(',', '.'));
        if (n1 > 0 && n2 > 0) return n1 * n2;
    }

    const xKgMatch = txt.match(/[xX*]\s*(\d+(?:[.,]\d+)?)\s*k(?:g|ilo)s?\b/i);
    if (xKgMatch) {
        const w = parseFloat(xKgMatch[1].replace(',', '.'));
        if (w > 0) return w;
    }

    const plainKgMatch = txt.match(/\b(\d+(?:[.,]\d+)?)\s*k(?:g|ilo)s?\b/i);
    if (plainKgMatch) {
        const w = parseFloat(plainKgMatch[1].replace(',', '.'));
        if (w > 0) return w;
    }

    const fac = Number(item?.factor_conversion || 0);
    if (fac > 0) return fac;

    return 1;
}

/**
 * Calcula costo neto real/kg (normalizado por peso de bulto y bonificación),
 * flete Landed/kg, IVA real y costo de reposición efectivo.
 */
function normalizarCostoNetoLinea(factura, item, pedItem, recItem, ivaInfo, fleteTotalRecepItem = 0, discScaleFactura = 1) {
    const pesoBultoKg = inferirPesoBultoKg(item?.descripcion || '', item, pedItem);
    const cant = Number(item?.cantidad || 0);
    const fac = Number(item?.factor_conversion || 1);
    const pu = Number(item?.precio_unitario || 0);
    const sub = Number(item?.subtotal || 0);

    let costoNetoKg = 0;
    let modoCalculoCosto = 'DIRECTO_KG';

    if (cant > 0 && fac > 1 && Math.abs(sub - (cant * fac * pu)) <= Math.max(50, sub * 0.03)) {
        costoNetoKg = pu * discScaleFactura;
        modoCalculoCosto = 'PU_POR_KG_CON_FACTOR';
    } else if (cant > 0 && pesoBultoKg > 1 && Math.abs(sub - (cant * pu)) <= Math.max(50, sub * 0.03)) {
        const recCostoNum = Number(recItem?.costo_unitario || 0);
        const ratioBultoKg = pu / pesoBultoKg;
        const coincideRecConDivision = recCostoNum > 0 && Math.abs(ratioBultoKg - recCostoNum) < Math.abs(pu - recCostoNum);
        const coincideCantConKg = Math.abs(cant - pesoBultoKg) < 0.01 || (cant >= pesoBultoKg * 0.9 && (cant % pesoBultoKg < 0.01));
        const parecePrecioBulto = !coincideCantConKg && (coincideRecConDivision || pu > 24000 || (pesoBultoKg >= 5 && ratioBultoKg >= 800 && pu > pesoBultoKg * 800));

        if (parecePrecioBulto) {
            costoNetoKg = ratioBultoKg * discScaleFactura;
            modoCalculoCosto = `PU_POR_BULTO_${pesoBultoKg}KG`;
        } else {
            costoNetoKg = pu * discScaleFactura;
            modoCalculoCosto = 'PU_POR_KG_CANT_EN_KG';
        }
    } else if (Number(recItem?.costo_unitario || 0) > 0) {
        costoNetoKg = Number(recItem.costo_unitario);
        modoCalculoCosto = 'RECEPCION_UNITARIO';
    } else if (sub > 0 && cant > 0 && fac > 0) {
        costoNetoKg = (sub / (cant * fac)) * discScaleFactura;
        modoCalculoCosto = 'SUBTOTAL_PRORRATEADO';
    } else {
        costoNetoKg = pu * discScaleFactura;
    }

    const bonificacionPorcentaje = Number(factura?.datos_extraidos?.bonificacion_porcentaje || 0);
    const descuentoGlobalAplicado = Number(factura?.datos_extraidos?.descuento_global_aplicado || 0);

    let precioBrutoSinBonifKg = null;
    if (bonificacionPorcentaje > 0 && bonificacionPorcentaje < 90 && costoNetoKg > 0) {
        precioBrutoSinBonifKg = Number((costoNetoKg / (1 - (bonificacionPorcentaje / 100))).toFixed(2));
    } else if (Number(item?.precio_unitario_original || 0) > 0 && Number(item?.precio_unitario_original) > pu) {
        const ratio = Number(item.precio_unitario_original) / (pu || 1);
        precioBrutoSinBonifKg = Number((costoNetoKg * ratio).toFixed(2));
    }

    let fleteUnitarioKg = 0;
    if (fleteTotalRecepItem > 0 && recItem) {
        const cantRec = Number(recItem.cantidad_recibida || 0);
        const kgRecibidos = cantRec > 0 ? (cantRec * (pesoBultoKg > 0 ? pesoBultoKg : 1)) : 0;
        if (kgRecibidos > 0) {
            fleteUnitarioKg = Number((fleteTotalRecepItem / kgRecibidos).toFixed(2));
        }
    }

    const costoNetoKgRedondeado = Number(costoNetoKg.toFixed(2));
    const costoNetoLandedKg = Number((costoNetoKgRedondeado + fleteUnitarioKg).toFixed(2));
    const ivaReal = ivaInfo?.iva_real;
    const costoConIvaKg = (ivaReal !== null && ivaReal !== undefined)
        ? Number((costoNetoLandedKg * (1 + (ivaReal / 100))).toFixed(2))
        : null;

    const etiquetaFiscalCosto = ivaInfo?.tiene_credito_fiscal
        ? 'Neto c/ Crédito Fiscal (Factura A)'
        : (ivaReal === 0 ? 'Efectivo s/ Crédito Fiscal (Informal 0%)' : 'Mixta a revisar');

    return {
        peso_bulto_kg: pesoBultoKg,
        costo_neto_kg: costoNetoKgRedondeado,
        precio_bruto_sin_bonif_kg: precioBrutoSinBonifKg,
        bonificacion_porcentaje: bonificacionPorcentaje,
        descuento_global_aplicado: descuentoGlobalAplicado,
        flete_unitario_kg: fleteUnitarioKg,
        costo_neto_landed_kg: costoNetoLandedKg,
        costo_con_iva_kg: costoConIvaKg,
        costo_reposicion_efectivo_kg: costoNetoLandedKg,
        etiqueta_fiscal_costo: etiquetaFiscalCosto,
        modo_calculo_costo: modoCalculoCosto
    };
}

async function fetchPaginatedSupabase(pathWithQuery, headers, maxRows = 1500) {
    const pageSize = 500;
    let offset = 0;
    let all = [];
    const sep = pathWithQuery.includes('?') ? '&' : '?';

    while (all.length < maxRows) {
        const url = `${SUPABASE_BASE_URL}${pathWithQuery}${sep}limit=${pageSize}&offset=${offset}`;
        const resp = await supabaseFetch(url, { headers }, 1, 300, 8000);
        const rows = await resp.json();
        if (!Array.isArray(rows) || rows.length === 0) break;
        all = all.concat(rows);
        if (rows.length < pageSize) break;
        offset += pageSize;
    }
    return all;
}

/**
 * Consulta 100% SOLO LECTURA (GET) en Motorhome: facturas_raw + recepciones_fisicas_items + costos_adicionales_distribucion.
 * Normaliza cada línea facturada con su alícuota de IVA real, estado ARCA, costo neto/kg y flete Landed.
 */
async function obtenerDatasetFacturasMotorhome(options = {}) {
    const forzarRefresco = Boolean(options.forzarRefresco);
    const nowMs = Date.now();

    if (!forzarRefresco && cacheDataset && (nowMs - cacheTimestamp) < CACHE_TTL_MS) {
        return cacheDataset;
    }
    if (!forzarRefresco && inFlightPromise) {
        return inFlightPromise;
    }

    const run = async () => {
        const key = (process.env.SUPABASE_SERVICE_KEY || '').trim();
        if (!key) {
            return {
                ok: false,
                authError: true,
                statusCode: 500,
                errorCode: 'SUPABASE_KEY_MISSING',
                mensaje: 'Falta configurar SUPABASE_SERVICE_KEY en el .env raíz.',
                lineas: [],
                byRecepcionItemId: new Map()
            };
        }

        const headers = { apikey: key, Authorization: `Bearer ${key}` };

        try {
            const [facturasRaw, recItemsRaw, costosAdicRaw] = await Promise.all([
                fetchPaginatedSupabase(
                    '/facturas_raw?select=id,proveedor_id,archivo_nombre,status,cuit_emisor,punto_venta,numero_comprobante,tipo_comprobante,fecha_emision,cae,importe_neto_gravado,importe_iva_21,importe_iva_105,importe_iva_27,percepciones_iibb,percepciones_iva,conceptos_no_gravados,importe_total,pedido_b2b_id,status_conciliacion,articulos,datos_extraidos,match_report,created_at,proveedores(id,nombre,cuit)&order=fecha_emision.desc.nullslast',
                    headers
                ),
                fetchPaginatedSupabase(
                    '/recepciones_fisicas_items?select=id,recepcion_id,pedido_item_id,cantidad_recibida,costo_unitario,iva_porcentaje,factor_conversion,recepciones_fisicas_cabecera(id,fecha_recepcion,numero_remito,pedido_id,estado,estado_conciliacion),pedidos_b2b_items(id,producto_codigo,producto_descripcion,unidad_ref,valor_unitario_ref,cant_bult,cant_valor)&order=created_at.desc',
                    headers
                ),
                fetchPaginatedSupabase(
                    '/costos_adicionales_distribucion?select=id,factura_id,recepcion_item_id,tipo_costo,monto_adicional_asignado,metodo_distribucion,created_at',
                    headers
                )
            ]);

            const fletePorRecepItem = new Map();
            for (const c of costosAdicRaw) {
                if (String(c.tipo_costo || '').toUpperCase() === 'FLETE' && c.recepcion_item_id) {
                    const prev = fletePorRecepItem.get(c.recepcion_item_id) || 0;
                    fletePorRecepItem.set(c.recepcion_item_id, prev + Number(c.monto_adicional_asignado || 0));
                }
            }

            const recByPedidoItemId = new Map();
            const recByRecepcionId = new Map();
            const recByPedidoId = new Map();

            for (const ri of recItemsRaw) {
                if (ri.pedido_item_id) {
                    if (!recByPedidoItemId.has(ri.pedido_item_id)) recByPedidoItemId.set(ri.pedido_item_id, []);
                    recByPedidoItemId.get(ri.pedido_item_id).push(ri);
                }
                if (ri.recepcion_id) {
                    if (!recByRecepcionId.has(ri.recepcion_id)) recByRecepcionId.set(ri.recepcion_id, []);
                    recByRecepcionId.get(ri.recepcion_id).push(ri);
                }
                const pedId = ri.recepciones_fisicas_cabecera?.pedido_id;
                if (pedId) {
                    if (!recByPedidoId.has(pedId)) recByPedidoId.set(pedId, []);
                    recByPedidoId.get(pedId).push(ri);
                }
            }

            const lineas = [];
            const byRecepcionItemId = new Map();

            for (const f of facturasRaw) {
                const arts = Array.isArray(f.articulos) ? f.articulos : [];
                if (arts.length === 0) continue;

                const mr = Array.isArray(f.match_report) ? f.match_report : [];
                const arcaInfo = resolverEstadoArca(f);
                const ivasResueltos = resolverIvasLineasFactura(f, arts);
                const sumSubs = arts.reduce((s, a) => s + Number(a?.subtotal || 0), 0);
                const netoCab = Number(f.importe_neto_gravado || 0);
                const discScaleFactura = (sumSubs > 0 && netoCab > 0 && Math.abs(sumSubs - netoCab) / netoCab > 0.02)
                    ? (netoCab / sumSubs)
                    : 1;

                const metaRecepIds = new Set();
                for (const r of mr) {
                    if (Array.isArray(r?._meta_recepcionesIds)) {
                        for (const rid of r._meta_recepcionesIds) metaRecepIds.add(rid);
                    }
                }

                const recPoolFactura = [];
                for (const rid of metaRecepIds) {
                    const arr = recByRecepcionId.get(rid) || [];
                    recPoolFactura.push(...arr);
                }
                if (recPoolFactura.length === 0 && f.pedido_b2b_id) {
                    const arr = recByPedidoId.get(f.pedido_b2b_id) || [];
                    recPoolFactura.push(...arr);
                }

                const provNombre = f.proveedores?.nombre || 'Proveedor';
                const provNorm = normalizarNombreProveedor(provNombre);
                const nroFmt = f.numero_comprobante
                    ? `${String(f.punto_venta || '').padStart(4, '0')}-${String(f.numero_comprobante).padStart(8, '0')}`
                    : (f.archivo_nombre || String(f.id).slice(0, 8));
                const fechaRef = f.fecha_emision || (f.created_at ? String(f.created_at).slice(0, 10) : null);

                arts.forEach((artItem, idx) => {
                    const ivaInfo = ivasResueltos[idx] || {
                        iva_real: null,
                        origen_iva: 'MIXTA_REVISAR',
                        tiene_credito_fiscal: arcaInfo.has_cae,
                        error_cierre_iva: null,
                        es_nota_credito: false
                    };

                    // Buscar fila correspondiente en match_report
                    let mrRow = mr.find(r =>
                        r?.factura &&
                        (
                            (String(r.factura.descripcion || '').trim() === String(artItem.descripcion || '').trim() &&
                             Number(r.factura.subtotal || 0) === Number(artItem.subtotal || 0)) ||
                            (artItem.codigo && String(r.factura.codigo || '').trim() === String(artItem.codigo).trim())
                        )
                    );
                    if (!mrRow && mr[idx] && mr[idx].factura) {
                        mrRow = mr[idx];
                    }

                    let pedItem = mrRow?.pedido || null;
                    let recItem = null;
                    if (pedItem?.id && recByPedidoItemId.has(pedItem.id)) {
                        const candidates = recByPedidoItemId.get(pedItem.id);
                        recItem = candidates.find(c => metaRecepIds.size === 0 || metaRecepIds.has(c.recepcion_id)) || candidates[0];
                    }

                    // Fallback si match_report no tiene pedido.id pero hay recepciones en la factura (ej. Bavosi/Villares conciliado)
                    if (!recItem && recPoolFactura.length > 0) {
                        const codArtLower = String(artItem.codigo || '').trim().toLowerCase();
                        const tokensArt = extraerTokensSignificativos(artItem.descripcion || '');
                        if (codArtLower && !PESO_MAP_CONVERSION_IGNORE.has(codArtLower)) {
                            recItem = recPoolFactura.find(ri => String(ri.pedidos_b2b_items?.producto_codigo || '').trim().toLowerCase() === codArtLower) || null;
                        }
                        if (!recItem && tokensArt.length > 0) {
                            let bestRec = null, bestSc = 0;
                            for (const ri of recPoolFactura) {
                                const pDesc = ri.pedidos_b2b_items?.producto_descripcion || '';
                                const pToks = extraerTokensSignificativos(pDesc);
                                if (pToks.length === 0 || hayContradiccionDiscriminante(tokensArt, pToks)) continue;
                                const inter = tokensArt.filter(t => pToks.includes(t)).length;
                                const sc = inter / Math.max(1, Math.min(tokensArt.length, pToks.length));
                                if (sc >= 0.5 && sc > bestSc) {
                                    bestSc = sc;
                                    bestRec = ri;
                                }
                            }
                            recItem = bestRec;
                        }
                        if (recItem && !pedItem) {
                            pedItem = recItem.pedidos_b2b_items || null;
                        }
                    }

                    const fleteTotal = recItem ? (fletePorRecepItem.get(recItem.id) || 0) : 0;
                    const costos = normalizarCostoNetoLinea(f, artItem, pedItem, recItem, ivaInfo, fleteTotal, discScaleFactura);

                    const descFactura = String(artItem.descripcion || pedItem?.producto_descripcion || artItem.codigo || 'Ítem sin descripción').trim();
                    const codFactura = String(artItem.codigo || pedItem?.producto_codigo || '').trim();
                    const descNorm = normalizarTextoToken(descFactura);
                    const tokensLinea = extraerTokensSignificativos(`${descFactura} ${pedItem?.producto_descripcion || ''}`);

                    const lineaObj = {
                        linea_uid: `${f.id}::${idx}`,
                        factura_id: f.id,
                        linea_index: idx,
                        fecha_emision: fechaRef,
                        proveedor_id: f.proveedor_id,
                        proveedor_nombre: provNombre,
                        proveedor_norm: provNorm,
                        cuit_emisor: f.cuit_emisor || f.proveedores?.cuit || '',
                        tipo_comprobante: f.tipo_comprobante || 'Comprobante',
                        numero_comprobante_fmt: nroFmt,
                        status_factura: f.status,
                        status_conciliacion: f.status_conciliacion || 'PENDIENTE_MATCH',
                        status_arca: arcaInfo.status_arca,
                        has_cae: arcaInfo.has_cae,
                        es_informal: arcaInfo.es_informal,
                        es_nota_credito: ivaInfo.es_nota_credito,
                        iva_real: ivaInfo.iva_real,
                        origen_iva: ivaInfo.origen_iva,
                        tiene_credito_fiscal: ivaInfo.tiene_credito_fiscal,
                        error_cierre_iva: ivaInfo.error_cierre_iva,
                        codigo_factura: codFactura,
                        descripcion_factura: descFactura,
                        descripcion_factura_norm: descNorm,
                        tokens_linea: tokensLinea,
                        pedido_codigo: String(pedItem?.producto_codigo || '').trim(),
                        pedido_descripcion: String(pedItem?.producto_descripcion || '').trim(),
                        cantidad_facturada: Number(artItem.cantidad || 0),
                        subtotal_neto: Number(artItem.subtotal || 0),
                        recepcion_item_id: recItem?.id || null,
                        recepcion_id: recItem?.recepcion_id || null,
                        numero_remito: recItem?.recepciones_fisicas_cabecera?.numero_remito || null,
                        recepcion_costo_unitario: recItem ? Number(recItem.costo_unitario || 0) : null,
                        recepcion_iva_guardado: recItem ? Number(recItem.iva_porcentaje) : null,
                        ...costos
                    };

                    lineas.push(lineaObj);
                    if (recItem?.id) {
                        const prev = byRecepcionItemId.get(recItem.id);
                        if (!prev || (!prev.has_cae && lineaObj.has_cae) || (prev.es_nota_credito && !lineaObj.es_nota_credito)) {
                            byRecepcionItemId.set(recItem.id, lineaObj);
                        }
                    }
                });
            }

            lineas.sort((a, b) => new Date(b.fecha_emision || 0) - new Date(a.fecha_emision || 0));

            const result = {
                ok: true,
                authError: false,
                statusCode: 200,
                mensaje: null,
                fetched_at: new Date().toISOString(),
                total_facturas: facturasRaw.length,
                total_lineas: lineas.length,
                lineas,
                byRecepcionItemId
            };

            cacheDataset = result;
            cacheTimestamp = Date.now();
            return result;
        } catch (err) {
            const isAuth = err.code === 'SUPABASE_AUTH_ERROR' || err.statusCode === 401 || err.statusCode === 403;
            if (isAuth) {
                invalidarCacheFacturasProveedores();
                return {
                    ok: false,
                    authError: true,
                    statusCode: err.statusCode || 401,
                    errorCode: 'SUPABASE_AUTH_ERROR',
                    mensaje: `Supabase Proveedores rechazó SUPABASE_SERVICE_KEY (HTTP ${err.statusCode || 401}). Verificá el .env raíz.`,
                    lineas: [],
                    byRecepcionItemId: new Map()
                };
            }
            return {
                ok: false,
                authError: false,
                statusCode: err.statusCode || 503,
                errorCode: 'SUPABASE_NETWORK_ERROR',
                mensaje: err.message || 'No se pudo consultar facturas reales en Supabase Motorhome.',
                lineas: [],
                byRecepcionItemId: new Map()
            };
        }
    };

    inFlightPromise = run().finally(() => {
        inFlightPromise = null;
    });
    return inFlightPromise;
}

/**
 * Enriquece los lotes de depósito (Capa 1) con su comprobante real de `facturas_raw`.
 */
function enriquecerLotesConFacturaFiscal(lotesDeposito = [], dataset = null) {
    if (!Array.isArray(lotesDeposito)) return [];
    const byRecItem = dataset?.byRecepcionItemId;
    if (!byRecItem || !(byRecItem instanceof Map)) return lotesDeposito;

    return lotesDeposito.map(lote => {
        const uuid = String(lote?.lote_id_supabase || '').trim();
        const f = uuid ? byRecItem.get(uuid) : null;
        if (!f) {
            return { ...lote, factura_fiscal: null };
        }
        const costoLoteKg = Number(lote.costo_kilo_al_momento || lote.costo_kilo_calculado || 0);
        const diffVsLoteKg = costoLoteKg > 0
            ? Number((f.costo_neto_landed_kg - costoLoteKg).toFixed(2))
            : null;
        const diffVsLotePct = (costoLoteKg > 0 && diffVsLoteKg !== null)
            ? Number(((diffVsLoteKg / costoLoteKg) * 100).toFixed(2))
            : null;

        return {
            ...lote,
            factura_fiscal: {
                factura_id: f.factura_id,
                fecha_emision: f.fecha_emision,
                proveedor_nombre: f.proveedor_nombre,
                tipo_comprobante: f.tipo_comprobante,
                numero_comprobante_fmt: f.numero_comprobante_fmt,
                has_cae: f.has_cae,
                es_informal: f.es_informal,
                es_nota_credito: f.es_nota_credito,
                status_arca: f.status_arca,
                status_conciliacion: f.status_conciliacion,
                iva_real: f.iva_real,
                origen_iva: f.origen_iva,
                tiene_credito_fiscal: f.tiene_credito_fiscal,
                costo_neto_kg: f.costo_neto_kg,
                flete_unitario_kg: f.flete_unitario_kg,
                costo_neto_landed_kg: f.costo_neto_landed_kg,
                bonificacion_porcentaje: f.bonificacion_porcentaje,
                diff_vs_lote_kg: diffVsLoteKg,
                diff_vs_lote_pct: diffVsLotePct
            }
        };
    });
}

/**
 * Carga en memoria todas las relaciones locales de LAMDA (ingredientes, recetas mono-ingrediente,
 * lotes vinculados, conciliaciones históricas y equivalencias manuales) en 4 queries livianas.
 */
async function cargarMapaRelacionalLocal(pool) {
    await asegurarEsquemaFacturaSkuEquivalencias(pool);

    const [artRes, ingRelRes, lotesRes, concRes, equivRes] = await Promise.all([
        pool.query(`
            SELECT ba.articulo_id, COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.descripcion) AS descripcion,
                   ba.costo_base, ba.kilos_unidad, ba.porcentaje_iva, ba.familia_id,
                   bf.nombre AS familia_nombre, ba.pack_hijo_codigo
            FROM public.bunker_articulos ba
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
        `),
        pool.query(`
            WITH rec_mono AS (
                SELECT r.articulo_numero AS sku,
                       MIN(ri.ingrediente_id) AS ingrediente_id,
                       COUNT(DISTINCT ri.ingrediente_id) AS cnt_ing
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
                   i.costo_patron,
                   i.articulo_vinculado_numero AS sku_primario,
                   iba.bunker_articulo_id AS sku_junction,
                   rm.sku AS sku_receta_mono
            FROM public.ingredientes i
            LEFT JOIN public.ingrediente_bunker_articulos iba ON iba.ingrediente_id = i.id
            LEFT JOIN rec_mono rm ON rm.ingrediente_id = i.id
        `),
        pool.query(`
            SELECT d.destino_id, v.lote_id_supabase, v.proveedor_nombre, v.producto_codigo,
                   v.articulo_descripcion, v.fecha_vinculacion
            FROM public.bunker_lotes_destinos d
            JOIN public.bunker_lotes_vinculos v ON v.id = d.vinculo_id
            WHERE v.lote_id_supabase IS NOT NULL
        `),
        pool.query(`
            SELECT DISTINCT ON (UPPER(BTRIM(COALESCE(articulo_id, ''))), COALESCE(ingrediente_id, 0), LOWER(BTRIM(COALESCE(proveedor_nombre, ''))), LOWER(BTRIM(COALESCE(codigo_proveedor, ''))))
                   articulo_id, ingrediente_id, proveedor_nombre, codigo_proveedor, descripcion_proveedor
            FROM public.bunker_conciliacion_articulos
            WHERE COALESCE(BTRIM(codigo_proveedor), '') <> '' AND codigo_proveedor <> 'N/D'
            ORDER BY UPPER(BTRIM(COALESCE(articulo_id, ''))), COALESCE(ingrediente_id, 0), LOWER(BTRIM(COALESCE(proveedor_nombre, ''))), LOWER(BTRIM(COALESCE(codigo_proveedor, ''))), fecha_conciliacion DESC NULLS LAST
        `),
        pool.query(`
            SELECT id, proveedor_nombre, codigo_factura, descripcion_factura_norm,
                   descripcion_factura_original, articulo_id, ingrediente_id, usuario_id, updated_at
            FROM public.bunker_factura_sku_equivalencias
            ORDER BY updated_at DESC, id DESC
        `)
    ]);

    const artByUpper = new Map();
    for (const a of artRes.rows) {
        const up = String(a.articulo_id || '').trim().toUpperCase();
        if (up) artByUpper.set(up, a);
    }

    const ingsBySkuUpper = new Map();
    const skusByIngId = new Map();
    const ingInfoById = new Map();

    const addLink = (skuRaw, ingId) => {
        const skuUp = String(skuRaw || '').trim().toUpperCase();
        if (!skuUp || !Number.isFinite(ingId)) return;
        if (!ingsBySkuUpper.has(skuUp)) ingsBySkuUpper.set(skuUp, new Set());
        ingsBySkuUpper.get(skuUp).add(ingId);
        if (!skusByIngId.has(ingId)) skusByIngId.set(ingId, new Set());
        skusByIngId.get(ingId).add(skuUp);
    };

    for (const r of ingRelRes.rows) {
        const ingId = Number(r.ingrediente_id);
        if (!ingInfoById.has(ingId)) {
            ingInfoById.set(ingId, {
                ingrediente_id: ingId,
                nombre: r.ingrediente_nombre,
                costo_patron: Number(r.costo_patron || 0),
                sku_primario: r.sku_primario ? String(r.sku_primario).trim() : null
            });
        }
        addLink(r.sku_primario, ingId);
        addLink(r.sku_junction, ingId);
        addLink(r.sku_receta_mono, ingId);
    }

    // Propagar herencia de ingredientes hacia packs (pack_hijo_codigo) de forma iterativa (packs anidados)
    for (let pass = 0; pass < 3; pass++) {
        let addedAny = false;
        for (const [up, art] of artByUpper.entries()) {
            const hijoRaw = art.pack_hijo_codigo ? String(art.pack_hijo_codigo).trim().toUpperCase() : '';
            if (!hijoRaw || hijoRaw === up) continue;
            const hijoIngs = ingsBySkuUpper.get(hijoRaw);
            if (!hijoIngs || hijoIngs.size === 0) continue;
            for (const iid of hijoIngs) {
                if (!ingsBySkuUpper.has(up) || !ingsBySkuUpper.get(up).has(iid)) {
                    addLink(up, iid);
                    addedAny = true;
                }
            }
        }
        if (!addedAny) break;
    }

    const uuidsByDestUpper = new Map();
    const provCodByDestUpper = new Map();

    for (const l of lotesRes.rows) {
        const destUp = String(l.destino_id || '').trim().toUpperCase();
        if (!destUp) continue;
        if (!uuidsByDestUpper.has(destUp)) uuidsByDestUpper.set(destUp, new Set());
        uuidsByDestUpper.get(destUp).add(String(l.lote_id_supabase).trim());

        const pNorm = normalizarNombreProveedor(l.proveedor_nombre);
        const codLow = String(l.producto_codigo || '').trim().toLowerCase();
        if (pNorm && codLow && !PESO_MAP_CONVERSION_IGNORE.has(codLow)) {
            if (!provCodByDestUpper.has(destUp)) provCodByDestUpper.set(destUp, new Set());
            provCodByDestUpper.get(destUp).add(`${pNorm}|${codLow}`);
        }
    }

    for (const c of concRes.rows) {
        const pNorm = normalizarNombreProveedor(c.proveedor_nombre);
        const codLow = String(c.codigo_proveedor || '').trim().toLowerCase();
        if (!pNorm || !codLow || PESO_MAP_CONVERSION_IGNORE.has(codLow)) continue;
        const keyPC = `${pNorm}|${codLow}`;
        if (c.articulo_id) {
            const up = String(c.articulo_id).trim().toUpperCase();
            if (!provCodByDestUpper.has(up)) provCodByDestUpper.set(up, new Set());
            provCodByDestUpper.get(up).add(keyPC);
        }
        if (c.ingrediente_id) {
            const ingKey = String(c.ingrediente_id).trim();
            if (!provCodByDestUpper.has(ingKey)) provCodByDestUpper.set(ingKey, new Set());
            provCodByDestUpper.get(ingKey).add(keyPC);
        }
    }

    const equivsByArtUpper = new Map();
    const equivsByIngId = new Map();
    for (const eq of equivRes.rows) {
        const up = String(eq.articulo_id || '').trim().toUpperCase();
        if (up) {
            if (!equivsByArtUpper.has(up)) equivsByArtUpper.set(up, []);
            equivsByArtUpper.get(up).push(eq);
        }
        if (eq.ingrediente_id) {
            const iid = Number(eq.ingrediente_id);
            if (!equivsByIngId.has(iid)) equivsByIngId.set(iid, []);
            equivsByIngId.get(iid).push(eq);
        }
    }

    return {
        artByUpper,
        ingsBySkuUpper,
        skusByIngId,
        ingInfoById,
        uuidsByDestUpper,
        provCodByDestUpper,
        equivsByArtUpper,
        equivsByIngId
    };
}

/**
 * Resuelve hermanos comerciales del mismo ingrediente (excluido el artículo actual y puentes internos).
 */
function obtenerHermanosMismoIngrediente(mapa, skuTargetUpper, ingIds = []) {
    const vistos = new Set([skuTargetUpper]);
    const hermanos = [];
    for (const iid of ingIds) {
        const skuSet = mapa.skusByIngId.get(iid);
        if (!skuSet) continue;
        for (const hUp of skuSet) {
            if (vistos.has(hUp)) continue;
            vistos.add(hUp);
            const art = mapa.artByUpper.get(hUp);
            if (!art) continue;
            const famNom = String(art.familia_nombre || '').toLowerCase();
            if (famNom === 'produccion' || hUp.startsWith('PROD')) continue;
            const k = Number(art.kilos_unidad || 1);
            const cBase = Number(art.costo_base || 0);
            hermanos.push({
                articulo_id: art.articulo_id,
                descripcion: art.descripcion,
                kilos_unidad: k,
                porcentaje_iva: (art.porcentaje_iva !== null && art.porcentaje_iva !== undefined && !isNaN(Number(art.porcentaje_iva)))
                    ? Number(art.porcentaje_iva)
                    : 21,
                costo_kilo_actual: k > 0 ? Number((cBase / k).toFixed(2)) : cBase
            });
        }
    }
    return hermanos.sort((a, b) => (b.kilos_unidad || 0) - (a.kilos_unidad || 0));
}

/**
 * Busca líneas de factura para un artículo dado aplicando los 3 niveles:
 * - Nivel 1: UUID exacto (`lote_id_supabase`), incluyendo propagación desde bulto padre del mismo ingrediente.
 * - Nivel 2: Equivalencias guardadas (`bunker_factura_sku_equivalencias`) o `(proveedor, codigo_proveedor)` de lotes/conciliaciones.
 * - Nivel 3 (opcional): Sugerencias por similitud descriptiva (requiere confirmación humana).
 */
function resolverLineasParaSku(mapa, dataset, {
    articuloId,
    artLamda = null,
    ingredientesIds = [],
    incluirNivel3 = true
}) {
    const skuUpper = String(articuloId || '').trim().toUpperCase();
    const esIngPuro = skuUpper.startsWith('ING-') || Boolean(artLamda?.es_ingrediente);
    const ingIdsSet = new Set();

    for (const x of (ingredientesIds || [])) {
        const n = parseInt(x, 10);
        if (Number.isFinite(n) && n > 0) ingIdsSet.add(n);
    }
    if (esIngPuro) {
        const n = parseInt(skuUpper.replace(/^ING-?/i, ''), 10);
        if (Number.isFinite(n) && n > 0) ingIdsSet.add(n);
    }
    if (mapa.ingsBySkuUpper.has(skuUpper)) {
        for (const n of mapa.ingsBySkuUpper.get(skuUpper)) ingIdsSet.add(n);
    }
    const ingIds = [...ingIdsSet];

    // Recolectar destinos directos y hermanos/padres relacionados al ingrediente
    const destinosPropios = new Set();
    if (!esIngPuro && skuUpper) destinosPropios.add(skuUpper);
    for (const iid of ingIds) destinosPropios.add(String(iid));

    const destinosPropagados = new Set();
    for (const iid of ingIds) {
        const skuSet = mapa.skusByIngId.get(iid);
        if (skuSet) {
            for (const sUp of skuSet) {
                if (sUp !== skuUpper) destinosPropagados.add(sUp);
            }
        }
    }

    const uuidsDirectos = new Set();
    for (const d of destinosPropios) {
        const setU = mapa.uuidsByDestUpper.get(d);
        if (setU) setU.forEach(u => uuidsDirectos.add(u));
    }

    const uuidsPropagados = new Map(); // uuid -> origenDestino
    for (const d of destinosPropagados) {
        const setU = mapa.uuidsByDestUpper.get(d);
        if (setU) {
            setU.forEach(u => {
                if (!uuidsDirectos.has(u) && !uuidsPropagados.has(u)) {
                    uuidsPropagados.set(u, d);
                }
            });
        }
    }

    const provCodDirectos = new Set();
    for (const d of [...destinosPropios, ...destinosPropagados]) {
        const setPC = mapa.provCodByDestUpper.get(d);
        if (setPC) setPC.forEach(pc => provCodDirectos.add(pc));
    }

    const equivalenciasManuales = [
        ...(mapa.equivsByArtUpper.get(skuUpper) || []),
        ...ingIds.flatMap(iid => mapa.equivsByIngId.get(iid) || [])
    ];

    const vinculados = [];
    const idsVinculados = new Set();

    for (const linea of (dataset?.lineas || [])) {
        let nivelMatch = null;
        let origenVinculo = null;
        let propagadoDesdeSku = null;
        let equivalenciaId = null;

        if (linea.recepcion_item_id && uuidsDirectos.has(linea.recepcion_item_id)) {
            nivelMatch = 'NIVEL_1_UUID';
            origenVinculo = 'UUID exacto de recepción vinculada';
        } else if (linea.recepcion_item_id && uuidsPropagados.has(linea.recepcion_item_id)) {
            nivelMatch = 'NIVEL_1_UUID';
            propagadoDesdeSku = uuidsPropagados.get(linea.recepcion_item_id);
            origenVinculo = `UUID propagado desde presentación vinculada [${propagadoDesdeSku}]`;
        } else {
            // Nivel 2a: Tabla local bunker_factura_sku_equivalencias
            const eqHit = equivalenciasManuales.find(eq => {
                if (normalizarNombreProveedor(eq.proveedor_nombre) !== linea.proveedor_norm) return false;
                const codEq = String(eq.codigo_factura || '').trim().toLowerCase();
                const descEq = String(eq.descripcion_factura_norm || '').trim();
                if (codEq && linea.codigo_factura && codEq === linea.codigo_factura.toLowerCase()) return true;
                if (descEq && descEq === linea.descripcion_factura_norm) return true;
                return false;
            });

            if (eqHit) {
                nivelMatch = 'NIVEL_2_EQUIVALENCIA';
                equivalenciaId = eqHit.id;
                origenVinculo = eqHit.articulo_id.toUpperCase() === skuUpper
                    ? 'Equivalencia manual confirmada en LAMDA'
                    : `Equivalencia manual heredada desde [${eqHit.articulo_id}]`;
            } else {
                // Nivel 2b: Proveedor + Código SKU proveedor de lotes/conciliaciones históricas
                const codF = String(linea.codigo_factura || '').trim().toLowerCase();
                const codP = String(linea.pedido_codigo || '').trim().toLowerCase();
                const keyF = (codF && !PESO_MAP_CONVERSION_IGNORE.has(codF)) ? `${linea.proveedor_norm}|${codF}` : null;
                const keyP = (codP && !PESO_MAP_CONVERSION_IGNORE.has(codP)) ? `${linea.proveedor_norm}|${codP}` : null;
                if ((keyF && provCodDirectos.has(keyF)) || (keyP && provCodDirectos.has(keyP))) {
                    nivelMatch = 'NIVEL_2_EQUIVALENCIA';
                    origenVinculo = `Código proveedor [${codF || codP}] conciliado previamente`;
                }
            }
        }

        if (nivelMatch) {
            idsVinculados.add(linea.linea_uid);
            vinculados.push({
                ...linea,
                nivel_match: nivelMatch,
                origen_vinculo: origenVinculo,
                propagado_desde_sku: propagadoDesdeSku,
                equivalencia_id: equivalenciaId,
                requiere_confirmacion_vinculo: false
            });
        }
    }

    let sugerencias = [];
    if (incluirNivel3) {
        const descObjetivo = artLamda?.descripcion_generada || artLamda?.descripcion || '';
        const nombresIng = ingIds.map(id => mapa.ingInfoById.get(id)?.nombre || '').filter(Boolean);
        const tokensTarget = extraerTokensSignificativos(`${descObjetivo} ${nombresIng.join(' ')}`);

        if (tokensTarget.length > 0) {
            const targetSet = new Set(tokensTarget);
            const candidatas = [];
            for (const linea of (dataset?.lineas || [])) {
                if (idsVinculados.has(linea.linea_uid)) continue;
                if (linea.tokens_linea.length === 0) continue;
                if (hayContradiccionDiscriminante(tokensTarget, linea.tokens_linea)) continue;

                const inter = linea.tokens_linea.filter(t => targetSet.has(t));
                if (inter.length === 0) continue;
                if (tokensTarget.length >= 2 && inter.length < 2) continue;

                const unionSize = new Set([...tokensTarget, ...linea.tokens_linea]).size;
                const score = inter.length / Math.max(1, Math.min(tokensTarget.length, linea.tokens_linea.length));
                const jaccard = inter.length / Math.max(1, unionSize);

                if (score >= 0.55) {
                    candidatas.push({
                        ...linea,
                        nivel_match: 'NIVEL_3_SUGERENCIA',
                        origen_vinculo: `Sugerencia por descripción (${Math.round(score * 100)}% • tokens: ${inter.join(', ')})`,
                        score_sugerencia: Number(((score * 0.7) + (jaccard * 0.3)).toFixed(3)),
                        requiere_confirmacion_vinculo: true
                    });
                }
            }
            candidatas.sort((a, b) => (b.score_sugerencia - a.score_sugerencia) || (new Date(b.fecha_emision || 0) - new Date(a.fecha_emision || 0)));
            sugerencias = candidatas.slice(0, 10);
        }
    }

    return {
        ingIds,
        vinculados,
        sugerencias
    };
}

/**
 * Resuelve la Solapa `Facturas / Compras Reales` para un artículo en "Conciliar IA".
 */
async function obtenerFacturasRealesParaArticulo(pool, {
    articuloId,
    artLamda = null,
    ingredientesIds = [],
    forzarRefresco = false,
    datasetPrevia = null,
    mapaLocalPrevia = null
}) {
    const [dataset, mapa] = await Promise.all([
        datasetPrevia || obtenerDatasetFacturasMotorhome({ forzarRefresco }),
        mapaLocalPrevia || cargarMapaRelacionalLocal(pool)
    ]);

    const skuUpper = String(articuloId || '').trim().toUpperCase();
    const { ingIds, vinculados, sugerencias } = resolverLineasParaSku(mapa, dataset, {
        articuloId,
        artLamda,
        ingredientesIds,
        incluirNivel3: true
    });

    const artBunkerRow = mapa.artByUpper.get(skuUpper) || artLamda || {};
    const ivaBunker = (artBunkerRow.porcentaje_iva !== null && artBunkerRow.porcentaje_iva !== undefined && !isNaN(Number(artBunkerRow.porcentaje_iva)))
        ? Number(artBunkerRow.porcentaje_iva)
        : 21;
    const kilosArt = Number(artBunkerRow.kilos_unidad || 1);
    const costoKiloBunker = kilosArt > 0 ? Number((Number(artBunkerRow.costo_base || 0) / kilosArt).toFixed(2)) : Number(artBunkerRow.costo_base || 0);

    // Excluir NC al elegir el último comprobante de compra vigente para alerta resumen
    const ultimaCompra = vinculados.find(v => !v.es_nota_credito) || vinculados[0] || null;
    const descalceIva = Boolean(
        ultimaCompra &&
        ultimaCompra.iva_real !== null &&
        ultimaCompra.tiene_credito_fiscal &&
        Math.abs(ultimaCompra.iva_real - ivaBunker) >= 0.1
    );
    const compraInformal = Boolean(ultimaCompra && !ultimaCompra.tiene_credito_fiscal && ultimaCompra.iva_real === 0);
    const diffCostoPct = (ultimaCompra && ultimaCompra.costo_neto_landed_kg > 0 && costoKiloBunker > 0)
        ? Number((((costoKiloBunker - ultimaCompra.costo_neto_landed_kg) / ultimaCompra.costo_neto_landed_kg) * 100).toFixed(2))
        : null;

    const enriquecerConAlerta = (item) => {
        const descalceItemIva = Boolean(
            !item.es_nota_credito &&
            item.iva_real !== null &&
            item.tiene_credito_fiscal &&
            Math.abs(item.iva_real - ivaBunker) >= 0.1
        );
        const diffItemCostoPct = (item.costo_neto_landed_kg > 0 && costoKiloBunker > 0)
            ? Number((((costoKiloBunker - item.costo_neto_landed_kg) / item.costo_neto_landed_kg) * 100).toFixed(2))
            : null;
        return {
            ...item,
            descalce_iva_vs_bunker: descalceItemIva,
            iva_bunker_actual: ivaBunker,
            costo_kilo_bunker_actual: costoKiloBunker,
            diff_bunker_vs_factura_pct: diffItemCostoPct
        };
    };

    return {
        supabase_estado: {
            ok: Boolean(dataset.ok),
            authError: Boolean(dataset.authError),
            statusCode: dataset.statusCode || 200,
            mensaje: dataset.mensaje || null
        },
        resumen_fiscal: {
            iva_bunker_actual: ivaBunker,
            costo_kilo_bunker_actual: costoKiloBunker,
            tiene_factura_vinculada: Boolean(ultimaCompra),
            ultima_factura_iva: ultimaCompra ? ultimaCompra.iva_real : null,
            ultima_factura_costo_neto_kg: ultimaCompra ? ultimaCompra.costo_neto_landed_kg : null,
            ultima_factura_fecha: ultimaCompra ? ultimaCompra.fecha_emision : null,
            ultima_factura_proveedor: ultimaCompra ? ultimaCompra.proveedor_nombre : null,
            descalce_iva: descalceIva,
            compra_informal: compraInformal,
            diff_bunker_vs_factura_pct: diffCostoPct,
            mixta_revisar: Boolean(ultimaCompra && ultimaCompra.origen_iva === 'MIXTA_REVISAR')
        },
        vinculados: vinculados.map(enriquecerConAlerta),
        sugerencias: sugerencias.map(enriquecerConAlerta),
        hermanos_mismo_ingrediente: obtenerHermanosMismoIngrediente(mapa, skuUpper, ingIds)
    };
}

/**
 * Auditoría 100% SOLO LECTURA de descalces (IVA, Costo >=10% o Compra Informal)
 * para el filtro/píldora en la Pizarra Inteligente de Costos.
 * Evalúa únicamente vínculos deterministas Nivel 1 y Nivel 2 (excluye Nivel 3 y Notas de Crédito).
 */
async function calcularResumenDescalcesPizarra(pool, options = {}) {
    const forzarRefresco = Boolean(options.forzarRefresco);
    const [dataset, mapa] = await Promise.all([
        obtenerDatasetFacturasMotorhome({ forzarRefresco }),
        cargarMapaRelacionalLocal(pool)
    ]);

    if (!dataset.ok) {
        return {
            ok: false,
            auth_error: Boolean(dataset.authError),
            statusCode: dataset.statusCode || 503,
            mensaje: dataset.mensaje,
            total_descalces: 0,
            contadores: { iva: 0, costo: 0, informal: 0 },
            items: []
        };
    }

    const itemsDescalce = [];
    let countIva = 0;
    let countCosto = 0;
    let countInformal = 0;

    for (const [skuUpper, art] of mapa.artByUpper.entries()) {
        // Excluir ítems de producción interna (APs / UPs); incluir packs que heredan ingrediente con factura real
        const famNom = String(art.familia_nombre || '').toLowerCase().trim();
        const descLow = String(art.descripcion || '').toLowerCase().trim();
        if (famNom === 'produccion' || descLow === 'articulo puente' || descLow === 'unidad productiva' || skuUpper.startsWith('PROD')) {
            continue;
        }
        const esPack = Boolean(art.pack_hijo_codigo && String(art.pack_hijo_codigo).trim() !== '');

        const { vinculados } = resolverLineasParaSku(mapa, dataset, {
            articuloId: art.articulo_id,
            artLamda: art,
            incluirNivel3: false
        });

        const ultimaCompra = vinculados.find(v => !v.es_nota_credito) || null;
        if (!ultimaCompra) continue;

        const ivaBunker = (art.porcentaje_iva !== null && art.porcentaje_iva !== undefined && !isNaN(Number(art.porcentaje_iva)))
            ? Number(art.porcentaje_iva)
            : 21;
        const kilos = Number(art.kilos_unidad || 1);
        const costoKiloBunker = kilos > 0 ? Number((Number(art.costo_base || 0) / kilos).toFixed(2)) : Number(art.costo_base || 0);
        const netoFactura = Number(ultimaCompra.costo_neto_landed_kg || 0);

        const esDescalceIva = Boolean(
            ultimaCompra.iva_real !== null &&
            ultimaCompra.tiene_credito_fiscal &&
            Math.abs(ultimaCompra.iva_real - ivaBunker) >= 0.1
        );
        const diffCostoPct = (!esPack && netoFactura > 0 && costoKiloBunker > 0)
            ? Number((((costoKiloBunker - netoFactura) / netoFactura) * 100).toFixed(1))
            : null;
        const esDesvioCosto = diffCostoPct !== null && Math.abs(diffCostoPct) >= 10;
        const esInformal = Boolean(!ultimaCompra.tiene_credito_fiscal && ultimaCompra.iva_real === 0);

        if (!esDescalceIva && !esDesvioCosto && !esInformal) continue;

        if (esDescalceIva) countIva++;
        if (esDesvioCosto) countCosto++;
        if (esInformal) countInformal++;

        itemsDescalce.push({
            articulo_id: art.articulo_id,
            descripcion: art.descripcion,
            familia: art.familia_nombre || '',
            kilos_unidad: kilos,
            iva_bunker: ivaBunker,
            iva_factura: ultimaCompra.iva_real,
            costo_kilo_bunker: costoKiloBunker,
            costo_neto_factura_kg: netoFactura,
            diff_costo_pct: diffCostoPct,
            descalce_iva: esDescalceIva,
            desvio_costo: esDesvioCosto,
            compra_informal: esInformal,
            fecha_emision: ultimaCompra.fecha_emision,
            proveedor_nombre: ultimaCompra.proveedor_nombre,
            tipo_comprobante: ultimaCompra.tipo_comprobante,
            numero_comprobante_fmt: ultimaCompra.numero_comprobante_fmt,
            status_arca: ultimaCompra.status_arca,
            nivel_match: ultimaCompra.nivel_match,
            propagado_desde_sku: ultimaCompra.propagado_desde_sku || null
        });
    }

    itemsDescalce.sort((a, b) => {
        if (a.descalce_iva !== b.descalce_iva) return a.descalce_iva ? -1 : 1;
        return Math.abs(b.diff_costo_pct || 0) - Math.abs(a.diff_costo_pct || 0);
    });

    return {
        ok: true,
        auth_error: false,
        statusCode: 200,
        fetched_at: dataset.fetched_at,
        total_descalces: itemsDescalce.length,
        contadores: {
            iva: countIva,
            costo: countCosto,
            informal: countInformal
        },
        items: itemsDescalce
    };
}

module.exports = {
    normalizarNombreProveedor,
    cargarMapaRelacionalLocal,
    resolverLineasParaSku,
    asegurarEsquemaFacturaSkuEquivalencias,
    guardarEquivalenciaFacturaSku,
    eliminarEquivalenciaFacturaSku,
    invalidarCacheFacturasProveedores,
    obtenerDatasetFacturasMotorhome,
    resolverIvasLineasFactura,
    inferirPesoBultoKg,
    normalizarCostoNetoLinea,
    enriquecerLotesConFacturaFiscal,
    obtenerFacturasRealesParaArticulo,
    calcularResumenDescalcesPizarra
};
