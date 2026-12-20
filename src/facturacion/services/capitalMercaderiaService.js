'use strict';

/**
 * Servicio Contable: Capital en Mercadería (Monitor Vivo + Fotos Patrimoniales)
 * -----------------------------------------------------------------------------
 * Valúa al 100% Costo Vigente del Sistema (Neto s/IVA + IVA 10,5% + IVA 21% + Total c/IVA)
 * garantizando 0% de doble conteo y excluyendo códigos legacy fuera de bunker_articulos.
 *
 * Bolsillos sanos:
 *  1. LDN1_COMPRA_DIRECTA     — Artículos Búnker Compra Directa (LDN 1)
 *  2. LDN2_PRODUCCION_PROPIA  — Artículos Búnker Elaborados/Fraccionados (LDN 2..6, 8 + WIP estantería)
 *  3. INGREDIENTES_PLANTA     — Materia Prima (abierto + bultos cerrados) + Insumos/Envases
 *  4. WIP_EXTERNO_SATELITE    — Carros abiertos con egresos reales + Stock positivo en colaboradores
 *  5. EN_TRANSITO             — Pedidos facturados / Nodos descontados aún no entregados
 *
 * Apartado separado (fuera del Total Sano):
 *  - MANTENIMIENTO            — Cuarentena / Retiros
 *  - Semáforo Salud Contable  — Stock > 0 sin costo, stocks < -0.01, desfasaje > 25% vs receta
 */

const {
    cargarIndiceClasificacionLdn,
    clasificarArticuloLdn
} = require('../../shared/clasificadorLdnService');
const { sqlExcluirSubcuentasTecnicasNodos } = require('../../shared/nodosCuentaUnificadaHelper');
const { supabaseFetch, extraerMetaCacheSupabase } = require('../../produccion/utils/supabaseHelper');

const BOLSILLOS_META = Object.freeze({
    LDN1_COMPRA_DIRECTA: {
        key: 'LDN1_COMPRA_DIRECTA',
        orden: 1,
        nombre: 'Búnker · Compra Directa (LDN 1)',
        nombre_corto: 'Compra Directa (LDN 1)'
    },
    LDN2_PRODUCCION_PROPIA: {
        key: 'LDN2_PRODUCCION_PROPIA',
        orden: 2,
        nombre: 'Búnker · Elaborados y Fraccionados (LDN 2+)',
        nombre_corto: 'Producción Propia (LDN 2+)'
    },
    INGREDIENTES_PLANTA: {
        key: 'INGREDIENTES_PLANTA',
        orden: 3,
        nombre: 'Ingredientes e Insumos en Planta',
        nombre_corto: 'Ingredientes e Insumos'
    },
    WIP_EXTERNO_SATELITE: {
        key: 'WIP_EXTERNO_SATELITE',
        orden: 4,
        nombre: 'Producción Externa en Curso (WIP) y Satélite',
        nombre_corto: 'WIP Externo y Satélite'
    },
    EN_TRANSITO: {
        key: 'EN_TRANSITO',
        orden: 5,
        nombre: 'Separado / En Camioneta / En Tránsito',
        nombre_corto: 'Separado / En Tránsito'
    }
});

function fmtArNum(n, dec = 2) {
    return (Number(n) || 0).toLocaleString('es-AR', {
        minimumFractionDigits: dec,
        maximumFractionDigits: dec
    });
}

function fmtArMoney(n) {
    const val = Number(n) || 0;
    const sign = val < 0 ? '-' : '';
    return `${sign}$${fmtArNum(Math.abs(val), 2)}`;
}

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function round2Motorhome(n) {
    if (!Number.isFinite(n) || Math.abs(n) < 0.005) return 0;
    return Math.round(n * 100) / 100;
}

const MOTORHOME_PROVEEDORES_CC_URL =
    'https://wofttcnpipozwupmpuul.supabase.co/rest/v1/cuenta_corriente_proveedores?select=proveedor_id,monto_credito,monto_debito,proveedores(id,nombre,afip_razon_social,cuit,categorias_proveedores(nombre))&es_omitido=eq.false';

function construirResultadoMotorhomeSinConexion(motivo, latenciaMs = 0) {
    return {
        estado_fuente: 'SIN_CONEXION',
        conectado: false,
        motivo_error: String(motivo || 'Sin conexión con Motorhome'),
        latencia_ms: latenciaMs,
        filas_leidas: 0,
        paginas_leidas: 0,
        moneda: 'ARS',
        deuda_neta_ui: 0,
        pasivo_proveedores_deudor: 0,
        saldos_a_favor_proveedores: 0,
        cantidad_proveedores_con_saldo: 0,
        cantidad_deudores: 0,
        cantidad_a_favor: 0,
        proveedores_deudores: [],
        proveedores_a_favor: [],
        items: []
    };
}

/**
 * Consulta 100% en solo lectura (GET) la Cuenta Corriente de Proveedores en Motorhome (Supabase).
 * Respeta paginación obligatoria max_rows=1000 con Prefer: count=exact y Range.
 */
async function obtenerPasivoProveedoresMotorhome(options = {}) {
    const fetchFn = typeof options.fetchFn === 'function' ? options.fetchFn : supabaseFetch;
    const serviceKey = String(
        options.serviceKey !== undefined ? options.serviceKey : (process.env.SUPABASE_SERVICE_KEY || '')
    ).trim();
    const timeoutMs = Number.isFinite(Number(options.timeoutMs)) && Number(options.timeoutMs) > 0
        ? Number(options.timeoutMs)
        : 8000;
    const pageSize = Number.isFinite(Number(options.pageSize)) && Number(options.pageSize) > 0
        ? Number(options.pageSize)
        : 1000;

    if (!serviceKey || serviceKey === 'MISSING_ENV_KEY') {
        return construirResultadoMotorhomeSinConexion('SUPABASE_SERVICE_KEY no configurada', 0);
    }

    const t0 = Date.now();
    const rows = [];
    let from = 0;
    let pages = 0;
    let totalCount = null;

    try {
        while (pages < 50) {
            const to = from + pageSize - 1;
            const headers = {
                apikey: serviceKey,
                Authorization: `Bearer ${serviceKey}`,
                Prefer: 'count=exact',
                Range: `${from}-${to}`
            };

            const elapsedSoFar = Date.now() - t0;
            const remainingMs = Math.max(1000, timeoutMs - elapsedSoFar);

            const response = await Promise.race([
                fetchFn(MOTORHOME_PROVEEDORES_CC_URL, { method: 'GET', headers }, 1, 300, remainingMs),
                new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT_MOTORHOME')), remainingMs))
            ]);
            pages += 1;

            if (!response || !response.ok) {
                const st = response ? response.status : 'NO_RESPONSE';
                throw new Error(`Motorhome respondió HTTP ${st}`);
            }

            const metaCache = extraerMetaCacheSupabase(response);
            if (metaCache && metaCache.fromCache) {
                return construirResultadoMotorhomeSinConexion(
                    'Motorhome sin conexión en vivo (solo caché local)',
                    Date.now() - t0
                );
            }

            const contentRange = response.headers && typeof response.headers.get === 'function'
                ? response.headers.get('content-range')
                : null;
            if (contentRange && contentRange.includes('/')) {
                const totalStr = contentRange.split('/')[1];
                const parsedTot = parseInt(totalStr, 10);
                if (Number.isFinite(parsedTot)) {
                    totalCount = parsedTot;
                }
            }

            const batch = await response.json();
            if (!Array.isArray(batch)) {
                throw new Error('Respuesta inválida de Motorhome (se esperaba array PostgREST)');
            }
            rows.push(...batch);

            if (batch.length < pageSize || (totalCount !== null && rows.length >= totalCount)) {
                break;
            }
            from += pageSize;
        }
    } catch (err) {
        return construirResultadoMotorhomeSinConexion(err.message || 'Error consultando Motorhome', Date.now() - t0);
    }

    const acumuladoPorProveedor = new Map();
    for (const r of rows) {
        const pid = r && r.proveedor_id !== undefined && r.proveedor_id !== null ? String(r.proveedor_id) : '';
        if (!pid) continue;
        const diff = (parseFloat(r.monto_credito) || 0) - (parseFloat(r.monto_debito) || 0);
        if (!acumuladoPorProveedor.has(pid)) {
            const pRaw = r.proveedores;
            const p = Array.isArray(pRaw) ? (pRaw[0] || {}) : (pRaw || {});
            const catRaw = p.categorias_proveedores;
            const categoria = Array.isArray(catRaw)
                ? (catRaw[0]?.nombre || '')
                : (catRaw?.nombre || '');
            acumuladoPorProveedor.set(pid, {
                proveedor_id: p.id || r.proveedor_id,
                nombre: String(p.nombre || `Proveedor #${pid}`).trim(),
                razon_social: String(p.afip_razon_social || '').trim(),
                cuit: String(p.cuit || '').trim(),
                categoria: String(categoria || '').trim(),
                monto_raw: 0
            });
        }
        acumuladoPorProveedor.get(pid).monto_raw += diff;
    }

    const items = Array.from(acumuladoPorProveedor.values())
        .map((acc) => ({
            proveedor_id: acc.proveedor_id,
            nombre: acc.nombre,
            razon_social: acc.razon_social,
            cuit: acc.cuit,
            categoria: acc.categoria,
            monto: round2Motorhome(acc.monto_raw)
        }))
        .filter((x) => Math.abs(x.monto) > 0.01)
        .sort((a, b) => (Math.abs(b.monto) - Math.abs(a.monto)) || a.nombre.localeCompare(b.nombre, 'es'));

    const deudaNetaUi = round2Motorhome(items.reduce((s, x) => s + x.monto, 0));
    const proveedoresDeudores = items.filter((x) => x.monto > 0);
    const proveedoresAFavor = items
        .filter((x) => x.monto < 0)
        .map((x) => ({
            ...x,
            saldo_a_favor: round2Motorhome(Math.abs(x.monto))
        }));
    const pasivoProveedoresDeudor = round2Motorhome(proveedoresDeudores.reduce((s, x) => s + x.monto, 0));
    const saldosAFavorProveedores = round2Motorhome(
        Math.abs(items.filter((x) => x.monto < 0).reduce((s, x) => s + x.monto, 0))
    );

    return {
        estado_fuente: 'MOTORHOME_LIVE',
        conectado: true,
        motivo_error: null,
        latencia_ms: Date.now() - t0,
        filas_leidas: rows.length,
        paginas_leidas: pages,
        moneda: 'ARS',
        deuda_neta_ui: deudaNetaUi,
        pasivo_proveedores_deudor: pasivoProveedoresDeudor,
        saldos_a_favor_proveedores: saldosAFavorProveedores,
        cantidad_proveedores_con_saldo: items.length,
        cantidad_deudores: proveedoresDeudores.length,
        cantidad_a_favor: proveedoresAFavor.length,
        proveedores_deudores: proveedoresDeudores,
        proveedores_a_favor: proveedoresAFavor,
        items
    };
}

function round3(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
}

function round4(n) {
    return Math.round((Number(n) || 0) * 10000) / 10000;
}

function normalizarAlicuotaIva(raw) {
    const val = Number(raw);
    if (!Number.isFinite(val) || val < 0) return 21;
    if (Math.abs(val - 10.5) < 0.05) return 10.5;
    if (Math.abs(val) < 0.05) return 0;
    return Number(val.toFixed(2));
}

function construirItemContable({
    bolsillo,
    codigo_o_id,
    descripcion,
    ldn_o_subtipo,
    cantidad,
    unidad = 'u.',
    kilos_equivalentes = 0,
    unidades_insumos = 0,
    costo_unitario_neto = 0,
    alicuota_iva = 21,
    meta = null
}) {
    const qty = round4(cantidad);
    const costoU = round2(costo_unitario_neto);
    const alic = normalizarAlicuotaIva(alicuota_iva);
    const subtotal_neto = round2(qty * costoU);
    const subtotal_iva = round2(subtotal_neto * (alic / 100));
    const subtotal_con_iva = round2(subtotal_neto + subtotal_iva);

    return {
        bolsillo,
        codigo_o_id: String(codigo_o_id || '').trim(),
        descripcion: String(descripcion || codigo_o_id || '').trim(),
        ldn_o_subtipo: String(ldn_o_subtipo || '').trim(),
        cantidad: qty,
        unidad,
        kilos_equivalentes: round3(kilos_equivalentes),
        unidades_insumos: round2(unidades_insumos),
        costo_unitario_neto: costoU,
        alicuota_iva: alic,
        subtotal_neto,
        subtotal_iva,
        subtotal_con_iva,
        porcentaje_total: 0,
        ...(meta ? { meta } : {})
    };
}

