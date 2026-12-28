'use strict';

/**
 * Servicio Operativo End-to-End del Productor (Pool Mayorista Ola 6 — Bloque 1):
 *  1. Validación BCRA y gestión autónoma de Cuenta Bancaria (CBU / Alias / Titular)
 *     con candado automático mientras exista una ventana de cobros activa.
 *  2. Cruce automático contra extracto Home Banking (.xlsx / .xls / .csv),
 *     reutilizando la heurística de cabeceras de cuentasBancariasService.
 *  3. Historial de Transportes del productor (cotizaciones previas, viajes, tarifas y confiabilidad).
 *  4. Generación y persistencia segura del PDF de Liquidación Final para descarga del productor.
 */

const XLSX = require('xlsx');
const { ejecutarTransaccion } = require('../config/database');
const { guardarArchivoBinarioPool } = require('./poolMediaStorageService');
const PoolCompulsa = require('./poolCompulsaTransporteService');
const PoolLiqSvc = require('./poolLiquidacionService');

function crearErrorHttp(statusCode, message) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function round2(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Number.EPSILON) * 100) / 100;
}

function limpiarDigits(v) {
    return String(v || '').replace(/\D+/g, '');
}

/**
 * Valida un CBU argentino de 22 dígitos con los 2 dígitos verificadores oficiales del BCRA.
 */
function validarCbuArgentino(rawCbu) {
    const cbu = limpiarDigits(rawCbu);
    if (cbu.length !== 22) {
        return { valido: false, cbu, error: 'El CBU debe tener exactamente 22 dígitos numéricos.' };
    }
    const checkBloque = (digits, weights) => {
        let sum = 0;
        for (let i = 0; i < weights.length; i++) {
            sum += Number(digits[i]) * weights[i];
        }
        const diff = (10 - (sum % 10)) % 10;
        return diff === Number(digits[weights.length]);
    };
    const b1Ok = checkBloque(cbu.slice(0, 8), [7, 1, 3, 9, 7, 1, 3]);
    const b2Ok = checkBloque(cbu.slice(8, 22), [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]);
    if (!b1Ok || !b2Ok) {
        return { valido: false, cbu, error: 'El dígito verificador del CBU no es válido. Revisá que esté bien copiado.' };
    }
    return { valido: true, cbu, error: null };
}

function validarAliasBancario(rawAlias) {
    const alias = String(rawAlias || '').trim().toUpperCase();
    if (!alias) return { valido: true, alias: '' };
    if (alias.length < 6 || alias.length > 20 || !/^[A-Z0-9.-]+$/.test(alias)) {
        return {
            valido: false,
            alias,
            error: 'El Alias debe tener entre 6 y 20 caracteres (solo letras, números, punto o guion).'
        };
    }
    return { valido: true, alias, error: null };
}

async function tieneVentanaPagosActivaProductor(db, productorId) {
    const r = await db.query(
        `SELECT COUNT(*)::int AS cnt
         FROM public.pool_campanas c
         WHERE c.productor_id = $1
           AND c.descartada_en_ensayo_at IS NULL
           AND (
               c.estado IN ('CONFIRMADA_EN_COBRO', 'CUPO_CONFIRMADO_INTEGRANDO_SENAS')
               OR EXISTS (
                   SELECT 1 FROM public.pool_orden_pagos hp
                   WHERE hp.campana_id = c.id
                     AND hp.estado IN ('EXIGIBLE', 'COMPROBANTE_SUBIDO')
               )
           )`,
        [Number(productorId)]
    );
    return Number(r.rows[0]?.cnt || 0) > 0;
}