function crearResumenVacio(meta = {}) {
    return {
        ...meta,
        items_count: 0,
        kilos: 0,
        unidades_insumos: 0,
        neto_sin_iva: 0,
        iva_105: 0,
        iva_21: 0,
        iva_otros: 0,
        iva_total: 0,
        total_con_iva: 0
    };
}

function acumularItemEnResumen(resumen, item) {
    resumen.items_count += 1;
    resumen.kilos = round3(resumen.kilos + item.kilos_equivalentes);
    resumen.unidades_insumos = round2(resumen.unidades_insumos + (item.unidades_insumos || 0));
    resumen.neto_sin_iva = round2(resumen.neto_sin_iva + item.subtotal_neto);
    if (Math.abs(item.alicuota_iva - 10.5) < 0.05) {
        resumen.iva_105 = round2(resumen.iva_105 + item.subtotal_iva);
    } else if (Math.abs(item.alicuota_iva - 21) < 0.05) {
        resumen.iva_21 = round2(resumen.iva_21 + item.subtotal_iva);
    } else {
        resumen.iva_otros = round2(resumen.iva_otros + item.subtotal_iva);
    }
    resumen.iva_total = round2(resumen.iva_105 + resumen.iva_21 + resumen.iva_otros);
    resumen.total_con_iva = round2(resumen.neto_sin_iva + resumen.iva_total);
}

/**
 * Crea o actualiza las tablas de fotos patrimoniales si no existen (fast-path solo lectura).
 */
async function asegurarTablasCapitalMercaderia(db) {
    const chk = await db.query(`
        SELECT
            (SELECT COUNT(*)::int FROM information_schema.tables
             WHERE table_schema = 'public'
               AND table_name IN ('finanzas_fotos_patrimoniales_cabecera', 'finanzas_fotos_patrimoniales_detalle')) AS tablas_cnt,
            (SELECT COUNT(*)::int FROM information_schema.columns
             WHERE table_schema = 'public'
               AND ((table_name = 'finanzas_fotos_patrimoniales_cabecera' AND column_name = 'total_activos_patrimonial')
                 OR (table_name = 'finanzas_fotos_patrimoniales_detalle' AND column_name = 'bloque'))) AS cols_v2_cnt
    `);
    const row = chk.rows[0] || {};
    if (Number(row.tablas_cnt || 0) === 2 && Number(row.cols_v2_cnt || 0) === 2) {
        return { ok: true, fast_path: true };
    }

    await db.query(`
        CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_cabecera (
            id BIGSERIAL PRIMARY KEY,
            fecha_captura TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            periodo_etiqueta VARCHAR(80) NOT NULL,
            tipo_captura VARCHAR(24) NOT NULL DEFAULT 'MANUAL'
                CHECK (tipo_captura IN ('MANUAL', 'CIERRE_MENSUAL')),
            nota TEXT,
            total_neto_sin_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_iva_105 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_iva_21 NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            total_kilos NUMERIC(14, 3) NOT NULL DEFAULT 0.000,
            total_unidades_insumos NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
            valor_mantenimiento_neto NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            resumen_bolsillos_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            cotizacion_usd_referencia NUMERIC(14, 4),
            creado_por VARCHAR(120)
        );
        CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_fecha
            ON public.finanzas_fotos_patrimoniales_cabecera (fecha_captura DESC, id DESC);
        CREATE TABLE IF NOT EXISTS public.finanzas_fotos_patrimoniales_detalle (
            id BIGSERIAL PRIMARY KEY,
            foto_id BIGINT NOT NULL
                REFERENCES public.finanzas_fotos_patrimoniales_cabecera(id) ON DELETE CASCADE,
            bolsillo VARCHAR(40) NOT NULL,
            codigo_o_id VARCHAR(80) NOT NULL,
            descripcion TEXT NOT NULL,
            ldn_o_subtipo VARCHAR(60),
            cantidad NUMERIC(14, 4) NOT NULL DEFAULT 0,
            unidad VARCHAR(24) NOT NULL DEFAULT 'u.',
            kilos_equivalentes NUMERIC(14, 3) NOT NULL DEFAULT 0,
            costo_unitario_neto NUMERIC(14, 2) NOT NULL DEFAULT 0,
            alicuota_iva NUMERIC(6, 2) NOT NULL DEFAULT 21.00,
            subtotal_neto NUMERIC(16, 2) NOT NULL DEFAULT 0,
            subtotal_iva NUMERIC(16, 2) NOT NULL DEFAULT 0,
            subtotal_con_iva NUMERIC(16, 2) NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_det_foto_bolsillo
            ON public.finanzas_fotos_patrimoniales_detalle (foto_id, bolsillo);
        ALTER TABLE public.finanzas_fotos_patrimoniales_cabecera
            ADD COLUMN IF NOT EXISTS total_disponibilidades NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS total_cuentas_por_cobrar NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS total_saldos_a_favor_clientes NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS total_activos_patrimonial NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS total_activos_financiero NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS total_pasivos NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS patrimonio_neto_estimado NUMERIC(16, 2) NOT NULL DEFAULT 0.00,
            ADD COLUMN IF NOT EXISTS resumen_patrimonial_json JSONB NOT NULL DEFAULT '{}'::jsonb;
        ALTER TABLE public.finanzas_fotos_patrimoniales_detalle
            ADD COLUMN IF NOT EXISTS bloque VARCHAR(40) NOT NULL DEFAULT 'MERCADERIA';
        CREATE INDEX IF NOT EXISTS idx_fin_fotos_pat_det_foto_bloque
            ON public.finanzas_fotos_patrimoniales_detalle (foto_id, bloque, bolsillo);
    `);

    return { ok: true, fast_path: false };
}

/**
 * Obtiene Disponibilidades líquidas vivas: Cuentas Bancarias activas + Cheques/Echeqs EN_CARTERA.
 */
async function obtenerDisponibilidadesVivas(db) {
    const bancosRes = await db.query(`
        SELECT
            cb.id,
            cb.banco,
            cb.titular,
            cb.tipo_cuenta,
            cb.numero_cuenta,
            cb.cbu,
            cb.alias,
            COALESCE(cb.saldo, 0)::numeric(16, 2) AS saldo,
            cb.estado,
            cb.actualizado_en,
            um.id AS ultimo_mov_id,
            um.fecha_movimiento AS ultima_ingesta_fecha,
            um.creado_en AS ultima_ingesta_creado_en,
            um.saldo_resultante AS ultimo_mov_saldo,
            um.concepto AS ultimo_mov_concepto
        FROM public.fin_cuentas_bancarias cb
        LEFT JOIN LATERAL (
            SELECT id, fecha_movimiento, creado_en, saldo_resultante, concepto
            FROM public.fin_movimientos_bancarios m
            WHERE m.cuenta_id = cb.id
            ORDER BY m.fecha_movimiento DESC NULLS LAST, m.id DESC
            LIMIT 1
        ) um ON true
        WHERE COALESCE(UPPER(BTRIM(cb.estado)), 'ACTIVA') = 'ACTIVA'
        ORDER BY cb.id ASC
    `).catch(() => ({ rows: [] }));

    const cuentasBanco = bancosRes.rows.map((b) => ({
        id: Number(b.id),
        banco: b.banco,
        titular: b.titular,
        tipo_cuenta: b.tipo_cuenta,
        numero_cuenta: b.numero_cuenta,
        cbu: b.cbu,
        alias: b.alias,
        saldo: round2(b.saldo),
        actualizado_en: b.actualizado_en,
        ultimo_mov_id: b.ultimo_mov_id ? Number(b.ultimo_mov_id) : null,
        ultima_ingesta_fecha: b.ultima_ingesta_fecha || null,
        ultima_ingesta_creado_en: b.ultima_ingesta_creado_en || b.actualizado_en || null
    }));

    const totalBancos = round2(cuentasBanco.reduce((s, b) => s + b.saldo, 0));
    let ultimaIngestaCreado = null;
    let ultimaIngestaMov = null;
    for (const b of cuentasBanco) {
        const dt = b.ultima_ingesta_creado_en || b.actualizado_en;
        if (dt && (!ultimaIngestaCreado || new Date(dt) > new Date(ultimaIngestaCreado))) {
            ultimaIngestaCreado = dt;
        }
        if (b.ultima_ingesta_fecha && (!ultimaIngestaMov || new Date(b.ultima_ingesta_fecha) > new Date(ultimaIngestaMov))) {
            ultimaIngestaMov = b.ultima_ingesta_fecha;
        }
    }

    // Consultar cheques EN_CARTERA desde Supabase (sin contar ENDOSADO ni ACREDITADO)
    let chequesItems = [];
    let origenCheques = 'SIN_CONFIGURACION';
    let desdeCacheCheques = false;
    const key = (process.env.SUPABASE_SERVICE_KEY || '').trim();
    if (key && key !== 'MISSING_ENV_KEY') {
        try {
            const url = 'https://wofttcnpipozwupmpuul.supabase.co/rest/v1/cheques_cartera?select=id,numero_cheque,banco_emisor,importe,fecha_pago,librador_razon_social,estado_interno&estado_interno=eq.EN_CARTERA&order=fecha_pago.asc.nullslast';
            const headers = { apikey: key, Authorization: `Bearer ${key}` };
            const response = await Promise.race([
                supabaseFetch(url, { headers }),
                new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT_CHEQUES')), 3500))
            ]);
            if (response && response.ok) {
                const meta = extraerMetaCacheSupabase(response);
                desdeCacheCheques = Boolean(meta.fromCache);
                origenCheques = desdeCacheCheques ? 'CACHE_CONTINGENCIA' : 'SUPABASE_LIVE';
                const rawCheques = await response.json();
                if (Array.isArray(rawCheques) && rawCheques.length > 0) {
                    const uuids = rawCheques.map((c) => c.id).filter(Boolean);
                    const nums = rawCheques.map((c) => c.numero_cheque).filter(Boolean);
                    const linksRes = await db.query(
                        `SELECT cv.cheque_id, cv.numero_cheque, cv.importe, bc.codigo_bunker_cliente,
                                COALESCE(NULLIF(BTRIM(bc.cliente_nombre), ''), NULLIF(BTRIM(bc.razon_social), '')) AS cliente_nombre
                         FROM public.fin_cheques_vinculados cv
                         LEFT JOIN public.bunker_clientes bc ON bc.id = cv.cliente_id
                         WHERE cv.cheque_id = ANY($1::uuid[]) OR cv.numero_cheque = ANY($2::text[])`,
                        [uuids, nums]
                    ).catch(() => ({ rows: [] }));

                    const linkByUuid = new Map();
                    const linkByNum = new Map();
                    for (const l of linksRes.rows) {
                        if (l.cheque_id) linkByUuid.set(String(l.cheque_id), l);
                        if (l.numero_cheque) linkByNum.set(String(l.numero_cheque), l);
                    }

                    chequesItems = rawCheques.map((ch) => {
                        const lk = linkByUuid.get(String(ch.id)) || linkByNum.get(String(ch.numero_cheque)) || null;
                        return {
                            id: ch.id,
                            numero_cheque: ch.numero_cheque,
                            banco_emisor: ch.banco_emisor,
                            librador_razon_social: ch.librador_razon_social,
                            fecha_pago: ch.fecha_pago,
                            importe: round2(ch.importe),
                            estado_interno: ch.estado_interno,
                            cliente_codigo: lk ? lk.codigo_bunker_cliente : null,
                            cliente_nombre: lk ? lk.cliente_nombre : null
                        };
                    });
                }
            } else {
                origenCheques = 'NO_DISPONIBLE';
            }
        } catch (errCh) {
            origenCheques = errCh.message === 'TIMEOUT_CHEQUES' ? 'TIMEOUT' : 'NO_DISPONIBLE';
        }
    }

    const totalCheques = round2(chequesItems.reduce((s, c) => s + c.importe, 0));
    const totalDisponibilidades = round2(totalBancos + totalCheques);

    return {
        total: totalDisponibilidades,
        bancos: {
            total: totalBancos,
            cantidad: cuentasBanco.length,
            ultima_ingesta_fecha: ultimaIngestaMov,
            ultima_ingesta_creado_en: ultimaIngestaCreado,
            items: cuentasBanco
        },
        cheques_cartera: {
            total: totalCheques,
            cantidad: chequesItems.length,
            origen: origenCheques,
            desde_cache: desdeCacheCheques,
            items: chequesItems
        }
    };
}

/**
 * Obtiene Cuentas por Cobrar vivas de Clientes Búnker (1:1 con Clientes Búnker -> Saldos).
 */
async function obtenerCuentasPorCobrarVivas(db) {
    const res = await db.query(`
        WITH cc_principal AS (
            SELECT DISTINCT ON (codigo_bunker_cliente)
                codigo_bunker_cliente,
                id AS cuenta_corriente_id,
                nombre_cuenta,
                saldo,
                actualizada_en
            FROM public.factura_cuentas_corrientes
            WHERE codigo_bunker_cliente IS NOT NULL
              AND COALESCE(estado, 'ACTIVA') <> 'ARCHIVADA_UNIFICADA'
            ORDER BY codigo_bunker_cliente,
                     CASE WHEN nombre_cuenta = 'Cuenta Principal' THEN 0 ELSE 1 END,
                     id ASC
        )
        SELECT
            c.id AS bunker_cliente_id,
            c.codigo_bunker_cliente,
            COALESCE(NULLIF(BTRIM(c.cliente_nombre), ''), NULLIF(BTRIM(c.razon_social), ''), c.codigo_bunker_cliente) AS cliente_nombre,
            c.razon_social,
            cc.cuenta_corriente_id,
            COALESCE(cc.saldo, 0)::numeric(16, 2) AS saldo,
            cc.actualizada_en
        FROM public.bunker_clientes c
        JOIN cc_principal cc ON cc.codigo_bunker_cliente = c.codigo_bunker_cliente
        WHERE ${sqlExcluirSubcuentasTecnicasNodos('c')}
          AND ABS(COALESCE(cc.saldo, 0)) > 0.005
        ORDER BY cc.saldo DESC, c.id ASC
    `).catch(() => ({ rows: [] }));

    const clientesDeudores = [];
    const clientesAFavor = [];
    let totalDeudores = 0;
    let totalAFavorNeg = 0;

    for (const r of res.rows) {
        const s = round2(r.saldo);
        const rowObj = {
            bunker_cliente_id: Number(r.bunker_cliente_id),
            codigo_bunker_cliente: r.codigo_bunker_cliente,
            cliente_nombre: r.cliente_nombre,
            razon_social: r.razon_social || null,
            cuenta_corriente_id: Number(r.cuenta_corriente_id),
            saldo: s,
            actualizada_en: r.actualizada_en,
            porcentaje_cartera: 0
        };
        if (s > 0.005) {
            totalDeudores = round2(totalDeudores + s);
            clientesDeudores.push(rowObj);
        } else if (s < -0.005) {
            totalAFavorNeg = round2(totalAFavorNeg + s);
            clientesAFavor.push(rowObj);
        }
    }

    const basePct = totalDeudores > 0 ? totalDeudores : 1;
    for (const d of clientesDeudores) {
        d.porcentaje_cartera = round2((d.saldo / basePct) * 100);
    }
    clientesAFavor.sort((a, b) => a.saldo - b.saldo);

    return {
        total_deudores: totalDeudores,
        cantidad_deudores: clientesDeudores.length,
        total_saldos_a_favor: round2(Math.abs(totalAFavorNeg)),
        total_saldos_a_favor_neg: totalAFavorNeg,
        cantidad_saldos_a_favor: clientesAFavor.length,
        neto_algebraico: round2(totalDeudores + totalAFavorNeg),
        clientes_deudores: clientesDeudores,
        clientes_a_favor: clientesAFavor
    };
}

/**
 * Obtiene los saldos vivos de los ledgers técnicos `CB-NODO-%` (Tiendas/Nodos)
 * desglosados en Comisiones Devengadas Pendientes vs. Custodia de Saldos a Favor de Vecinos.
 */
async function obtenerSaldosTiendasNodosVivos(db) {
    const res = await db.query(`
        WITH custodia_por_nodo AS (
            SELECT nodo_id,
                   COALESCE(SUM(GREATEST(0, COALESCE(saldo_custodia_lamda, 0))), 0)::numeric(16,2) AS custodia_vecinos
            FROM public.nodos_vecinos
            WHERE COALESCE(es_simulacion, false) = false
            GROUP BY nodo_id
        ),
        cc_nodo AS (
            SELECT DISTINCT ON (codigo_bunker_cliente)
                codigo_bunker_cliente,
                id AS cuenta_corriente_id,
                saldo,
                estado,
                actualizada_en
            FROM public.factura_cuentas_corrientes
            WHERE codigo_bunker_cliente IS NOT NULL
            ORDER BY codigo_bunker_cliente,
                     CASE WHEN COALESCE(estado, 'ACTIVA') <> 'ARCHIVADA_UNIFICADA' THEN 0 ELSE 1 END,
                     CASE WHEN nombre_cuenta = 'Cuenta Principal' THEN 0 ELSE 1 END,
                     id ASC
        )
        SELECT nm.id AS nodo_id,
               nm.codigo_nodo,
               nm.nombre_marca,
               nm.slug,
               nm.codigo_bunker_cliente,
               nm.codigo_bunker_cliente_madre,
               cc.cuenta_corriente_id,
               COALESCE(cc.saldo, 0)::numeric(16,2) AS saldo,
               COALESCE(cust.custodia_vecinos, 0)::numeric(16,2) AS custodia_vecinos,
               cc.actualizada_en
        FROM public.nodos_maestro nm
        LEFT JOIN cc_nodo cc ON cc.codigo_bunker_cliente = nm.codigo_bunker_cliente
        LEFT JOIN custodia_por_nodo cust ON cust.nodo_id = nm.id
        WHERE COALESCE(nm.activo, true) = true
          AND COALESCE(nm.modo_prueba, false) = false
        ORDER BY nm.id ASC
    `).catch(() => ({ rows: [] }));

    const itemsPasivo = [];
    const itemsDeudores = [];
    let totalPasivo = 0;
    let totalComisionesPendientes = 0;
    let totalCustodiaVecinos = 0;
    let totalDeudores = 0;

    for (const r of res.rows) {
        const saldo = round2(r.saldo);
        const custodiaReal = round2(Math.max(0, Number(r.custodia_vecinos || 0)));
        if (saldo < -0.005) {
            const montoPasivo = round2(Math.abs(saldo));
            const custodiaAplicada = round2(Math.min(montoPasivo, custodiaReal));
            const comisionesPend = round2(Math.max(0, montoPasivo - custodiaAplicada));
            totalPasivo = round2(totalPasivo + montoPasivo);
            totalCustodiaVecinos = round2(totalCustodiaVecinos + custodiaAplicada);
            totalComisionesPendientes = round2(totalComisionesPendientes + comisionesPend);
            itemsPasivo.push({
                nodo_id: Number(r.nodo_id),
                codigo_nodo: r.codigo_nodo,
                nombre_marca: r.nombre_marca,
                slug: r.slug,
                codigo_bunker_cliente: r.codigo_bunker_cliente,
                codigo_bunker_cliente_madre: r.codigo_bunker_cliente_madre || null,
                cuenta_corriente_id: r.cuenta_corriente_id ? Number(r.cuenta_corriente_id) : null,
                saldo,
                custodia_vecinos: custodiaAplicada,
                custodia_vecinos_real: custodiaReal,
                comisiones_pendientes: comisionesPend,
                monto_pasivo: montoPasivo,
                porcentaje_pasivo: 0,
                actualizada_en: r.actualizada_en
            });
        } else if (saldo > 0.005) {
            totalDeudores = round2(totalDeudores + saldo);
            itemsDeudores.push({
                nodo_id: Number(r.nodo_id),
                codigo_nodo: r.codigo_nodo,
                nombre_marca: r.nombre_marca,
                codigo_bunker_cliente: r.codigo_bunker_cliente,
                saldo
            });
        }
    }

    return {
        total_pasivo: totalPasivo,
        comisiones_pendientes: totalComisionesPendientes,
        custodia_vecinos: totalCustodiaVecinos,
        cantidad_pasivo: itemsPasivo.length,
        items_pasivo: itemsPasivo,
        total_deudores: totalDeudores,
        cantidad_deudores: itemsDeudores.length,
        items_deudores: itemsDeudores
    };
}

/**
 * Calcula la fotografía viva completa del Monitor Patrimonial (Disponibilidades + Clientes + Mercadería).
 */