async function actualizarCuentaBancariaProductor(db, productorId, data = {}, actor = {}) {
    const pId = Number(productorId);
    const bloqueada = await tieneVentanaPagosActivaProductor(db, pId);
    if (bloqueada) {
        throw crearErrorHttp(
            409,
            'No se puede modificar la cuenta bancaria mientras hay una ventana de transferencias activa. Esperá a que se cierren los cobros en curso.'
        );
    }

    const banco = String(data.banco_nombre || '').trim().slice(0, 120);
    const titular = String(data.titular_cuenta || '').trim().slice(0, 160);
    const cbuRaw = String(data.cbu || '').trim();
    const aliasRaw = String(data.alias_bancario || '').trim();

    if (!cbuRaw && !aliasRaw) {
        throw crearErrorHttp(400, 'Ingresá al menos un CBU (22 dígitos) o un Alias bancario.');
    }
    if (!titular) {
        throw crearErrorHttp(400, 'Indicá la Razón Social o Titular de la cuenta bancaria.');
    }

    let cbuFinal = null;
    if (cbuRaw) {
        const valCbu = validarCbuArgentino(cbuRaw);
        if (!valCbu.valido) throw crearErrorHttp(400, valCbu.error);
        cbuFinal = valCbu.cbu;
    }

    let aliasFinal = null;
    if (aliasRaw) {
        const valAl = validarAliasBancario(aliasRaw);
        if (!valAl.valido) throw crearErrorHttp(400, valAl.error);
        aliasFinal = valAl.alias;
    }

    return ejecutarTransaccion(async (client) => {
        const pRes = await client.query(`SELECT * FROM public.pool_productores WHERE id = $1 FOR UPDATE`, [pId]);
        if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
        const prev = pRes.rows[0];

        const upd = await client.query(
            `UPDATE public.pool_productores
             SET banco_nombre = COALESCE(NULLIF($2,''), banco_nombre),
                 titular_cuenta = $3,
                 cbu = COALESCE($4, cbu),
                 alias_bancario = COALESCE($5, alias_bancario),
                 cuenta_bancaria_actualizada_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING id, codigo, razon_social, nombre_marca, cuit, banco_nombre, titular_cuenta, cbu, alias_bancario, cuenta_bancaria_actualizada_at`,
            [pId, banco, titular, cbuFinal, aliasFinal]
        );

        await client.query(
            `INSERT INTO public.pool_eventos_auditoria (
                actor_tipo, actor_id, actor_nombre, tipo_evento, entidad_afectada,
                visible_cliente, payload
            ) VALUES ($1,$2,$3,'CUENTA_BANCARIA_PRODUCTOR_ACTUALIZADA','CUENTA_BANCARIA',FALSE,$4::jsonb)`,
            [
                String(actor.tipo || 'PRODUCTOR'),
                String(actor.id || pId),
                String(actor.nombre || prev.nombre_marca || 'Productor').slice(0, 140),
                JSON.stringify({
                    productor_id: pId,
                    banco_nombre: banco || prev.banco_nombre || null,
                    titular_cuenta: titular,
                    cbu_ult4: (cbuFinal || prev.cbu || '').slice(-4) || null,
                    alias_bancario: aliasFinal || prev.alias_bancario || null
                })
            ]
        );

        return upd.rows[0];
    });
}

// ============================================================================
// CRUCE AUTOMÁTICO CONTRA EXTRACTO DE HOME BANKING (.xlsx / .xls / .csv)
// ============================================================================
function parseMontoFlex(val) {
    if (val === undefined || val === null || val === '') return 0;
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    let s = String(val).trim().replace(/[$\s]/g, '');
    if (!s) return 0;
    if (s.includes('.') && s.includes(',')) {
        s = s.replace(/\./g, '').replace(',', '.');
    } else if (s.includes(',')) {
        s = s.replace(',', '.');
    }
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : 0;
}