async function calcularMonitorVivoCapital(db, options = {}) {
    const [
        disponibilidades,
        cuentasPorCobrar,
        saldosTiendasNodos,
        pasivoMotorhome,
        indiceLdn,
        bunkerStockRes,
        reservasSinFacturarRes,
        ingredientesStockRes,
        wipCarrosBunkerRes,
        wipCarrosIngRes,
        sateliteUsuariosRes,
        transitoB2BRes,
        transitoNodosRes,
        mantBunkerRes,
        mantIngRes,
        negBunkerRes,
        negIngRes
    ] = await Promise.all([
        obtenerDisponibilidadesVivas(db),
        obtenerCuentasPorCobrarVivas(db),
        obtenerSaldosTiendasNodosVivos(db),
        obtenerPasivoProveedoresMotorhome(options.motorhomeOptions),
        cargarIndiceClasificacionLdn(db),
        // 1. Artículos Búnker activos con stock > 0.0001 (excluye packs virtuales con pack_hijo_codigo)
        db.query(`
            WITH latest_rec AS (
                SELECT DISTINCT ON (UPPER(BTRIM(r.articulo_numero)))
                    r.id AS receta_id,
                    UPPER(BTRIM(r.articulo_numero)) AS sku_u
                FROM public.recetas r
                ORDER BY UPPER(BTRIM(r.articulo_numero)), r.fecha_creacion DESC NULLS LAST, r.id DESC
            )
            SELECT
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                src.stock_consolidado::numeric AS stock_consolidado,
                COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva,
                COALESCE(ba.modo_abastecimiento, 'AUTO') AS modo_abastecimiento,
                ba.familia_id,
                lr.receta_id,
                ROUND(COALESCE((
                    SELECT SUM(ri.cantidad * COALESCE(i.costo_patron, 0))
                    FROM public.receta_ingredientes ri
                    JOIN public.ingredientes i ON i.id = ri.ingrediente_id
                    WHERE ri.receta_id = lr.receta_id
                ), 0), 2)::numeric AS costo_receta
            FROM public.stock_real_consolidado src
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
            LEFT JOIN latest_rec lr
                ON lr.sku_u = UPPER(BTRIM(ba.articulo_id))
            WHERE src.stock_consolidado > 0.0001
              AND NOT (
                  COALESCE(ba.es_pack, false) = true
                  AND ba.pack_hijo_codigo IS NOT NULL
                  AND BTRIM(ba.pack_hijo_codigo) <> ''
              )
            ORDER BY ba.articulo_id
        `),
        // 2. Presupuestos activos sin facturar (separados/en ruta -> Bolsillo 5; pendientes de armar -> nota informativa)
        db.query(`
            SELECT
                p.id AS presupuesto_id,
                p.fecha,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, p.id_cliente::text) AS cliente,
                COALESCE(p.estado, '') AS presup_estado,
                COALESCE(p.secuencia, 'Imprimir') AS secuencia,
                COALESCE(p.estado_logistico, 'SIN_ESTADO') AS estado_logistico,
                p.id_ruta,
                r.estado AS ruta_estado,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                pd.cantidad::numeric AS cantidad,
                COALESCE(ba.kilos_unidad, 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.presupuestos p
            JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(pd.articulo))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(pd.articulo))
            LEFT JOIN public.clientes c ON c.cliente_id::text = p.id_cliente::text
            LEFT JOIN public.rutas r ON r.id = p.id_ruta
            WHERE p.activo = true
              AND COALESCE(p.archivado, false) = false
              AND COALESCE(p.tipo_comprobante, '') <> 'Orden de Retiro'
              AND COALESCE(p.estado, '') NOT IN (
                  'Anulado', 'Anulado por el Cliente', 'ANULADO', 'Sin Confirmar',
                  'Standby', 'STANDBY', 'Facturado', 'Entregado', 'Conciliado',
                  'Retirado', 'Recibido', 'Administrativa NC', 'Muestra de Fraccionados', 'Orden de Retiro'
              )
              AND COALESCE(p.estado, '') NOT IN ('Standby', 'STANDBY')
              AND COALESCE(p.secuencia, 'Imprimir') NOT IN ('Standby', 'STANDBY', 'Entregado', 'Finalizado', 'Cancelado')
              AND COALESCE(p.estado_logistico, '') NOT IN ('ENTREGADO', 'ENTREGADO_DEPOSITO', 'ESPERANDO_TRANSFERENCIA', 'CORTE_VENCIDO_SIN_PAGO', 'SUSPENDIDO_NODO')
              AND p.factura_id IS NULL
              AND p.id_factura_lomasoft IS NULL
              AND (p.comprobante_lomasoft IS NULL OR BTRIM(p.comprobante_lomasoft) = '')
              AND COALESCE(pd.es_saldo_ingrediente, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.nodos_pedidos_vecinos npv
                  WHERE npv.presupuesto_id_local = p.id
                    AND (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              )
            ORDER BY p.fecha ASC, p.id ASC
        `),
        // 3. Ingredientes e insumos en planta (stock abierto + bultos cerrados)
        db.query(`
            WITH lotes_ing AS (
                SELECT
                    d.destino_id::int AS ing_id,
                    SUM(GREATEST(d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0), 0))::numeric AS bultos_cerrados,
                    SUM(
                        GREATEST(d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0), 0)
                        * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))
                    )::numeric AS qty_cerrada
                FROM public.bunker_lotes_destinos d
                WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION'
                  AND d.destino_id ~ '^[0-9]+$'
                GROUP BY d.destino_id::int
            )
            SELECT
                i.id,
                i.nombre,
                i.unidad_medida,
                COALESCE(i.es_insumo, false) AS es_insumo,
                COALESCE(i.rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente,
                (CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END)::numeric AS qty_abierta,
                COALESCE(l.bultos_cerrados, 0)::numeric AS bultos_cerrados,
                COALESCE(l.qty_cerrada, 0)::numeric AS qty_cerrada,
                ((CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END) + COALESCE(l.qty_cerrada, 0))::numeric AS qty_total,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    (SELECT ba_j.porcentaje_iva FROM public.ingrediente_bunker_articulos iba_j
                     JOIN public.bunker_articulos ba_j ON LOWER(TRIM(ba_j.articulo_id)) = LOWER(TRIM(iba_j.bunker_articulo_id))
                     WHERE iba_j.ingrediente_id = i.id AND ba_j.porcentaje_iva IS NOT NULL
                     ORDER BY iba_j.created_at DESC LIMIT 1),
                    (SELECT ba_f.porcentaje_iva FROM public.receta_ingredientes ri_f
                     JOIN public.recetas r_f ON r_f.id = ri_f.receta_id
                     JOIN public.bunker_articulos ba_f ON LOWER(TRIM(ba_f.articulo_id)) = LOWER(TRIM(r_f.articulo_numero))
                     WHERE ri_f.ingrediente_id = i.id AND COALESCE(i.es_insumo, false) = false
                       AND COALESCE(ba_f.familia_id, 0) <> 42 AND ba_f.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.ingredientes i
            LEFT JOIN lotes_ing l ON l.ing_id = i.id
            WHERE ((CASE WHEN COALESCE(i.stock_actual, 0) > 0.0001 THEN COALESCE(i.stock_actual, 0) ELSE 0 END) + COALESCE(l.qty_cerrada, 0)) > 0.0001
            ORDER BY i.id
        `),
        // 4A. WIP carros abiertos con egresos en stock_ventas_movimientos
        db.query(`
            SELECT
                cp.id AS carro_id,
                cp.linea_negocio,
                COALESCE(u.nombre_completo, 'Colaborador') AS usuario_nombre,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                ABS(svm.cantidad)::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.carros_produccion cp
            JOIN public.stock_ventas_movimientos svm ON svm.carro_id = cp.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(svm.articulo_numero))
            LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
            WHERE cp.fecha_confirmacion IS NULL
              AND svm.cantidad < 0
              AND LOWER(COALESCE(svm.tipo, '')) LIKE '%egreso%'
            ORDER BY cp.id DESC, ba.articulo_id
        `),
        // 4B. WIP carros abiertos con egresos en ingredientes_movimientos
        db.query(`
            SELECT
                cp.id AS carro_id,
                COALESCE(u.nombre_completo, 'Colaborador') AS usuario_nombre,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                ABS(im.kilos)::numeric AS cantidad,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.carros_produccion cp
            JOIN public.ingredientes_movimientos im ON im.carro_id = cp.id
            JOIN public.ingredientes i ON i.id = im.ingrediente_id
            LEFT JOIN public.usuarios u ON u.id = cp.usuario_id
            WHERE cp.fecha_confirmacion IS NULL
              AND im.kilos < 0
            ORDER BY cp.id DESC, i.id
        `),
        // 4C. Stock domiciliario positivo en colaboradores (ingredientes_stock_usuarios)
        db.query(`
            SELECT
                isu.usuario_id,
                COALESCE(u.nombre_completo, 'Usuario #' || isu.usuario_id) AS usuario_nombre,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                SUM(isu.cantidad)::numeric AS saldo,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                COALESCE(
                    (SELECT ba_v.porcentaje_iva FROM public.bunker_articulos ba_v
                     WHERE i.articulo_vinculado_numero IS NOT NULL
                       AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                       AND ba_v.porcentaje_iva IS NOT NULL LIMIT 1),
                    21.00
                )::numeric AS iva_pct
            FROM public.ingredientes_stock_usuarios isu
            JOIN public.ingredientes i ON i.id = isu.ingrediente_id
            LEFT JOIN public.usuarios u ON u.id = isu.usuario_id
            GROUP BY isu.usuario_id, u.nombre_completo, i.id, i.nombre, i.es_insumo, i.costo_patron, i.articulo_vinculado_numero
            HAVING SUM(isu.cantidad) > 0.0001
            ORDER BY isu.usuario_id, i.id
        `),
        // 5A. En tránsito B2B (facturado y descontado, aún no entregado/anulado)
        db.query(`
            SELECT
                p.id AS presupuesto_id,
                p.fecha,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, p.id_cliente::text) AS cliente,
                p.estado,
                COALESCE(p.estado_logistico, 'PENDIENTE') AS estado_logistico,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                pd.cantidad::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.presupuestos p
            JOIN public.factura_facturas ff ON ff.id = p.factura_id
            JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(pd.articulo))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(pd.articulo))
            LEFT JOIN public.clientes c ON c.cliente_id::text = p.id_cliente::text
            WHERE COALESCE(LOWER(p.tipo_comprobante), '') <> 'orden de retiro'
              AND COALESCE(UPPER(ff.estado), '') NOT IN ('ANULADA', 'RECHAZADA', 'BORRADOR')
              AND COALESCE(ff.stock_descontado, true) = true
              AND COALESCE(LOWER(p.estado), '') NOT IN ('entregado', 'anulado', 'anulado por el cliente', 'cancelado')
              AND COALESCE(LOWER(p.estado_logistico), '') NOT IN ('entregado', 'entregado_deposito', 'omitido')
              AND COALESCE(pd.es_saldo_ingrediente, false) = false
              AND NOT EXISTS (
                  SELECT 1 FROM public.nodos_pedidos_vecinos npv
                  WHERE npv.presupuesto_id_local = p.id
                    AND (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              )
            ORDER BY p.fecha DESC, p.id DESC
        `),
        // 5B. En tránsito Nodos Vecinos (stock descontado en depósito/fulfillment, aún no entregado)
        db.query(`
            SELECT
                npv.id AS pedido_id,
                npv.codigo_pedido,
                npv.estado_operativo,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                npi.cantidad::numeric AS cantidad,
                COALESCE(NULLIF(ba.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.nodos_pedidos_items npi ON npi.pedido_id = npv.id
            LEFT JOIN public.nodos_articulos_catalogo nac ON nac.id = npi.articulo_catalogo_id
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(COALESCE(NULLIF(BTRIM(npi.sku_nodo), ''), nac.sku_nodo)))
            WHERE (COALESCE(npv.stock_descontado_deposito, false) = true OR COALESCE(npv.stock_descontado_fulfillment, false) = true)
              AND COALESCE(npv.es_simulacion, false) = false
              AND COALESCE(UPPER(npv.estado_operativo), '') NOT IN ('ENTREGADO', 'ANULADO', 'CANCELADO')
            ORDER BY npv.id DESC
        `),
        // 6A. Mantenimiento / Cuarentena Búnker (solo registros realmente VIVOS, excluye descartes/históricos)
        db.query(`
            SELECT
                mm.id AS mov_id,
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), NULLIF(BTRIM(ba.descripcion), ''), ba.articulo_id) AS descripcion,
                mm.cantidad::numeric AS stock_mantenimiento,
                COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 0)::numeric AS kilos_unidad,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base,
                COALESCE(ba.porcentaje_iva, 21.00)::numeric AS porcentaje_iva,
                mm.tipo_movimiento,
                mm.estado
            FROM public.mantenimiento_movimientos mm
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(mm.articulo_numero))
                OR (ba.codigo_barras IS NOT NULL AND BTRIM(ba.codigo_barras) <> '' AND BTRIM(ba.codigo_barras) = BTRIM(mm.articulo_numero))
            LEFT JOIN public.stock_real_consolidado src
                ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE mm.articulo_numero IS NOT NULL
              AND BTRIM(mm.articulo_numero) <> ''
              AND mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0.0001
            ORDER BY mm.id DESC
        `),
        // 6B. Mantenimiento / Cuarentena Ingredientes
        db.query(`
            SELECT
                mm.id AS mov_id,
                i.id AS ingrediente_id,
                i.nombre AS descripcion,
                COALESCE(i.es_insumo, false) AS es_insumo,
                mm.cantidad::numeric AS cantidad,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron,
                21.00::numeric AS iva_pct
            FROM public.mantenimiento_movimientos mm
            JOIN public.ingredientes i ON i.id = mm.ingrediente_id
            WHERE mm.ingrediente_id IS NOT NULL
              AND mm.estado IN ('PENDIENTE', 'CONCILIADO', 'BORRADOR', 'EN_TRATAMIENTO')
              AND mm.tipo_movimiento IN ('INGRESO', 'TRASLADO_INTERNO_VENTAS', 'TRASLADO_INTERNO_INGREDIENTES', 'RETORNO_TRATAMIENTO', 'RETIRO_TRATAMIENTO')
              AND mm.cantidad > 0.0001
            ORDER BY mm.id DESC
        `),
        // 7A. Negativos Búnker (< -0.01)
        db.query(`
            SELECT
                ba.articulo_id,
                COALESCE(NULLIF(BTRIM(ba.descripcion_generada), ''), ba.articulo_id) AS descripcion,
                src.stock_consolidado::numeric AS stock_consolidado,
                COALESCE(ba.costo_base, 0)::numeric AS costo_base
            FROM public.stock_real_consolidado src
            INNER JOIN public.bunker_articulos ba
                ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(src.articulo_numero))
            WHERE src.stock_consolidado < -0.01
            ORDER BY src.stock_consolidado ASC
        `),
        // 7B. Negativos Ingredientes (< -0.01)
        db.query(`
            SELECT
                i.id,
                i.nombre AS descripcion,
                i.stock_actual::numeric AS stock_actual,
                COALESCE(i.costo_patron, 0)::numeric AS costo_patron
            FROM public.ingredientes i
            WHERE i.stock_actual < -0.01
            ORDER BY i.stock_actual ASC
        `)
    ]);

    const itemsPorBolsillo = {
        LDN1_COMPRA_DIRECTA: [],
        LDN2_PRODUCCION_PROPIA: [],
        INGREDIENTES_PLANTA: [],
        WIP_EXTERNO_SATELITE: [],
        EN_TRANSITO: []
    };
    const mantenimientoItems = [];

    const resumenBolsillos = {
        LDN1_COMPRA_DIRECTA: crearResumenVacio(BOLSILLOS_META.LDN1_COMPRA_DIRECTA),
        LDN2_PRODUCCION_PROPIA: {
            ...crearResumenVacio(BOLSILLOS_META.LDN2_PRODUCCION_PROPIA),
            desglose_lineas: {}
        },
        INGREDIENTES_PLANTA: {
            ...crearResumenVacio(BOLSILLOS_META.INGREDIENTES_PLANTA),
            materia_prima: crearResumenVacio({ nombre: 'Materia Prima Alimenticia' }),
            insumos_envases: crearResumenVacio({ nombre: 'Insumos / Envases / Bolsas' })
        },
        WIP_EXTERNO_SATELITE: {
            ...crearResumenVacio(BOLSILLOS_META.WIP_EXTERNO_SATELITE),
            wip_carros: crearResumenVacio({ nombre: 'WIP Carros Externos Abiertos' }),
            satelite_usuarios: crearResumenVacio({ nombre: 'Stock Domiciliario Colaboradores' })
        },
        EN_TRANSITO: {
            ...crearResumenVacio(BOLSILLOS_META.EN_TRANSITO),
            facturado_o_nodos: crearResumenVacio({ nombre: 'Facturado / Nodos despachados' }),
            separado_sin_facturar: crearResumenVacio({ nombre: 'Separado / En Camioneta sin facturar' })
        }
    };
    const resumenMantenimiento = crearResumenVacio({
        key: 'MANTENIMIENTO',
        nombre: 'Cuarentena / Mantenimiento (Apartado)'
    });

    const salud = {
        sin_costo: [],
        stocks_negativos: [],
        desfasaje_receta: []
    };

    // Índice de stock físico disponible por SKU para reclasificar pedidos ya separados sin doble conteo
    const stockDisponiblePorSku = new Map();
    const rowBunkerPorSku = new Map();
    for (const row of bunkerStockRes.rows) {
        const skuKey = String(row.articulo_id || '').trim().toUpperCase();
        stockDisponiblePorSku.set(skuKey, Number(row.stock_consolidado || 0));
        rowBunkerPorSku.set(skuKey, row);
    }

    // Separar presupuestos sin facturar en:
    //  Grupo A: Pedido_Listo / En_Camino / En_Reparto o ruta activa -> pasa a Bolsillo 5 y se resta de Estantería Libre (0% doble conteo)
    //  Grupo B: Pendientes de armar -> permanecen en Estantería Libre y se muestran como nota informativa
    const itemsSeparadosEnTransito = [];
    const reservasResumen = {
        total_neto: 0,
        total_con_iva: 0,
        total_kilos: 0,
        cantidad_pedidos: 0,
        pedido_listo_neto: 0,
        pedido_listo_con_iva: 0,
        pedido_listo_kilos: 0,
        pedido_listo_pedidos: 0,
        pedidos: []
    };
    const reservasPorPedido = new Map();

    for (const r of reservasSinFacturarRes.rows) {
        const rutaEstado = String(r.ruta_estado || '').trim().toUpperCase();
        const rutaActiva = r.id_ruta !== null && r.id_ruta !== undefined && !['FINALIZADA', 'CANCELADA', 'COMPLETADA'].includes(rutaEstado);
        const seq = String(r.secuencia || '').trim();
        const esSeparadoOEnRuta = ['Pedido_Listo', 'En_Camino', 'En_Reparto'].includes(seq) || rutaActiva;

        const qtyPed = Number(r.cantidad || 0);
        const skuKey = String(r.articulo_id || '').trim().toUpperCase();

        if (esSeparadoOEnRuta && qtyPed > 0.0001) {
            const dispActual = Number(stockDisponiblePorSku.get(skuKey) || 0);
            const qtyTransferible = round4(Math.min(qtyPed, dispActual));
            if (qtyTransferible > 0.0001) {
                stockDisponiblePorSku.set(skuKey, round4(dispActual - qtyTransferible));
                const bunkerRow = rowBunkerPorSku.get(skuKey);
                itemsSeparadosEnTransito.push({
                    presupuesto_id: Number(r.presupuesto_id),
                    cliente: r.cliente,
                    secuencia: seq || 'Pedido_Listo',
                    id_ruta: r.id_ruta,
                    articulo_id: r.articulo_id,
                    descripcion: r.descripcion,
                    cantidad: qtyTransferible,
                    kilos_unidad: bunkerRow ? Number(bunkerRow.kilos_unidad || 0) : Number(r.kilos_unidad || 0),
                    costo_base: bunkerRow ? Number(bunkerRow.costo_base || 0) : Number(r.costo_base || 0),
                    porcentaje_iva: bunkerRow ? Number(bunkerRow.porcentaje_iva || 21) : Number(r.porcentaje_iva || 21)
                });
            }
            continue;
        }

        const ku = Number(r.kilos_unidad || 0);
        const neto = round2(qtyPed * Number(r.costo_base || 0));
        const iva = round2(neto * (normalizarAlicuotaIva(r.porcentaje_iva) / 100));
        const conIva = round2(neto + iva);
        const kg = round3(qtyPed * ku);

        reservasResumen.total_neto = round2(reservasResumen.total_neto + neto);
        reservasResumen.total_con_iva = round2(reservasResumen.total_con_iva + conIva);
        reservasResumen.total_kilos = round3(reservasResumen.total_kilos + kg);

        const pid = Number(r.presupuesto_id);
        if (!reservasPorPedido.has(pid)) {
            reservasPorPedido.set(pid, {
                presupuesto_id: pid,
                fecha: r.fecha,
                cliente: r.cliente,
                secuencia: seq,
                estado_logistico: r.estado_logistico,
                neto: 0,
                con_iva: 0,
                kilos: 0,
                items_count: 0
            });
        }
        const ped = reservasPorPedido.get(pid);
        ped.neto = round2(ped.neto + neto);
        ped.con_iva = round2(ped.con_iva + conIva);
        ped.kilos = round3(ped.kilos + kg);
        ped.items_count += 1;
    }
    reservasResumen.pedidos = Array.from(reservasPorPedido.values());
    reservasResumen.cantidad_pedidos = reservasResumen.pedidos.length;
    resumenBolsillos.LDN1_COMPRA_DIRECTA.nota_reservas_sin_facturar = reservasResumen;

    // Procesar Bolsillos 1 y 2 (Búnker Estantería Libre)
    for (const row of bunkerStockRes.rows) {
        const stTotal = Number(row.stock_consolidado || 0);
        const skuKey = String(row.articulo_id || '').trim().toUpperCase();
        const stLibre = round4(Number(stockDisponiblePorSku.get(skuKey) || 0));
        const ku = Number(row.kilos_unidad || 0);
        const costoBase = Number(row.costo_base || 0);
        const iva = Number(row.porcentaje_iva || 21);
        const cls = clasificarArticuloLdn(indiceLdn, row.articulo_id);
        const ldnNum = Number(cls?.ldn || 1);
        const esWipEstanteria = String(cls?.tipo_estructura || '').startsWith('WIP_');

        if (costoBase <= 0) {
            const msgTxt = `Falta cargar costo en "${row.descripcion}": hay ${fmtArNum(stTotal, 2)} u. en depósito pero su ficha figura en $0,00.`;
            salud.sin_costo.push({
                origen: 'BUNKER',
                codigo: row.articulo_id,
                descripcion: row.descripcion,
                stock: round4(stTotal),
                unidad: 'u.',
                titulo_humano: msgTxt,
                explicacion_humana: '',
                url_accion: 'http://localhost:3005/pages/bunker.html',
                label_accion: 'Ir a Búnker'
            });
        }

        const costoReceta = Number(row.costo_receta || 0);
        if (
            row.receta_id &&
            costoReceta > 0 &&
            String(row.modo_abastecimiento || 'AUTO').toUpperCase() !== 'COMPRA_DIRECTA'
        ) {
            const desvio = Math.abs(costoBase - costoReceta) / costoReceta;
            if (desvio > 0.25) {
                const desvioPct = round2(((costoBase - costoReceta) / costoReceta) * 100);
                const msgTxt = `Costo viejo en "${row.descripcion}": la ficha guarda ${fmtArMoney(costoBase)} pero hoy producirla según su receta cuesta ${fmtArMoney(costoReceta)}.`;
                salud.desfasaje_receta.push({
                    codigo: row.articulo_id,
                    descripcion: row.descripcion,
                    costo_base: round2(costoBase),
                    costo_receta: round2(costoReceta),
                    desvio_pct: desvioPct,
                    titulo_humano: msgTxt,
                    explicacion_humana: '',
                    url_accion: 'http://localhost:3005/pages/bunker.html',
                    label_accion: 'Ir a Búnker'
                });
            }
        }

        if (stLibre <= 0.0001) {
            continue;
        }

        if (ldnNum === 1 && !esWipEstanteria) {
            const item = construirItemContable({
                bolsillo: 'LDN1_COMPRA_DIRECTA',
                codigo_o_id: row.articulo_id,
                descripcion: row.descripcion,
                ldn_o_subtipo: 'LDN 1',
                cantidad: stLibre,
                unidad: 'u.',
                kilos_equivalentes: stLibre * ku,
                costo_unitario_neto: costoBase,
                alicuota_iva: iva
            });
            itemsPorBolsillo.LDN1_COMPRA_DIRECTA.push(item);
            acumularItemEnResumen(resumenBolsillos.LDN1_COMPRA_DIRECTA, item);
        } else {
            const subtipo = esWipEstanteria ? 'WIP Estantería' : `LDN ${ldnNum}`;
            const item = construirItemContable({
                bolsillo: 'LDN2_PRODUCCION_PROPIA',
                codigo_o_id: row.articulo_id,
                descripcion: row.descripcion,
                ldn_o_subtipo: subtipo,
                cantidad: stLibre,
                unidad: 'u.',
                kilos_equivalentes: stLibre * ku,
                costo_unitario_neto: costoBase,
                alicuota_iva: iva
            });
            itemsPorBolsillo.LDN2_PRODUCCION_PROPIA.push(item);
            acumularItemEnResumen(resumenBolsillos.LDN2_PRODUCCION_PROPIA, item);

            if (!resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo]) {
                resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo] = crearResumenVacio({ nombre: subtipo });
            }
            acumularItemEnResumen(resumenBolsillos.LDN2_PRODUCCION_PROPIA.desglose_lineas[subtipo], item);
        }
    }

    // Procesar Bolsillo 3 (Ingredientes e Insumos en Planta)
    for (const row of ingredientesStockRes.rows) {
        const qty = Number(row.qty_total || 0);
        const costoPatron = Number(row.costo_patron || 0);
        const esInsumo = Boolean(row.es_insumo);

        if (costoPatron <= 0) {
            const unTxt = esInsumo ? 'u.' : 'kg';
            const msgTxt = `Falta cargar costo en Ingrediente "${row.nombre}": hay ${fmtArNum(qty, 2)} ${unTxt} en depósito pero figura en $0,00.`;
            salud.sin_costo.push({
                origen: 'INGREDIENTE',
                codigo: `#${row.id}`,
                descripcion: row.nombre,
                stock: round4(qty),
                unidad: unTxt,
                titulo_humano: msgTxt,
                explicacion_humana: '',
                url_accion: 'http://localhost:3002/pages/ingredientes.html',
                label_accion: 'Ir a Ingredientes'
            });
        }

        const subtipo = esInsumo
            ? 'Insumo / Envase'
            : (row.rol_ingrediente === 'PUENTE_ELABORADO' ? 'Puente / Mix' : 'Materia Prima');

        const item = construirItemContable({
            bolsillo: 'INGREDIENTES_PLANTA',
            codigo_o_id: `#${row.id}`,
            descripcion: row.nombre,
            ldn_o_subtipo: subtipo,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: costoPatron,
            alicuota_iva: Number(row.iva_pct || 21),
            meta: {
                qty_abierta: round4(row.qty_abierta),
                bultos_cerrados: round2(row.bultos_cerrados),
                qty_cerrada: round4(row.qty_cerrada)
            }
        });
        itemsPorBolsillo.INGREDIENTES_PLANTA.push(item);
        acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA, item);
        if (esInsumo) {
            acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA.insumos_envases, item);
        } else {
            acumularItemEnResumen(resumenBolsillos.INGREDIENTES_PLANTA.materia_prima, item);
        }
    }

    // Procesar Bolsillo 4 (WIP Carros Abiertos + Stock Satélite Colaboradores)
    for (const row of wipCarrosBunkerRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `${row.articulo_id} (C#${row.carro_id})`,
            descripcion: `${row.descripcion} · Carro #${row.carro_id} (${row.usuario_nombre})`,
            ldn_o_subtipo: `WIP Carro #${row.carro_id}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.wip_carros, item);
    }

    for (const row of wipCarrosIngRes.rows) {
        const qty = Number(row.cantidad || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `#${row.ingrediente_id} (C#${row.carro_id})`,
            descripcion: `${row.descripcion} · Carro #${row.carro_id} (${row.usuario_nombre})`,
            ldn_o_subtipo: `WIP Carro #${row.carro_id}`,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.wip_carros, item);
    }

    for (const row of sateliteUsuariosRes.rows) {
        const qty = Number(row.saldo || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'WIP_EXTERNO_SATELITE',
            codigo_o_id: `#${row.ingrediente_id} (U#${row.usuario_id})`,
            descripcion: `${row.descripcion} · Domicilio ${row.usuario_nombre}`,
            ldn_o_subtipo: `Satélite · ${row.usuario_nombre}`,
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        itemsPorBolsillo.WIP_EXTERNO_SATELITE.push(item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE, item);
        acumularItemEnResumen(resumenBolsillos.WIP_EXTERNO_SATELITE.satelite_usuarios, item);
    }

    // Procesar Bolsillo 5 (Mercadería Separada / En Camioneta / En Tránsito)
    for (const row of transitoB2BRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${row.articulo_id} (P#${row.presupuesto_id})`,
            descripcion: `${row.descripcion} · Presup. #${row.presupuesto_id} (${row.cliente})`,
            ldn_o_subtipo: `Facturado · ${row.estado_logistico}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.facturado_o_nodos, item);
    }

    for (const row of transitoNodosRes.rows) {
        const qty = Number(row.cantidad || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${row.articulo_id} (${row.codigo_pedido || row.pedido_id})`,
            descripcion: `${row.descripcion} · Nodo ${row.codigo_pedido || row.pedido_id}`,
            ldn_o_subtipo: `Nodo · ${row.estado_operativo}`,
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.facturado_o_nodos, item);
    }

    for (const sep of itemsSeparadosEnTransito) {
        const ku = Number(sep.kilos_unidad || 0);
        const subtipoSep = sep.id_ruta
            ? `En Camioneta · Ruta #${sep.id_ruta} (s/facturar)`
            : `Separado · ${sep.secuencia} (s/facturar)`;
        const item = construirItemContable({
            bolsillo: 'EN_TRANSITO',
            codigo_o_id: `${sep.articulo_id} (P#${sep.presupuesto_id})`,
            descripcion: `${sep.descripcion} · Presup. #${sep.presupuesto_id} (${sep.cliente})`,
            ldn_o_subtipo: subtipoSep,
            cantidad: sep.cantidad,
            unidad: 'u.',
            kilos_equivalentes: sep.cantidad * ku,
            costo_unitario_neto: Number(sep.costo_base || 0),
            alicuota_iva: Number(sep.porcentaje_iva || 21),
            meta: {
                origen_transito: 'SEPARADO_SIN_FACTURAR',
                presupuesto_id: sep.presupuesto_id
            }
        });
        itemsPorBolsillo.EN_TRANSITO.push(item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO, item);
        acumularItemEnResumen(resumenBolsillos.EN_TRANSITO.separado_sin_facturar, item);
    }

    // Procesar Apartado Cuarentena / Mantenimiento (NO suma al Total Sano)
    for (const row of mantBunkerRes.rows) {
        const qty = Number(row.stock_mantenimiento || 0);
        const ku = Number(row.kilos_unidad || 0);
        const item = construirItemContable({
            bolsillo: 'MANTENIMIENTO',
            codigo_o_id: row.articulo_id,
            descripcion: row.descripcion,
            ldn_o_subtipo: 'Cuarentena Búnker',
            cantidad: qty,
            unidad: 'u.',
            kilos_equivalentes: qty * ku,
            costo_unitario_neto: Number(row.costo_base || 0),
            alicuota_iva: Number(row.porcentaje_iva || 21)
        });
        mantenimientoItems.push(item);
        acumularItemEnResumen(resumenMantenimiento, item);
    }

    for (const row of mantIngRes.rows) {
        const qty = Number(row.cantidad || 0);
        const esInsumo = Boolean(row.es_insumo);
        const item = construirItemContable({
            bolsillo: 'MANTENIMIENTO',
            codigo_o_id: `#${row.ingrediente_id}`,
            descripcion: row.descripcion,
            ldn_o_subtipo: 'Cuarentena Ingrediente',
            cantidad: qty,
            unidad: esInsumo ? 'u.' : 'kg',
            kilos_equivalentes: esInsumo ? 0 : qty,
            unidades_insumos: esInsumo ? qty : 0,
            costo_unitario_neto: Number(row.costo_patron || 0),
            alicuota_iva: Number(row.iva_pct || 21)
        });
        mantenimientoItems.push(item);
        acumularItemEnResumen(resumenMantenimiento, item);
    }

    // Negativos relevantes para Semáforo Salud Contable
    for (const row of negBunkerRes.rows) {
        const st = Number(row.stock_consolidado || 0);
        const imp = round2(st * Number(row.costo_base || 0));
        const msgTxt = `Falta ajustar stock en "${row.descripcion}": figura en ${fmtArNum(st, 2)} u. (se registró alguna salida antes de cargar el ingreso real).`;
        salud.stocks_negativos.push({
            origen: 'BUNKER',
            codigo: row.articulo_id,
            descripcion: row.descripcion,
            stock: round4(st),
            unidad: 'u.',
            impacto_neto: imp,
            titulo_humano: msgTxt,
            explicacion_humana: '',
            url_accion: 'http://localhost:3005/pages/bunker.html',
            label_accion: 'Ir a Búnker'
        });
    }
    for (const row of negIngRes.rows) {
        const st = Number(row.stock_actual || 0);
        const imp = round2(st * Number(row.costo_patron || 0));
        const msgTxt = `Falta ajustar stock en Ingrediente "${row.descripcion}": figura en ${fmtArNum(st, 2)} kg (se usó en recetas un poco más de lo que figuraba cargado).`;
        salud.stocks_negativos.push({
            origen: 'INGREDIENTE',
            codigo: `#${row.id}`,
            descripcion: row.descripcion,
            stock: round4(st),
            unidad: 'kg',
            impacto_neto: imp,
            titulo_humano: msgTxt,
            explicacion_humana: '',
            url_accion: 'http://localhost:3002/pages/ingredientes.html',
            label_accion: 'Ir a Ingredientes'
        });
    }

    // Totales Generales de Mercadería Sana (suma exacta de los 5 bolsillos)
    const totalesSano = crearResumenVacio({ nombre: 'TOTAL CAPITAL SANO EN MERCADERÍA' });
    for (const key of Object.keys(BOLSILLOS_META)) {
        const r = resumenBolsillos[key];
        totalesSano.items_count += r.items_count;
        totalesSano.kilos = round3(totalesSano.kilos + r.kilos);
        totalesSano.unidades_insumos = round2(totalesSano.unidades_insumos + r.unidades_insumos);
        totalesSano.neto_sin_iva = round2(totalesSano.neto_sin_iva + r.neto_sin_iva);
        totalesSano.iva_105 = round2(totalesSano.iva_105 + r.iva_105);
        totalesSano.iva_21 = round2(totalesSano.iva_21 + r.iva_21);
        totalesSano.iva_otros = round2(totalesSano.iva_otros + r.iva_otros);
    }
    totalesSano.iva_total = round2(totalesSano.iva_105 + totalesSano.iva_21 + totalesSano.iva_otros);
    totalesSano.total_con_iva = round2(totalesSano.neto_sin_iva + totalesSano.iva_total);

    // Ordenar ítems por subtotal_neto DESC y calcular % sobre el Capital Sano Neto
    const basePct = totalesSano.neto_sin_iva > 0 ? totalesSano.neto_sin_iva : 1;
    for (const key of Object.keys(itemsPorBolsillo)) {
        itemsPorBolsillo[key].sort((a, b) => b.subtotal_neto - a.subtotal_neto);
        for (const it of itemsPorBolsillo[key]) {
            it.porcentaje_total = round2((it.subtotal_neto / basePct) * 100);
        }
    }
    mantenimientoItems.sort((a, b) => b.subtotal_neto - a.subtotal_neto);

    const avisosNumerados = [
        ...salud.sin_costo.map((x) => ({ tipo: 'sin_costo', texto: x.titulo_humano, url_accion: x.url_accion, label_accion: x.label_accion })),
        ...salud.stocks_negativos.map((x) => ({ tipo: 'stocks_negativos', texto: x.titulo_humano, url_accion: x.url_accion, label_accion: x.label_accion })),
        ...salud.desfasaje_receta.map((x) => ({ tipo: 'desfasaje_receta', texto: x.titulo_humano, url_accion: x.url_accion, label_accion: x.label_accion }))
    ].map((av, idx) => ({ numero: idx + 1, ...av }));

    const nivelSalud = salud.sin_costo.length > 0
        ? 'CRITICO'
        : ((salud.stocks_negativos.length > 0 || salud.desfasaje_receta.length > 0) ? 'ADVERTENCIA' : 'OK');

    const totalDeudoresConNodos = round2(cuentasPorCobrar.total_deudores + saldosTiendasNodos.total_deudores);
    const totalActivosPatrimonial = round2(
        disponibilidades.total + totalDeudoresConNodos + totalesSano.neto_sin_iva
    );
    const totalActivosFinanciero = round2(
        disponibilidades.total + totalDeudoresConNodos + totalesSano.total_con_iva
    );

    const motorhomeConectado = pasivoMotorhome.estado_fuente === 'MOTORHOME_LIVE';
    const pasivoProveedoresDeudor = motorhomeConectado ? pasivoMotorhome.pasivo_proveedores_deudor : 0;
    const anticiposClientesTotal = round2(cuentasPorCobrar.total_saldos_a_favor || 0);
    const pasivoTiendasNodosTotal = round2(saldosTiendasNodos.total_pasivo || 0);
    const totalPasivos = round2(pasivoProveedoresDeudor + anticiposClientesTotal + pasivoTiendasNodosTotal);
    const basePctPasivos = totalPasivos > 0 ? totalPasivos : 1;

    const proveedoresDeudoresEnriquecidos = (pasivoMotorhome.proveedores_deudores || []).map((p) => ({
        ...p,
        porcentaje_pasivo: totalPasivos > 0 ? round2((p.monto / basePctPasivos) * 100) : 0
    }));
    const anticiposClientesEnriquecidos = (cuentasPorCobrar.clientes_a_favor || []).map((c) => {
        const montoPasivo = round2(Math.abs(Number(c.saldo || 0)));
        return {
            ...c,
            monto_pasivo: montoPasivo,
            porcentaje_pasivo: totalPasivos > 0 ? round2((montoPasivo / basePctPasivos) * 100) : 0
        };
    });
    const tiendasNodosEnriquecidas = (saldosTiendasNodos.items_pasivo || []).map((t) => ({
        ...t,
        porcentaje_pasivo: totalPasivos > 0 ? round2((t.monto_pasivo / basePctPasivos) * 100) : 0
    }));

    const pasivos = {
        total: totalPasivos,
        habilitado: true,
        estado_fuente: pasivoMotorhome.estado_fuente,
        motorhome_conectado: motorhomeConectado,
        leyenda_pendiente: 'Pendiente sumar en próxima etapa: Posición impositiva / Gastos devengados',
        proveedores_motorhome: {
            ...pasivoMotorhome,
            proveedores_deudores: proveedoresDeudoresEnriquecidos
        },
        anticipos_clientes: {
            total: anticiposClientesTotal,
            cantidad: anticiposClientesEnriquecidos.length,
            items: anticiposClientesEnriquecidos
        },
        tiendas_nodos: {
            total: pasivoTiendasNodosTotal,
            comisiones_pendientes: round2(saldosTiendasNodos.comisiones_pendientes || 0),
            custodia_vecinos: round2(saldosTiendasNodos.custodia_vecinos || 0),
            cantidad: tiendasNodosEnriquecidas.length,
            items: tiendasNodosEnriquecidas,
            deudores_total: round2(saldosTiendasNodos.total_deudores || 0),
            deudores_items: saldosTiendasNodos.items_deudores || []
        }
    };

    const patrimonioNetoPatrimonial = round2(totalActivosPatrimonial - totalPasivos);
    const patrimonioNetoFinanciero = round2(totalActivosFinanciero - totalPasivos);

    const resumenPatrimonial = {
        total_disponibilidades: disponibilidades.total,
        total_cuentas_por_cobrar: totalDeudoresConNodos,
        total_deudores_tiendas_nodos: round2(saldosTiendasNodos.total_deudores || 0),
        total_saldos_a_favor_clientes: cuentasPorCobrar.total_saldos_a_favor,
        neto_algebraico_clientes: cuentasPorCobrar.neto_algebraico,
        total_mercaderia_neto: totalesSano.neto_sin_iva,
        total_mercaderia_iva: totalesSano.iva_total,
        total_mercaderia_con_iva: totalesSano.total_con_iva,
        total_activos_patrimonial: totalActivosPatrimonial,
        total_activos_financiero: totalActivosFinanciero,
        total_pasivos: totalPasivos,
        total_pasivo_proveedores: pasivoProveedoresDeudor,
        total_pasivo_anticipos_clientes: anticiposClientesTotal,
        total_pasivo_tiendas_nodos: pasivoTiendasNodosTotal,
        total_pasivo_nodos_comisiones: round2(saldosTiendasNodos.comisiones_pendientes || 0),
        total_pasivo_nodos_custodia_vecinos: round2(saldosTiendasNodos.custodia_vecinos || 0),
        patrimonio_neto_patrimonial: patrimonioNetoPatrimonial,
        patrimonio_neto_financiero: patrimonioNetoFinanciero,
        patrimonio_neto_estimado: patrimonioNetoPatrimonial
    };

    return {
        fecha_calculo: new Date().toISOString(),
        resumen_patrimonial: resumenPatrimonial,
        disponibilidades,
        cuentas_por_cobrar: cuentasPorCobrar,
        pasivos,
        totales: totalesSano,
        bolsillos: resumenBolsillos,
        mantenimiento: resumenMantenimiento,
        items_por_bolsillo: {
            ...itemsPorBolsillo,
            MANTENIMIENTO: mantenimientoItems
        },
        salud_contable: {
            nivel: nivelSalud,
            total_alertas: avisosNumerados.length,
            avisos_numerados: avisosNumerados,
            ...salud
        }
    };
}

/**
 * Captura y persiste una Foto Patrimonial completa e inmutable (Disponibilidades + Clientes + Mercadería).
 */
async function capturarFotoPatrimonial(db, payload = {}, options = {}) {
    await asegurarTablasCapitalMercaderia(db);

    const periodoEtiqueta = String(payload.periodo_etiqueta || '').trim();
    if (!periodoEtiqueta) {
        const err = new Error('El campo "periodo_etiqueta" es obligatorio.');
        err.statusCode = 400;
        throw err;
    }

    const tipoCaptura = String(payload.tipo_captura || 'MANUAL').trim().toUpperCase();
    if (!['MANUAL', 'CIERRE_MENSUAL'].includes(tipoCaptura)) {
        const err = new Error('tipo_captura inválido. Permitidos: MANUAL, CIERRE_MENSUAL.');
        err.statusCode = 400;
        throw err;
    }

    let cotizacionUsd = null;
    if (payload.cotizacion_usd_referencia !== undefined && payload.cotizacion_usd_referencia !== null && String(payload.cotizacion_usd_referencia).trim() !== '') {
        const numUsd = Number(payload.cotizacion_usd_referencia);
        if (!Number.isFinite(numUsd) || numUsd <= 0) {
            const err = new Error('La cotización USD de referencia debe ser mayor a 0.');
            err.statusCode = 400;
            throw err;
        }
        cotizacionUsd = Number(numUsd.toFixed(4));
    }

    const nota = payload.nota ? String(payload.nota).trim() : null;
    const creadoPor = payload.creado_por ? String(payload.creado_por).trim().slice(0, 120) : 'Tesorería LAMDA';

    const monitor = await calcularMonitorVivoCapital(db, options);
    const forzarSinMotorhome = Boolean(payload.forzar_sin_motorhome);
    if (monitor.pasivos.estado_fuente !== 'MOTORHOME_LIVE' && !forzarSinMotorhome) {
        const err = new Error(
            'No se puede capturar la Foto Patrimonial porque Motorhome (Proveedores) está SIN CONEXIÓN. Reintentá en unos instantes o marcá la opción explícita para forzar la foto sin deuda de proveedores.'
        );
        err.statusCode = 503;
        err.code = 'MOTORHOME_SIN_CONEXION';
        throw err;
    }

    const t = monitor.totales;
    const rp = monitor.resumen_patrimonial;

    const resumenJson = {
        bolsillos: monitor.bolsillos,
        mantenimiento: monitor.mantenimiento,
        salud_contable: {
            nivel: monitor.salud_contable.nivel,
            total_alertas: monitor.salud_contable.total_alertas
        }
    };
    const resumenPatrimonialJson = {
        resumen_patrimonial: rp,
        disponibilidades: {
            total: monitor.disponibilidades.total,
            bancos_total: monitor.disponibilidades.bancos.total,
            bancos_cantidad: monitor.disponibilidades.bancos.cantidad,
            ultima_ingesta_creado_en: monitor.disponibilidades.bancos.ultima_ingesta_creado_en,
            cheques_total: monitor.disponibilidades.cheques_cartera.total,
            cheques_cantidad: monitor.disponibilidades.cheques_cartera.cantidad,
            cheques_origen: monitor.disponibilidades.cheques_cartera.origen
        },
        cuentas_por_cobrar: {
            total_deudores: monitor.cuentas_por_cobrar.total_deudores,
            cantidad_deudores: monitor.cuentas_por_cobrar.cantidad_deudores,
            total_saldos_a_favor: monitor.cuentas_por_cobrar.total_saldos_a_favor,
            cantidad_saldos_a_favor: monitor.cuentas_por_cobrar.cantidad_saldos_a_favor,
            neto_algebraico: monitor.cuentas_por_cobrar.neto_algebraico
        },
        pasivos: {
            total: monitor.pasivos.total,
            estado_fuente: monitor.pasivos.estado_fuente,
            forzado_sin_motorhome: forzarSinMotorhome,
            deuda_neta_ui: monitor.pasivos.proveedores_motorhome.deuda_neta_ui,
            pasivo_proveedores_deudor: monitor.pasivos.proveedores_motorhome.pasivo_proveedores_deudor,
            saldos_a_favor_proveedores: monitor.pasivos.proveedores_motorhome.saldos_a_favor_proveedores,
            proveedores_cantidad: monitor.pasivos.proveedores_motorhome.proveedores_deudores.length,
            anticipos_clientes_total: monitor.pasivos.anticipos_clientes.total,
            anticipos_clientes_cantidad: monitor.pasivos.anticipos_clientes.cantidad
        }
    };

    const filasDetalle = [];
    // 1. Bloque DISPONIBILIDADES (Cuentas Bancarias + Cheques en Cartera)
    for (const b of (monitor.disponibilidades.bancos.items || [])) {
        filasDetalle.push({
            bloque: 'DISPONIBILIDADES',
            bolsillo: 'BANCOS',
            codigo_o_id: `BCO-${b.id}`,
            descripcion: `${b.banco} (${b.tipo_cuenta || 'Cuenta'} · ${b.numero_cuenta || b.alias || b.id})`,
            ldn_o_subtipo: b.alias || 'Cuenta Bancaria',
            cantidad: 1,
            unidad: 'cta',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(b.saldo),
            alicuota_iva: 0,
            subtotal_neto: round2(b.saldo),
            subtotal_iva: 0,
            subtotal_con_iva: round2(b.saldo)
        });
    }
    for (const ch of (monitor.disponibilidades.cheques_cartera.items || [])) {
        filasDetalle.push({
            bloque: 'DISPONIBILIDADES',
            bolsillo: 'CHEQUES_CARTERA',
            codigo_o_id: `CH-${ch.numero_cheque || ch.id}`,
            descripcion: `${ch.librador_razon_social || 'Cheque'} (${ch.banco_emisor || 'Banco'} · Vto ${ch.fecha_pago || 's/d'})`,
            ldn_o_subtipo: ch.cliente_nombre ? `En Cartera · ${ch.cliente_nombre}` : 'En Cartera',
            cantidad: 1,
            unidad: 'chq',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(ch.importe),
            alicuota_iva: 0,
            subtotal_neto: round2(ch.importe),
            subtotal_iva: 0,
            subtotal_con_iva: round2(ch.importe)
        });
    }

    // 2. Bloque CUENTAS_POR_COBRAR (Deudores + Saldos a favor registrados aparte)
    for (const cl of (monitor.cuentas_por_cobrar.clientes_deudores || [])) {
        filasDetalle.push({
            bloque: 'CUENTAS_POR_COBRAR',
            bolsillo: 'CLIENTES_DEUDORES',
            codigo_o_id: String(cl.codigo_bunker_cliente || cl.bunker_cliente_id),
            descripcion: cl.cliente_nombre,
            ldn_o_subtipo: 'Saldo Deudor',
            cantidad: 1,
            unidad: 'cta',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(cl.saldo),
            alicuota_iva: 0,
            subtotal_neto: round2(cl.saldo),
            subtotal_iva: 0,
            subtotal_con_iva: round2(cl.saldo)
        });
    }
    for (const clFav of (monitor.cuentas_por_cobrar.clientes_a_favor || [])) {
        filasDetalle.push({
            bloque: 'CUENTAS_POR_COBRAR',
            bolsillo: 'CLIENTES_SALDO_FAVOR',
            codigo_o_id: String(clFav.codigo_bunker_cliente || clFav.bunker_cliente_id),
            descripcion: clFav.cliente_nombre,
            ldn_o_subtipo: 'Saldo a Favor Cliente (Anticipo)',
            cantidad: 1,
            unidad: 'cta',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(clFav.saldo),
            alicuota_iva: 0,
            subtotal_neto: round2(clFav.saldo),
            subtotal_iva: 0,
            subtotal_con_iva: round2(clFav.saldo)
        });
    }

    // 3. Bloque MERCADERIA (5 bolsillos + Cuarentena)
    for (const key of [...Object.keys(BOLSILLOS_META), 'MANTENIMIENTO']) {
        for (const it of (monitor.items_por_bolsillo[key] || [])) {
            filasDetalle.push({ ...it, bloque: 'MERCADERIA' });
        }
    }

    // 4. Bloque PASIVOS (Proveedores Motorhome + Anticipos / Saldos a Favor Clientes Búnker)
    for (const prov of (monitor.pasivos.proveedores_motorhome.proveedores_deudores || [])) {
        const descProv = prov.razon_social && prov.razon_social !== prov.nombre
            ? `${prov.nombre} (${prov.razon_social})`
            : prov.nombre;
        filasDetalle.push({
            bloque: 'PASIVOS',
            bolsillo: 'PROVEEDORES_MOTORHOME',
            codigo_o_id: `PROV-${prov.cuit || prov.proveedor_id}`.slice(0, 80),
            descripcion: descProv,
            ldn_o_subtipo: prov.categoria || 'Proveedor Motorhome',
            cantidad: 1,
            unidad: 'cta',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(prov.monto),
            alicuota_iva: 0,
            subtotal_neto: round2(prov.monto),
            subtotal_iva: 0,
            subtotal_con_iva: round2(prov.monto)
        });
    }
    for (const ant of (monitor.pasivos.anticipos_clientes.items || [])) {
        filasDetalle.push({
            bloque: 'PASIVOS',
            bolsillo: 'ANTICIPOS_CLIENTES',
            codigo_o_id: String(ant.codigo_bunker_cliente || ant.bunker_cliente_id),
            descripcion: ant.cliente_nombre,
            ldn_o_subtipo: 'Anticipo / Saldo a Favor Cliente',
            cantidad: 1,
            unidad: 'cta',
            kilos_equivalentes: 0,
            costo_unitario_neto: round2(ant.monto_pasivo),
            alicuota_iva: 0,
            subtotal_neto: round2(ant.monto_pasivo),
            subtotal_iva: 0,
            subtotal_con_iva: round2(ant.monto_pasivo)
        });
    }

    const tieneConnect = typeof db.connect === 'function';
    const client = tieneConnect ? await db.connect() : db;
    try {
        await client.query('BEGIN');

        const cabRes = await client.query(
            `INSERT INTO public.finanzas_fotos_patrimoniales_cabecera (
                periodo_etiqueta, tipo_captura, nota,
                total_neto_sin_iva, total_iva_105, total_iva_21, total_con_iva,
                total_kilos, total_unidades_insumos, valor_mantenimiento_neto,
                resumen_bolsillos_json, cotizacion_usd_referencia, creado_por,
                total_disponibilidades, total_cuentas_por_cobrar, total_saldos_a_favor_clientes,
                total_activos_patrimonial, total_activos_financiero, total_pasivos,
                patrimonio_neto_estimado, resumen_patrimonial_json
             ) VALUES (
                $1, $2, $3,
                $4, $5, $6, $7,
                $8, $9, $10,
                $11::jsonb, $12, $13,
                $14, $15, $16,
                $17, $18, $19,
                $20, $21::jsonb
             )
             RETURNING *`,
            [
                periodoEtiqueta.slice(0, 80),
                tipoCaptura,
                nota,
                t.neto_sin_iva,
                t.iva_105,
                t.iva_21,
                t.total_con_iva,
                t.kilos,
                t.unidades_insumos,
                monitor.mantenimiento.neto_sin_iva,
                JSON.stringify(resumenJson),
                cotizacionUsd,
                creadoPor,
                rp.total_disponibilidades,
                rp.total_cuentas_por_cobrar,
                rp.total_saldos_a_favor_clientes,
                rp.total_activos_patrimonial,
                rp.total_activos_financiero,
                rp.total_pasivos,
                rp.patrimonio_neto_estimado,
                JSON.stringify(resumenPatrimonialJson)
            ]
        );
        const cabecera = cabRes.rows[0];
        const fotoId = Number(cabecera.id);

        if (filasDetalle.length > 0) {
            const cols = [
                filasDetalle.map(() => fotoId),
                filasDetalle.map((r) => (r.bloque || 'MERCADERIA').slice(0, 40)),
                filasDetalle.map((r) => r.bolsillo),
                filasDetalle.map((r) => r.codigo_o_id.slice(0, 80)),
                filasDetalle.map((r) => r.descripcion),
                filasDetalle.map((r) => (r.ldn_o_subtipo || '').slice(0, 60)),
                filasDetalle.map((r) => r.cantidad),
                filasDetalle.map((r) => (r.unidad || 'u.').slice(0, 24)),
                filasDetalle.map((r) => r.kilos_equivalentes),
                filasDetalle.map((r) => r.costo_unitario_neto),
                filasDetalle.map((r) => r.alicuota_iva),
                filasDetalle.map((r) => r.subtotal_neto),
                filasDetalle.map((r) => r.subtotal_iva),
                filasDetalle.map((r) => r.subtotal_con_iva)
            ];

            await client.query(
                `INSERT INTO public.finanzas_fotos_patrimoniales_detalle (
                    foto_id, bloque, bolsillo, codigo_o_id, descripcion, ldn_o_subtipo,
                    cantidad, unidad, kilos_equivalentes, costo_unitario_neto,
                    alicuota_iva, subtotal_neto, subtotal_iva, subtotal_con_iva
                 )
                 SELECT * FROM UNNEST(
                    $1::bigint[], $2::varchar[], $3::varchar[], $4::varchar[], $5::text[], $6::varchar[],
                    $7::numeric[], $8::varchar[], $9::numeric[], $10::numeric[],
                    $11::numeric[], $12::numeric[], $13::numeric[], $14::numeric[]
                 )`,
                cols
            );
        }

        await client.query('COMMIT');
        return {
            cabecera,
            total_filas_detalle: filasDetalle.length
        };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw err;
    } finally {
        if (tieneConnect && typeof client.release === 'function') {
            client.release();
        }
    }
}