function parseFechaFlex(val) {
    if (!val && val !== 0) return null;
    if (typeof val === 'number' && val > 20000) {
        const d = XLSX.SSF.parse_date_code(val);
        if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
    }
    const s = String(val).trim();
    const m1 = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
    if (m1) {
        const y = m1[3].length === 2 ? `20${m1[3]}` : m1[3];
        return `${y}-${m1[2].padStart(2, '0')}-${m1[1].padStart(2, '0')}`;
    }
    const m2 = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (m2) return `${m2[1]}-${m2[2].padStart(2, '0')}-${m2[3].padStart(2, '0')}`;
    return s.slice(0, 20) || null;
}

function extraerCuitsDeTexto(txt) {
    const matches = String(txt || '').match(/\b(?:20|23|24|27|30|33|34)[- ]?\d{8}[- ]?\d\b/g) || [];
    return [...new Set(matches.map(m => m.replace(/\D+/g, '')))];
}

function extraerCodigosOrdenDeTexto(txt) {
    const matches = String(txt || '').toUpperCase().match(/\bPM[- ]?[A-Z0-9]{2,12}\b/g) || [];
    return [...new Set(matches.map(m => m.replace(/\s+/g, '-')))];
}

async function conciliarExtractoBancarioLote(db, { productorId, campanaId, buffer, filename = 'extracto.xlsx' }) {
    const cRes = await db.query(
        `SELECT id, codigo FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw crearErrorHttp(400, 'Archivo de extracto vacío.');
    }

    let wb;
    try {
        wb = XLSX.read(buffer, { type: 'buffer', raw: true });
    } catch (e) {
        throw crearErrorHttp(400, `No se pudo leer el archivo (${filename}). Subí un .xlsx, .xls o .csv de Home Banking.`);
    }
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true });
    if (!Array.isArray(rows) || rows.length < 2) {
        throw crearErrorHttp(400, 'El extracto no contiene filas de movimientos.');
    }

    // Detección flexible de columnas (compatible con Galicia, Nación, Entre Ríos, Santander, BBVA, CSV genérico)
    let headerIdx = -1;
    let colFecha = -1, colConcepto = -1, colCredito = -1, colMonto = -1, colRef = -1;

    for (let i = 0; i < Math.min(rows.length, 30); i++) {
        const row = rows[i];
        if (!Array.isArray(row)) continue;
        let fF = false, fC = false, fM = false, fCr = false;
        let tF = -1, tC = -1, tCr = -1, tM = -1, tR = -1;
        for (let j = 0; j < row.length; j++) {
            const cell = String(row[j] || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
            if (!cell) continue;
            if (cell.includes('fecha') || cell.startsWith('fec')) { tF = j; fF = true; }
            else if (cell.includes('concepto') || cell.includes('descrip') || cell.includes('detalle') || cell.includes('movimiento') || cell.includes('leyenda')) { tC = j; fC = true; }
            else if (cell.includes('credito') || cell.includes('ingreso') || cell.includes('haber') || cell.includes('entrada')) { tCr = j; fCr = true; }
            else if (cell.includes('monto') || cell.includes('importe') || cell.includes('valor')) { tM = j; fM = true; }
            else if (cell.includes('referencia') || cell.includes('comprobante') || cell.includes('observ')) { tR = j; }
        }
        if (fC && (fCr || fM) && (fF || row.length >= 2)) {
            headerIdx = i;
            colFecha = tF;
            colConcepto = tC;
            colCredito = tCr;
            colMonto = tM;
            colRef = tR;
            break;
        }
    }

    if (headerIdx === -1) {
        throw crearErrorHttp(400, 'No detectamos columnas de Concepto/Detalle y Crédito/Importe en el extracto. Verificá que sea el Excel/CSV de movimientos.');
    }

    const creditos = [];
    for (let i = headerIdx + 1; i < rows.length; i++) {
        const row = rows[i];
        if (!Array.isArray(row) || row.length === 0) continue;
        const concepto = [row[colConcepto], colRef >= 0 ? row[colRef] : ''].filter(Boolean).join(' ').trim();
        const montoRaw = colCredito >= 0 ? parseMontoFlex(row[colCredito]) : parseMontoFlex(row[colMonto]);
        if (montoRaw <= 0) continue;
        creditos.push({
            row_idx: i + 1,
            fecha: colFecha >= 0 ? parseFechaFlex(row[colFecha]) : null,
            concepto: concepto || 'Transferencia recibida',
            monto: round2(montoRaw),
            cuits: extraerCuitsDeTexto(concepto),
            codigos_orden: extraerCodigosOrdenDeTexto(concepto),
            usado: false
        });
    }

    const hitosRes = await db.query(
        `SELECT hp.*, o.codigo_orden, o.comprador_razon_social, o.comprador_nombre_fantasia, o.comprador_cuit, o.cantidad_cajas
         FROM public.pool_orden_pagos hp
         JOIN public.pool_ordenes o ON o.id = hp.orden_id
         WHERE hp.campana_id = $1
           AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
           AND hp.estado IN ('EXIGIBLE', 'COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA')
         ORDER BY hp.id ASC`,
        [Number(campanaId)]
    );

    const coincidencias = [];
    const sinMatchHitos = [];

    for (const h of hitosRes.rows) {
        const hMonto = round2(h.monto_final);
        const hCuit = limpiarDigits(h.comprador_cuit);
        const hCod = String(h.codigo_orden || '').toUpperCase().replace(/\s+/g, '-');

        // 1) Coincidencia ALTA: monto +- $2 Y (CUIT coincide O código orden coincide)
        let match = creditos.find(cr =>
            !cr.usado
            && Math.abs(cr.monto - hMonto) <= 2
            && (
                (hCuit && cr.cuits.includes(hCuit))
                || (hCod && cr.concepto.toUpperCase().includes(hCod))
            )
        );
        let confianza = 'ALTA';

        // 2) Coincidencia MEDIA: monto exacto +- $2 cuando el banco no informó CUIT
        if (!match) {
            const candidatosMonto = creditos.filter(cr => !cr.usado && Math.abs(cr.monto - hMonto) <= 2);
            if (candidatosMonto.length >= 1) {
                match = candidatosMonto[0];
                confianza = 'MEDIA';
            }
        }

        if (match) {
            match.usado = true;
            coincidencias.push({
                hito_id: Number(h.id),
                orden_id: Number(h.orden_id),
                codigo_orden: h.codigo_orden,
                tipo_hito: h.tipo_hito,
                estado_actual: h.estado,
                comprador_razon_social: h.comprador_razon_social || h.comprador_nombre_fantasia,
                comprador_cuit: h.comprador_cuit,
                cantidad_cajas: Number(h.cantidad_cajas || 0),
                monto_hito: hMonto,
                monto_banco: match.monto,
                fecha_banco: match.fecha,
                concepto_banco: match.concepto.slice(0, 140),
                confianza
            });
        } else {
            sinMatchHitos.push({
                hito_id: Number(h.id),
                orden_id: Number(h.orden_id),
                codigo_orden: h.codigo_orden,
                tipo_hito: h.tipo_hito,
                comprador_razon_social: h.comprador_razon_social || h.comprador_nombre_fantasia,
                comprador_cuit: h.comprador_cuit,
                monto_hito: hMonto
            });
        }
    }

    // Guardar evidencia del extracto para trazabilidad
    const archivo = await guardarArchivoBinarioPool({
        db,
        buffer,
        nombreOriginal: filename,
        mimeType: filename.toLowerCase().endsWith('.csv')
            ? 'text/csv'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ext: filename.toLowerCase().endsWith('.csv') ? 'csv' : 'xlsx',
        categoria: 'EXTRACTO_BANCARIO_PRODUCTOR',
        campanaId: Number(campanaId),
        productorId: Number(productorId),
        actorTipo: 'PRODUCTOR',
        actorLabel: 'Extracto Home Banking'
    }).catch(() => null);

    return {
        archivo_uid: archivo?.archivo_uid || null,
        movimientos_leidos: rows.length - headerIdx - 1,
        creditos_detectados: creditos.length,
        hitos_pendientes_evaluados: hitosRes.rowCount,
        coincidencias,
        sin_match_hitos: sinMatchHitos
    };
}

// ============================================================================
// HISTORIAL DE TRANSPORTES DEL PRODUCTOR
// ============================================================================
async function obtenerHistorialTransportesProductor(db, productorId) {
    const pId = Number(productorId);
    const res = await db.query(
        `WITH prod_cots AS (
            SELECT
                fc.transportista_id,
                COALESCE(t.nombre_comercial, fc.nombre_transporte_snapshot) AS nombre_comercial,
                fc.estado,
                fc.monto_neto,
                fc.cajas_estimadas,
                fc.tramo_cotizado,
                fc.created_at,
                t.telefono_whatsapp,
                t.telefono_fijo_comercial,
                t.email,
                t.rol_ruta,
                t.sitio_web,
                t.direccion_cabecera_intermedia
            FROM public.pool_flete_cotizaciones fc
            LEFT JOIN public.pool_transportistas t ON t.id = fc.transportista_id
            LEFT JOIN public.pool_campanas c ON c.id = fc.campana_id
            LEFT JOIN public.pool_flete_compulsas comp ON comp.id = fc.compulsa_id
            WHERE (c.productor_id = $1 OR comp.productor_id = $1)
              AND (c.id IS NULL OR (c.descartada_en_ensayo_at IS NULL AND c.estado NOT IN ('CANCELADA_ADMINISTRATIVA','CANCELADA_SIN_CUPO')))
              AND (comp.id IS NULL OR COALESCE(comp.estado, '') <> 'CANCELADA')
            UNION ALL
            SELECT
                ft.transportista_id,
                COALESCE(t.nombre_comercial, ft.nombre_transporte) AS nombre_comercial,
                CASE WHEN ft.estado_tramo IN ('EN_TRANSITO','EN_CABECERA','COMPLETADO') THEN 'APROBADA' ELSE 'ASIGNADO' END AS estado,
                (COALESCE(ft.monto_neto, 0) + COALESCE(ft.seguro_valor_declarado_neto, 0)) AS monto_neto,
                c.cupo_maximo_cajas AS cajas_estimadas,
                ft.nombre_tramo AS tramo_cotizado,
                ft.created_at,
                t.telefono_whatsapp,
                t.telefono_fijo_comercial,
                t.email,
                t.rol_ruta,
                t.sitio_web,
                t.direccion_cabecera_intermedia
            FROM public.pool_flete_tramos ft
            JOIN public.pool_campanas c ON c.id = ft.campana_id
            LEFT JOIN public.pool_transportistas t ON t.id = ft.transportista_id
            WHERE c.productor_id = $1
              AND c.descartada_en_ensayo_at IS NULL
              AND c.estado NOT IN ('CANCELADA_ADMINISTRATIVA','CANCELADA_SIN_CUPO')
              AND COALESCE(ft.nombre_transporte, '') <> ''
              AND NOT EXISTS (
                  SELECT 1 FROM public.pool_flete_cotizaciones fc2
                  WHERE fc2.campana_id = ft.campana_id
                    AND (
                        (ft.transportista_id IS NOT NULL AND fc2.transportista_id = ft.transportista_id)
                        OR (ft.transportista_id IS NULL AND LOWER(COALESCE(fc2.nombre_transporte_snapshot,'')) = LOWER(ft.nombre_transporte))
                    )
              )
        )
        SELECT
            transportista_id,
            nombre_comercial,
            COUNT(*)::int AS cotizaciones_count,
            COUNT(*) FILTER (WHERE estado = 'APROBADA')::int AS viajes_aprobados_count,
            MAX(created_at) AS ultima_fecha,
            (ARRAY_AGG(monto_neto ORDER BY created_at DESC) FILTER (WHERE monto_neto > 0))[1] AS ultimo_monto_neto,
            (ARRAY_AGG(cajas_estimadas ORDER BY created_at DESC) FILTER (WHERE cajas_estimadas > 0))[1] AS ultimas_cajas,
            (ARRAY_AGG(tramo_cotizado ORDER BY created_at DESC))[1] AS ultimo_tramo,
            MAX(telefono_whatsapp) AS telefono_whatsapp,
            MAX(telefono_fijo_comercial) AS telefono_fijo_comercial,
            MAX(email) AS email,
            MAX(rol_ruta) AS rol_ruta,
            MAX(sitio_web) AS sitio_web,
            MAX(direccion_cabecera_intermedia) AS direccion_cabecera_intermedia
        FROM prod_cots
        GROUP BY transportista_id, nombre_comercial
        ORDER BY viajes_aprobados_count DESC, ultima_fecha DESC`,
        [pId]
    );

    const tIds = res.rows.map(r => Number(r.transportista_id)).filter(n => Number.isInteger(n) && n > 0);
    const confMap = tIds.length > 0
        ? await PoolCompulsa.calcularConfiabilidadTransportistasMap(db, tIds).catch(() => new Map())
        : new Map();

    return res.rows.map(r => {
        const neto = r.ultimo_monto_neto ? Number(r.ultimo_monto_neto) : null;
        const cjs = r.ultimas_cajas ? Number(r.ultimas_cajas) : null;
        return {
            transportista_id: r.transportista_id ? Number(r.transportista_id) : null,
            nombre_comercial: r.nombre_comercial,
            cotizaciones_count: Number(r.cotizaciones_count || 0),
            viajes_aprobados_count: Number(r.viajes_aprobados_count || 0),
            ultima_fecha: r.ultima_fecha,
            ultimo_monto_neto: neto,
            ultimo_flete_neto_caja: neto && cjs ? round2(neto / cjs) : null,
            ultimo_tramo: r.ultimo_tramo || 'RUTA_COMPLETA',
            telefono_whatsapp: r.telefono_whatsapp || null,
            telefono_fijo_comercial: r.telefono_fijo_comercial || null,
            email: r.email || null,
            rol_ruta: r.rol_ruta || 'POR_CONFIRMAR',
            sitio_web: r.sitio_web || null,
            direccion_cabecera_intermedia: r.direccion_cabecera_intermedia || null,
            confiabilidad: r.transportista_id ? (confMap.get(Number(r.transportista_id)) || null) : null
        };
    });
}

// ============================================================================
// PDF DE LIQUIDACIÓN FINAL DESCARGABLE POR EL PRODUCTOR
// ============================================================================
async function generarYGuardarPdfLiquidacionProductor(db, { productorId, campanaId }) {
    const chk = await db.query(
        `SELECT id, codigo FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (chk.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');

    const { buffer, filename } = await PoolLiqSvc.generarPdfResumenLiquidacion(db, Number(campanaId));
    const saved = await guardarArchivoBinarioPool({
        db,
        buffer,
        nombreOriginal: filename,
        mimeType: 'application/pdf',
        ext: 'pdf',
        categoria: 'LIQUIDACION_PDF',
        campanaId: Number(campanaId),
        productorId: Number(productorId),
        actorTipo: 'SISTEMA',
        actorLabel: 'Liquidación Pool PDF'
    });
    return {
        archivo_uid: saved.archivo_uid,
        url_publica: saved.url_publica,
        filename,
        bytes: saved.bytes
    };
}

module.exports = {
    validarCbuArgentino,
    validarAliasBancario,
    tieneVentanaPagosActivaProductor,
    actualizarCuentaBancariaProductor,
    conciliarExtractoBancarioLote,
    obtenerHistorialTransportesProductor,
    generarYGuardarPdfLiquidacionProductor
};