/**
 * Lista todas las fotos patrimoniales con comparación automática contra la foto anterior.
 */
async function listarFotosPatrimoniales(db) {
    await asegurarTablasCapitalMercaderia(db);
    const res = await db.query(`
        SELECT *
        FROM public.finanzas_fotos_patrimoniales_cabecera
        ORDER BY fecha_captura ASC, id ASC
    `);

    const enriquecidas = [];
    for (let i = 0; i < res.rows.length; i++) {
        const cur = res.rows[i];
        const prev = i > 0 ? res.rows[i - 1] : null;
        const netoCur = Number(cur.total_neto_sin_iva || 0);
        const dispCur = Number(cur.total_disponibilidades || 0);
        const cliCur = Number(cur.total_cuentas_por_cobrar || 0);
        const cliFavCur = Number(cur.total_saldos_a_favor_clientes || 0);
        const actPatCur = Number(cur.total_activos_patrimonial || 0) > 0
            ? Number(cur.total_activos_patrimonial)
            : round2(dispCur + cliCur + netoCur);
        const actFinCur = Number(cur.total_activos_financiero || 0) > 0
            ? Number(cur.total_activos_financiero)
            : round2(dispCur + cliCur + Number(cur.total_con_iva || 0));
        const pasivosCur = Number(cur.total_pasivos || 0);
        const tienePatGuardado = cur.patrimonio_neto_estimado !== null && cur.patrimonio_neto_estimado !== undefined &&
            (Number(cur.patrimonio_neto_estimado) !== 0 || pasivosCur > 0 || actPatCur === 0);
        const patNetoCur = tienePatGuardado
            ? Number(cur.patrimonio_neto_estimado)
            : round2(actPatCur - pasivosCur);
        const patNetoFinCur = round2(actFinCur - pasivosCur);
        const kgCur = Number(cur.total_kilos || 0);
        const usdRef = cur.cotizacion_usd_referencia !== null ? Number(cur.cotizacion_usd_referencia) : null;

        let delta_neto = null;
        let delta_neto_pct = null;
        let delta_activos = null;
        let delta_activos_pct = null;
        let delta_pasivos = null;
        let delta_pasivos_pct = null;
        let delta_patrimonio = null;
        let delta_patrimonio_pct = null;
        let delta_kilos = null;
        let delta_kilos_pct = null;

        if (prev) {
            const netoPrev = Number(prev.total_neto_sin_iva || 0);
            const actPatPrev = Number(prev.total_activos_patrimonial || 0) > 0
                ? Number(prev.total_activos_patrimonial)
                : round2(Number(prev.total_disponibilidades || 0) + Number(prev.total_cuentas_por_cobrar || 0) + netoPrev);
            const pasivosPrev = Number(prev.total_pasivos || 0);
            const tienePatPrev = prev.patrimonio_neto_estimado !== null && prev.patrimonio_neto_estimado !== undefined &&
                (Number(prev.patrimonio_neto_estimado) !== 0 || pasivosPrev > 0 || actPatPrev === 0);
            const patNetoPrev = tienePatPrev
                ? Number(prev.patrimonio_neto_estimado)
                : round2(actPatPrev - pasivosPrev);
            const kgPrev = Number(prev.total_kilos || 0);
            delta_neto = round2(netoCur - netoPrev);
            delta_neto_pct = netoPrev > 0 ? round2((delta_neto / netoPrev) * 100) : null;
            delta_activos = round2(actPatCur - actPatPrev);
            delta_activos_pct = actPatPrev > 0 ? round2((delta_activos / actPatPrev) * 100) : null;
            delta_pasivos = round2(pasivosCur - pasivosPrev);
            delta_pasivos_pct = pasivosPrev > 0 ? round2((delta_pasivos / pasivosPrev) * 100) : null;
            delta_patrimonio = round2(patNetoCur - patNetoPrev);
            delta_patrimonio_pct = Math.abs(patNetoPrev) > 0.01 ? round2((delta_patrimonio / Math.abs(patNetoPrev)) * 100) : null;
            delta_kilos = round3(kgCur - kgPrev);
            delta_kilos_pct = kgPrev > 0 ? round2((delta_kilos / kgPrev) * 100) : null;
        }

        enriquecidas.push({
            ...cur,
            total_disponibilidades: dispCur,
            total_cuentas_por_cobrar: cliCur,
            total_saldos_a_favor_clientes: cliFavCur,
            total_activos_patrimonial: actPatCur,
            total_activos_financiero: actFinCur,
            total_pasivos: pasivosCur,
            patrimonio_neto_estimado: patNetoCur,
            patrimonio_neto_financiero: patNetoFinCur,
            total_neto_sin_iva: netoCur,
            total_iva_105: Number(cur.total_iva_105 || 0),
            total_iva_21: Number(cur.total_iva_21 || 0),
            total_con_iva: Number(cur.total_con_iva || 0),
            total_kilos: kgCur,
            total_unidades_insumos: Number(cur.total_unidades_insumos || 0),
            valor_mantenimiento_neto: Number(cur.valor_mantenimiento_neto || 0),
            cotizacion_usd_referencia: usdRef,
            total_usd_neto: usdRef && usdRef > 0 ? round2(netoCur / usdRef) : null,
            total_usd_patrimonial: usdRef && usdRef > 0 ? round2(actPatCur / usdRef) : null,
            total_usd_patrimonio_neto: usdRef && usdRef > 0 ? round2(patNetoCur / usdRef) : null,
            delta_neto,
            delta_neto_pct,
            delta_activos,
            delta_activos_pct,
            delta_pasivos,
            delta_pasivos_pct,
            delta_patrimonio,
            delta_patrimonio_pct,
            delta_kilos,
            delta_kilos_pct,
            foto_anterior_id: prev ? Number(prev.id) : null
        });
    }

    return enriquecidas.reverse();
}

/**
 * Obtiene la cabecera y detalle completo congelado de una foto patrimonial.
 */
async function obtenerFotoPatrimonialPorId(db, idRaw) {
    await asegurarTablasCapitalMercaderia(db);
    const id = parseInt(idRaw, 10);
    if (!Number.isFinite(id) || id <= 0) {
        const err = new Error('ID de foto patrimonial inválido.');
        err.statusCode = 400;
        throw err;
    }

    const [cabRes, detRes] = await Promise.all([
        db.query(`SELECT * FROM public.finanzas_fotos_patrimoniales_cabecera WHERE id = $1`, [id]),
        db.query(
            `SELECT * FROM public.finanzas_fotos_patrimoniales_detalle
             WHERE foto_id = $1
             ORDER BY subtotal_neto DESC, id ASC`,
            [id]
        )
    ]);

    if (cabRes.rows.length === 0) {
        const err = new Error(`Foto patrimonial #${id} no encontrada.`);
        err.statusCode = 404;
        throw err;
    }

    return {
        cabecera: cabRes.rows[0],
        detalles: detRes.rows
    };
}

function csvEscape(val) {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

function generarCsvFotoPatrimonial(foto) {
    const headers = [
        'bloque',
        'bolsillo',
        'codigo_o_id',
        'descripcion',
        'ldn_o_subtipo',
        'cantidad',
        'unidad',
        'kilos_equivalentes',
        'costo_unitario_neto',
        'alicuota_iva',
        'subtotal_neto',
        'subtotal_iva',
        'subtotal_con_iva'
    ];
    const lines = [headers.join(',')];
    for (const d of (foto?.detalles || [])) {
        lines.push([
            csvEscape(d.bloque || 'MERCADERIA'),
            csvEscape(d.bolsillo),
            csvEscape(d.codigo_o_id),
            csvEscape(d.descripcion),
            csvEscape(d.ldn_o_subtipo || ''),
            csvEscape(d.cantidad),
            csvEscape(d.unidad),
            csvEscape(d.kilos_equivalentes),
            csvEscape(d.costo_unitario_neto),
            csvEscape(d.alicuota_iva),
            csvEscape(d.subtotal_neto),
            csvEscape(d.subtotal_iva),
            csvEscape(d.subtotal_con_iva)
        ].join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
    BOLSILLOS_META,
    round2Motorhome,
    obtenerPasivoProveedoresMotorhome,
    asegurarTablasCapitalMercaderia,
    calcularMonitorVivoCapital,
    capturarFotoPatrimonial,
    listarFotosPatrimoniales,
    obtenerFotoPatrimonialPorId,
    generarCsvFotoPatrimonial
};
