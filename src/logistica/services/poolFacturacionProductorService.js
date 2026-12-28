'use strict';

/**
 * Facturación Masiva ARCA para Productores del Pool Mayorista (Ola 6 — Bloque 2):
 *  - NIVEL 1 (inmediato, 0 trámites previos):
 *      • Exportación de Paquete Contable .xlsx listo para estudio contable / ERP.
 *      • Importador de PDFs de facturas ya emitidas (extracción de CUIT, N°, CAE y vinculación).
 *  - NIVEL 2 (emisión masiva en 1 clic SIN pedir jamás Clave Fiscal al productor):
 *      • Delegación Oficial wsfe al CUIT de LAMDA + Punto de Venta Web Services exclusivo.
 *      • Test de conexión FECompUltimoAutorizado (simulado localmente si esModoLaboratorioAfip()).
 *      • Emisión en lote bajo clic expreso (confirmacion_expresa: true) generando PDFs legales
 *        con membrete de la razón social del productor y QR oficial ARCA.
 *      • ZIP contable con todos los PDFs emitidos + Libro_IVA_Ventas_<CODIGO>.csv + Excel.
 */

const path = require('path');
const zlib = require('zlib');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');

function obtenerAfipClass() {
    try {
        return require(path.resolve(__dirname, '../../facturacion/node_modules/@afipsdk/afip.js'));
    } catch (_) {
        return require('@afipsdk/afip.js');
    }
}

const { ejecutarTransaccion } = require('../config/database');
const { guardarArchivoBinarioPool, obtenerArchivoPoolPorUid } = require('./poolMediaStorageService');
const { ENTORNO, CUIT: LAMDA_CUIT, CERTIFICADOS, IS_MODO_LABORATORIO } = require('../../facturacion/config/afip');
const { validarCUIT } = require('../../facturacion/utils/validaciones');
const fs = require('fs');

function esModoLaboratorioAfip() {
    return Boolean(
        IS_MODO_LABORATORIO
        || String(process.env.DB_NAME || '').trim().toLowerCase() === 'etiquetas_pruebas'
        || String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true'
        || String(process.env.MODO_LABORATORIO || '').trim().toLowerCase() === 'true'
    );
}

function esCampanaDeEnsayo(camp) {
    return Boolean(
        camp?.es_ensayo === true
        || String(camp?.visibilidad_campana || '').trim().toUpperCase() === 'ENSAYO_PRIVADO'
    );
}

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

function padLeft(val, len) {
    return String(val ?? '').replace(/\D+/g, '').padStart(len, '0').slice(-len);
}

function fmtArs(n) {
    return Number(n || 0).toLocaleString('es-AR', {
        style: 'currency',
        currency: 'ARS',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function resolverTipoComprobanteProductor(condProd = '', condComp = '') {
    const pMono = /monotrib/i.test(String(condProd || ''));
    if (pMono) return { tipoCbte: 11, letra: 'C', label: 'Factura C', condRecId: /inscript/i.test(condComp) ? 1 : (/monotrib/i.test(condComp) ? 6 : 5) };
    const cRI = /inscript/i.test(String(condComp || ''));
    if (cRI) return { tipoCbte: 1, letra: 'A', label: 'Factura A', condRecId: 1 };
    const cMono = /monotrib/i.test(String(condComp || ''));
    if (cMono) return { tipoCbte: 1, letra: 'A', label: 'Factura A', condRecId: 6 };
    const cEx = /exent/i.test(String(condComp || ''));
    return { tipoCbte: 6, letra: 'B', label: 'Factura B', condRecId: cEx ? 4 : 5 };
}

function resolverAlicuotaAfipId(alicuotaPct) {
    const a = Number(alicuotaPct || 0);
    if (Math.abs(a - 10.5) < 0.05) return 4;
    if (Math.abs(a - 21) < 0.05) return 5;
    if (Math.abs(a - 27) < 0.05) return 6;
    if (Math.abs(a - 5) < 0.05) return 8;
    if (Math.abs(a - 2.5) < 0.05) return 9;
    return 3; // 0%
}

function calcularMontosFacturaOrden(orden, campana, productor) {
    const tipo = resolverTipoComprobanteProductor(productor.condicion_iva, orden.comprador_condicion_iva);
    const esModoA = campana.modo_facturacion_pool !== 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA';
    const baseTotal = Number(orden.monto_facturable_productor_final || 0) > 0
        ? round2(orden.monto_facturable_productor_final)
        : round2(esModoA ? orden.total_final : Number(orden.total_final || 0));

    const alic = tipo.tipoCbte === 11 ? 0 : Number(campana.alicuota_iva_producto ?? 10.5);
    const neto = alic > 0 ? round2(baseTotal / (1 + alic / 100)) : baseTotal;
    const iva = round2(baseTotal - neto);
    return { ...tipo, alicuota_iva: alic, alic_iva_id: resolverAlicuotaAfipId(alic), imp_neto: neto, imp_iva: iva, imp_total: baseTotal };
}

// ============================================================================
// NIVEL 1A: EXPORTAR PAQUETE CONTABLE (.XLSX)
// ============================================================================
async function exportarPaqueteContableLote(db, { productorId, campanaId }) {
    const cRes = await db.query(
        `SELECT c.*, p.razon_social AS prod_razon, p.nombre_marca AS prod_marca, p.cuit AS prod_cuit, p.condicion_iva AS prod_cond_iva
         FROM public.pool_campanas c
         JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1 AND c.productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');
    const camp = cRes.rows[0];

    const ordRes = await db.query(
        `SELECT o.*,
                fa.numero_comprobante_fmt AS arca_nro_fmt, fa.cae AS arca_cae, fa.origen_emision AS arca_origen
         FROM public.pool_ordenes o
         LEFT JOIN public.pool_productor_facturas_arca fa ON fa.orden_id = o.id AND fa.estado = 'EMITIDA'
         WHERE o.campana_id = $1
           AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
         ORDER BY o.id ASC`,
        [camp.id]
    );

    let sumNeto = 0, sumIva = 0, sumTotal = 0;
    const filas = ordRes.rows.map((o) => {
        const m = calcularMontosFacturaOrden(o, camp, { condicion_iva: camp.prod_cond_iva });
        sumNeto += m.imp_neto;
        sumIva += m.imp_iva;
        sumTotal += m.imp_total;
        return {
            'Orden': o.codigo_orden,
            'Comercio / Razón Social': o.comprador_razon_social || o.comprador_nombre_fantasia,
            'CUIT Receptor': o.comprador_cuit,
            'Condición IVA Receptor': o.comprador_condicion_iva || 'Responsable Inscripto',
            'Tipo Comprobante': m.label,
            'Cajas': Number(o.cantidad_cajas || 0),
            'Kilos': Number(o.kilos_totales || 0),
            'Descripción': `${camp.producto_nombre} (${o.cantidad_cajas} cj × ${camp.peso_neto_caja_kg} kg)`,
            'Neto Gravado ($)': m.imp_neto,
            'Alícuota IVA (%)': m.alicuota_iva,
            'IVA ($)': m.imp_iva,
            'Total Facturable ($)': m.imp_total,
            'Estado Pago': o.estado_pago,
            'Factura Emitida': o.arca_nro_fmt || o.factura_productor_nro || '',
            'CAE': o.arca_cae || ''
        };
    });

    const wb = XLSX.utils.book_new();
    const wsFact = XLSX.utils.json_to_sheet(filas.length ? filas : [{ Info: 'Sin órdenes activas en este lote.' }]);
    wsFact['!cols'] = [
        { wch: 15 }, { wch: 30 }, { wch: 15 }, { wch: 22 }, { wch: 12 },
        { wch: 7 }, { wch: 8 }, { wch: 38 }, { wch: 15 }, { wch: 12 },
        { wch: 12 }, { wch: 16 }, { wch: 18 }, { wch: 18 }, { wch: 18 }
    ];
    XLSX.utils.book_append_sheet(wb, wsFact, 'Facturas_A_Emitir');

    const resumenRows = [
        { Campo: 'Lote / Campaña', Valor: `${camp.codigo} — ${camp.titulo_comercial}` },
        { Campo: 'Emisor (Productor)', Valor: `${camp.prod_razon} (${camp.prod_marca})` },
        { Campo: 'CUIT Emisor', Valor: camp.prod_cuit },
        { Campo: 'Modalidad Facturación', Valor: camp.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' ? 'Desdoblada (Productor + LAMDA)' : 'Directa 100% Productor' },
        { Campo: 'Cantidad de Facturas', Valor: filas.length },
        { Campo: 'Suma Neto Gravado ($)', Valor: round2(sumNeto) },
        { Campo: 'Suma IVA ($)', Valor: round2(sumIva) },
        { Campo: 'Suma Total ($)', Valor: round2(sumTotal) },
        { Campo: 'Generado', Valor: new Date().toLocaleString('es-AR') }
    ];
    const wsRes = XLSX.utils.json_to_sheet(resumenRows);
    wsRes['!cols'] = [{ wch: 26 }, { wch: 48 }];
    XLSX.utils.book_append_sheet(wb, wsRes, 'Resumen_Lote');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const filename = `Paquete_Contable_${camp.codigo}.xlsx`;
    const saved = await guardarArchivoBinarioPool({
        db,
        buffer,
        nombreOriginal: filename,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ext: 'xlsx',
        categoria: 'PAQUETE_CONTABLE_XLSX',
        campanaId: camp.id,
        productorId: Number(productorId),
        actorTipo: 'SISTEMA',
        actorLabel: 'Paquete Contable Excel'
    });

    return {
        archivo_uid: saved.archivo_uid,
        url_publica: saved.url_publica,
        filename,
        filas_count: filas.length,
        resumen: { neto_total: round2(sumNeto), iva_total: round2(sumIva), total: round2(sumTotal) }
    };
}

// ============================================================================
// NIVEL 1B: IMPORTAR PDFs DE FACTURAS EMITIDAS POR FUERA Y VINCULAR AUTO
// ============================================================================
function extraerTextoPlanoPdf(buffer) {
    const rawStr = buffer.toString('latin1');
    const chunks = [rawStr];
    const reStream = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
    let m;
    while ((m = reStream.exec(rawStr)) !== null) {
        try {
            const raw = Buffer.from(m[1], 'latin1');
            const inf = zlib.inflateSync(raw).toString('latin1');
            chunks.push(inf);
            // Decodificar arrays TJ con strings hexadecimales (ej: pdfkit) y literales entre paréntesis
            const tjMatches = inf.match(/\[[^\]]*\]\s*TJ|\((?:\\.|[^\\)])*\)\s*Tj/g) || [];
            for (const block of tjMatches) {
                let line = '';
                const tokRe = /<([0-9a-fA-F]+)>|\(((?:\\.|[^\\)])*)\)/g;
                let t;
                while ((t = tokRe.exec(block)) !== null) {
                    if (t[1]) {
                        try {
                            const hex = t[1].length % 2 === 0 ? t[1] : `${t[1]}0`;
                            line += Buffer.from(hex, 'hex').toString('latin1');
                        } catch (_) {}
                    } else if (t[2] !== undefined) {
                        line += t[2].replace(/\\([()\\])/g, '$1');
                    }
                }
                if (line.trim()) chunks.push(line);
            }
        } catch (_) {}
    }
    return chunks.join('\n').replace(/[^\x20-\x7E\n]/g, ' ');
}

function parsearMetadatosFacturaPdf(buffer, cuitEmisor = '') {
    const txt = extraerTextoPlanoPdf(buffer);
    const cuitEmisorClean = String(cuitEmisor || '').replace(/\D+/g, '');
    const cuitMatches = [...new Set((txt.match(/\b(?:20|23|24|27|30|33|34)[- ]?\d{8}[- ]?\d\b/g) || []).map(x => x.replace(/\D+/g, '')))];
    const cuitReceptor = cuitMatches.find(c => c !== cuitEmisorClean) || cuitMatches[0] || null;
    const nroMatch = txt.match(/(\d{4,5})\s*[-]\s*(\d{8})/);
    const caeMatch = txt.match(/(?:C\.?A\.?E\.?\s*[:#N°º]*\s*)?(\b7\d{13}\b|\b\d{14}\b)/i);
    return {
        cuit_receptor: cuitReceptor,
        cuits_detectados: cuitMatches,
        pto_vta: nroMatch ? parseInt(nroMatch[1], 10) : null,
        cbte_nro: nroMatch ? parseInt(nroMatch[2], 10) : null,
        numero_comprobante_fmt: nroMatch ? `${padLeft(nroMatch[1], 5)}-${padLeft(nroMatch[2], 8)}` : null,
        cae: caeMatch ? caeMatch[1] : null
    };
}

async function importarFacturasPdfLote(db, { productorId, campanaId, files = [], ordenIdForzada = null }) {
    const cRes = await db.query(
        `SELECT c.*, p.cuit AS prod_cuit, p.razon_social AS prod_razon, p.condicion_iva AS prod_cond_iva
         FROM public.pool_campanas c
         JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1 AND c.productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');
    const camp = cRes.rows[0];

    const ordRes = await db.query(
        `SELECT * FROM public.pool_ordenes
         WHERE campana_id = $1 AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')`,
        [camp.id]
    );
    const vinculadas = [];
    const noVinculadas = [];

    for (const f of files) {
        const buf = Buffer.isBuffer(f.buffer) ? f.buffer : fs.readFileSync(f.path);
        const origName = String(f.originalname || 'factura.pdf');
        const meta = parsearMetadatosFacturaPdf(buf, camp.prod_cuit);

        let ord = null;
        if (ordenIdForzada) {
            ord = ordRes.rows.find(o => Number(o.id) === Number(ordenIdForzada)) || null;
        }
        if (!ord && meta.cuits_detectados.length > 0) {
            ord = ordRes.rows.find(o => meta.cuits_detectados.includes(String(o.comprador_cuit || '').replace(/\D+/g, ''))) || null;
        }
        if (!ord) {
            // Intentar match por código de orden en nombre de archivo
            const upperName = origName.toUpperCase();
            ord = ordRes.rows.find(o => o.codigo_orden && upperName.includes(String(o.codigo_orden).toUpperCase())) || null;
        }

        if (!ord) {
            noVinculadas.push({ archivo: origName, cuit_detectado: meta.cuit_receptor, motivo: 'No coincidió el CUIT ni el código de orden con el lote.' });
            continue;
        }

        const saved = await guardarArchivoBinarioPool({
            db,
            buffer: buf,
            nombreOriginal: origName,
            mimeType: 'application/pdf',
            ext: 'pdf',
            categoria: 'FACTURA_PRODUCTOR',
            campanaId: camp.id,
            productorId: Number(productorId),
            ordenId: ord.id,
            actorTipo: 'PRODUCTOR',
            actorLabel: camp.prod_razon || 'Productor'
        });

        const montos = calcularMontosFacturaOrden(ord, camp, { condicion_iva: camp.prod_cond_iva });
        const nroFmt = meta.numero_comprobante_fmt || `PDF-${ord.id}`;
        const ptoVta = meta.pto_vta || Number(camp.arca_pto_vta_ws || 1);
        const cbteNro = meta.cbte_nro || Number(ord.id);

        await ejecutarTransaccion(async (client) => {
            await client.query(
                `UPDATE public.pool_productor_facturas_arca SET estado = 'ANULADA', updated_at = NOW() WHERE orden_id = $1 AND estado = 'EMITIDA'`,
                [ord.id]
            );
            await client.query(
                `INSERT INTO public.pool_productor_facturas_arca (
                    campana_id, orden_id, productor_id, origen_emision,
                    cuit_emisor, razon_social_emisor, cuit_receptor, razon_social_receptor, condicion_iva_receptor,
                    tipo_cbte, pto_vta, cbte_nro, numero_comprobante_fmt, cae,
                    imp_neto, imp_iva, alicuota_iva, imp_total, pdf_archivo_id, estado, metadata_json
                ) VALUES ($1,$2,$3,'PDF_EXTERNO_PRODUCTOR',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,'EMITIDA',$19::jsonb)`,
                [
                    camp.id, ord.id, Number(productorId),
                    String(camp.prod_cuit || '').replace(/\D+/g, ''), camp.prod_razon,
                    String(ord.comprador_cuit || '').replace(/\D+/g, ''), ord.comprador_razon_social, ord.comprador_condicion_iva || 'RI',
                    montos.tipoCbte, ptoVta, cbteNro, nroFmt, meta.cae || null,
                    montos.imp_neto, montos.imp_iva, montos.alicuota_iva, montos.imp_total,
                    saved.id, JSON.stringify({ archivo_original: origName, cuit_detectado: meta.cuit_receptor })
                ]
            );
            await client.query(
                `UPDATE public.pool_ordenes
                 SET factura_productor_nro = $2,
                     factura_productor_archivo_id = $3,
                     updated_at = NOW()
                 WHERE id = $1`,
                [ord.id, nroFmt, saved.id]
            );
        });

        vinculadas.push({
            archivo: origName,
            orden_id: Number(ord.id),
            codigo_orden: ord.codigo_orden,
            comprador_razon_social: ord.comprador_razon_social,
            numero_comprobante_fmt: nroFmt,
            cae: meta.cae || null,
            url_publica: saved.url_publica
        });
    }

    return { vinculadas, no_vinculadas: noVinculadas };
}

// ============================================================================
// NIVEL 2: DELEGACIÓN OFICIAL ARCA wsfe MULTI-CUIT (SIN CLAVE FISCAL)
// ============================================================================
async function configurarArcaDelegadoProductor(db, productorId, data = {}, actor = {}) {
    const pId = Number(productorId);
    const ptoVta = parseInt(data.pto_vta_ws, 10);
    if (!Number.isInteger(ptoVta) || ptoVta < 1 || ptoVta > 99998) {
        throw crearErrorHttp(400, 'Ingresá un número de Punto de Venta Web Services válido (1 a 99998).');
    }
    const iibb = data.condicion_iibb ? String(data.condicion_iibb).trim().slice(0, 120) : null;
    const inicioAct = data.inicio_actividades ? String(data.inicio_actividades).trim().slice(0, 20) : null;
    const lamdaCuit = String(LAMDA_CUIT || '23248921749').replace(/\D+/g, '');

    const upd = await db.query(
        `UPDATE public.pool_productores
         SET arca_pto_vta_ws = $2,
             arca_cuit_representante = $3,
             arca_condicion_iibb = COALESCE($4, arca_condicion_iibb),
             arca_inicio_actividades = COALESCE($5, arca_inicio_actividades),
             arca_delegacion_estado = CASE WHEN arca_delegacion_estado = 'ACTIVA' AND arca_pto_vta_ws = $2 THEN 'ACTIVA' ELSE 'PENDIENTE_ACEPTACION' END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, cuit, razon_social, arca_delegacion_estado, arca_pto_vta_ws, arca_cuit_representante, arca_condicion_iibb, arca_inicio_actividades, arca_ultimo_test_at, arca_ultimo_test_ok, arca_ultimo_test_msg`,
        [pId, ptoVta, lamdaCuit, iibb, inicioAct]
    );
    if (upd.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');

    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (actor_tipo, actor_id, actor_nombre, tipo_evento, entidad_afectada, visible_cliente, payload)
         VALUES ($1,$2,$3,'ARCA_DELEGADO_CONFIGURADO','FACTURACION_PRODUCTOR',FALSE,$4::jsonb)`,
        [String(actor.tipo || 'PRODUCTOR'), String(actor.id || pId), String(actor.nombre || 'Productor'), JSON.stringify({ pto_vta_ws: ptoVta, cuit_representante: lamdaCuit })]
    );

    return upd.rows[0];
}

async function probarConexionArcaDelegado(db, productorId, actor = {}) {
    const pId = Number(productorId);
    const pRes = await db.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [pId]);
    if (pRes.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');
    const prod = pRes.rows[0];

    const cuitClean = String(prod.cuit || '').replace(/\D+/g, '');
    const valCuit = validarCUIT(cuitClean);
    if (!valCuit.valido) {
        throw crearErrorHttp(400, `CUIT del productor inválido: ${valCuit.error}`);
    }
    const ptoVta = Number(prod.arca_pto_vta_ws || 0);
    if (!ptoVta) {
        throw crearErrorHttp(400, 'Primero guardá tu Punto de Venta Web Services exclusivo para el Pool.');
    }

    let ok = false;
    let msg = '';
    let ultimoA = 0;
    let ultimoB = 0;
    let simulado = false;

    if (esModoLaboratorioAfip()) {
        // Blindaje estricto de Laboratorio: JAMÁS contacta WSAA/WSFE reales de ARCA
        const maxRes = await db.query(
            `SELECT tipo_cbte, COALESCE(MAX(cbte_nro), 0)::bigint AS m
             FROM public.pool_productor_facturas_arca
             WHERE productor_id = $1 AND pto_vta = $2
             GROUP BY tipo_cbte`,
            [pId, ptoVta]
        );
        for (const r of maxRes.rows) {
            if (Number(r.tipo_cbte) === 1) ultimoA = Number(r.m);
            if (Number(r.tipo_cbte) === 6) ultimoB = Number(r.m);
        }
        ok = true;
        simulado = true;
        msg = `Modo Laboratorio: delegación wsfe y PV ${padLeft(ptoVta, 5)} verificados localmente (sin impactar ARCA real).`;
    } else {
        try {
            const Afip = obtenerAfipClass();
            const afipDelegado = new Afip({
                CUIT: parseInt(cuitClean, 10),
                cert: CERTIFICADOS[ENTORNO].CERT,
                key: CERTIFICADOS[ENTORNO].KEY,
                res_folder: path.resolve(__dirname, '../../facturacion/certs/'),
                production: ENTORNO === 'PROD'
            });
            ultimoA = await afipDelegado.ElectronicBilling.getLastVoucher(ptoVta, 1);
            ultimoB = await afipDelegado.ElectronicBilling.getLastVoucher(ptoVta, 6);
            ok = true;
            msg = `Conexión delegada OK con ARCA. PV ${padLeft(ptoVta, 5)} operativo (última FC A: ${ultimoA} · FC B: ${ultimoB}).`;
        } catch (err) {
            ok = false;
            const rawErr = String(err.message || err);
            msg = /notAuthorized|computador/i.test(rawErr)
                ? `ARCA aún no reconoce la delegación. Revisá en Administrador de Relaciones haber delegado "Facturación Electrónica (wsfe)" al CUIT ${LAMDA_CUIT} y que LAMDA haya aceptado la designación.`
                : `ARCA devolvió: ${rawErr}`;
        }
    }

    await db.query(
        `UPDATE public.pool_productores
         SET arca_delegacion_estado = $2,
             arca_ultimo_test_at = NOW(),
             arca_ultimo_test_ok = $3,
             arca_ultimo_test_msg = $4,
             updated_at = NOW()
         WHERE id = $1`,
        [pId, ok ? 'ACTIVA' : 'ERROR', ok, msg]
    );

    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (actor_tipo, actor_id, actor_nombre, tipo_evento, entidad_afectada, visible_cliente, payload)
         VALUES ($1,$2,$3,'ARCA_DELEGADO_TEST','FACTURACION_PRODUCTOR',FALSE,$4::jsonb)`,
        [String(actor.tipo || 'PRODUCTOR'), String(actor.id || pId), String(actor.nombre || prod.nombre_marca), JSON.stringify({ ok, simulado, pto_vta_ws: ptoVta, msg })]
    );

    return { ok, simulado_laboratorio: simulado, pto_vta_ws: ptoVta, ultimo_fc_a: ultimoA, ultimo_fc_b: ultimoB, mensaje: msg };
}

async function generarPdfFacturaLegalProductor({ factura, campana, productor, orden }) {
    const qrPayload = {
        ver: 1,
        fecha: factura.fecha_emision,
        cuit: Number(String(factura.cuit_emisor).replace(/\D+/g, '')),
        ptoVta: Number(factura.pto_vta),
        tipoCmp: Number(factura.tipo_cbte),
        nroCmp: Number(factura.cbte_nro),
        importe: Number(factura.imp_total),
        moneda: 'PES',
        ctz: 1,
        tipoDocRec: 80,
        nroDocRec: Number(String(factura.cuit_receptor).replace(/\D+/g, '')),
        tipoCodAut: 'E',
        codAut: Number(String(factura.cae || '0').replace(/\D+/g, ''))
    };
    const qrUrl = `https://www.afip.gob.ar/fe/qr/?p=${Buffer.from(JSON.stringify(qrPayload)).toString('base64')}`;
    const qrPng = await QRCode.toBuffer(qrUrl, { margin: 1, width: 120 });

    const letra = Number(factura.tipo_cbte) === 1 ? 'A' : (Number(factura.tipo_cbte) === 11 ? 'C' : 'B');
    const codStr = padLeft(factura.tipo_cbte, 3);
    const doc = new PDFDocument({ size: 'A4', margin: 38 });
    const chunks = [];
    doc.on('data', c => chunks.push(c));

    // Marco cabecera oficial
    doc.rect(38, 36, 519, 96).strokeColor('#0f172a').lineWidth(1).stroke();
    doc.rect(274, 36, 48, 42).fillAndStroke('#f8fafc', '#0f172a');
    doc.font('Helvetica-Bold').fontSize(24).fillColor('#0f172a').text(letra, 274, 43, { width: 48, align: 'center' });
    doc.font('Helvetica').fontSize(7.5).fillColor('#475569').text(`COD. ${codStr}`, 274, 67, { width: 48, align: 'center' });

    doc.font('Helvetica-Bold').fontSize(14).fillColor('#0f172a').text(String(productor.razon_social || productor.nombre_marca), 48, 48, { width: 215 });
    doc.font('Helvetica').fontSize(8.5).fillColor('#334155')
        .text(`${productor.nombre_marca || ''}`, 48, 68, { width: 215 })
        .text(`${[productor.direccion_planta, productor.localidad, productor.provincia].filter(Boolean).join(', ')}`, 48, 82, { width: 215 })
        .text(`IVA: ${productor.condicion_iva || 'Responsable Inscripto'}`, 48, 108, { width: 215 });

    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a').text(`FACTURA ${letra}`, 336, 48);
    doc.font('Helvetica').fontSize(9).fillColor('#334155')
        .text(`Punto de Venta: ${padLeft(factura.pto_vta, 5)}   Comp. Nro: ${padLeft(factura.cbte_nro, 8)}`, 336, 66)
        .text(`Fecha de Emisión: ${factura.fecha_emision}`, 336, 80)
        .text(`CUIT: ${factura.cuit_emisor}`, 336, 94)
        .text(`IIBB: ${productor.arca_condicion_iibb || 'Según padrón'}`, 336, 108);

    // Banda aviso laboratorio o ensayo sin validez fiscal si aplica
    let y = 144;
    const esDocSinValidez = Boolean(factura.es_ensayo_sin_validez || factura.origen_emision === 'ARCA_LAB_SIMULADO');
    if (esDocSinValidez) {
        doc.rect(38, y, 519, 20).fill('#fef3c7');
        const txtBanner = factura.es_ensayo_sin_validez
            ? 'DOCUMENTO DE ENSAYO — SIN VALIDEZ FISCAL · ARCA NO CONTACTADA'
            : 'SIMULACIÓN DE LABORATORIO (SIN VALIDEZ FISCAL · ARCA NO CONTACTADA)';
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#92400e')
            .text(txtBanner, 38, y + 6, { width: 519, align: 'center' });
        y += 28;
    }

    // Datos receptor
    doc.rect(38, y, 519, 54).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#0f172a').text(`Cliente: ${factura.razon_social_receptor}`, 48, y + 10);
    doc.font('Helvetica').fontSize(8.5).fillColor('#334155')
        .text(`CUIT: ${factura.cuit_receptor}   ·   Condición IVA: ${factura.condicion_iva_receptor}`, 48, y + 25)
        .text(`Domicilio entrega: ${[orden.entrega_direccion, orden.entrega_localidad].filter(Boolean).join(', ')} · Orden ${orden.codigo_orden}`, 48, y + 38);
    y += 70;

    // Detalle ítem
    doc.rect(38, y, 519, 22).fill('#f1f5f9');
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0f172a')
        .text('Descripción', 46, y + 7)
        .text('Cant.', 315, y + 7)
        .text('P. Unit. Neto', 358, y + 7)
        .text('IVA %', 432, y + 7)
        .text('Subtotal', 485, y + 7);
    y += 28;

    const cant = Number(orden.cantidad_cajas || 1);
    const pUnitNeto = round2(Number(factura.imp_neto) / Math.max(1, cant));
    doc.font('Helvetica').fontSize(9).fillColor('#0f172a')
        .text(`${campana.producto_nombre} · ${campana.tipo_envase || `${campana.peso_neto_caja_kg} kg`} (Lote ${campana.codigo})`, 46, y, { width: 260 })
        .text(`${cant} cj`, 315, y)
        .text(fmtArs(pUnitNeto), 358, y)
        .text(`${Number(factura.alicuota_iva)}%`, 432, y)
        .text(fmtArs(factura.imp_neto), 485, y);
    y += 42;
    doc.moveTo(38, y).lineTo(557, y).strokeColor('#cbd5e1').stroke();
    y += 16;

    // Totales
    doc.font('Helvetica').fontSize(9.5).fillColor('#334155')
        .text(`Importe Neto Gravado: ${fmtArs(factura.imp_neto)}`, 340, y, { width: 215, align: 'right' })
        .text(`IVA (${Number(factura.alicuota_iva)}%): ${fmtArs(factura.imp_iva)}`, 340, y + 16, { width: 215, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(12).fillColor('#0f172a')
        .text(`TOTAL: ${fmtArs(factura.imp_total)}`, 340, y + 36, { width: 215, align: 'right' });

    // Pie ARCA + QR
    const footY = 665;
    doc.moveTo(38, footY - 12).lineTo(557, footY - 12).strokeColor('#e2e8f0').stroke();
    doc.image(qrPng, 42, footY, { width: 92 });
    const tituloPie = (factura.es_ensayo_sin_validez || factura.origen_emision === 'ARCA_LAB_SIMULADO')
        ? 'DOCUMENTO DE ENSAYO — SIN VALIDEZ FISCAL'
        : 'ARCA — Comprobante Autorizado';
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text(tituloPie, 148, footY + 12);
    doc.font('Helvetica').fontSize(9).fillColor('#334155')
        .text(`CAE N°: ${factura.cae}`, 148, footY + 30)
        .text(`Fecha Vto. CAE: ${factura.cae_vto}`, 148, footY + 46)
        .text(
            factura.es_ensayo_sin_validez
                ? 'Vista previa de demostración sin contacto con ARCA.'
                : 'Emitido vía Delegación Oficial wsfe (sin entrega de Clave Fiscal).',
            148,
            footY + 66
        );

    doc.end();
    return new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
}

async function emitirFacturasMasivasArcaLote(db, { productorId, campanaId, ordenIds = null, confirmacionExpresa = false, soloPrevisualizarEnsayo = false }, actor = {}) {
    if (!confirmacionExpresa && !soloPrevisualizarEnsayo) {
        throw crearErrorHttp(400, 'Se requiere confirmación expresa del productor antes de emitir comprobantes en ARCA.');
    }

    const cRes = await db.query(
        `SELECT c.*, p.* , c.id AS camp_id, p.id AS prod_id
         FROM public.pool_campanas c
         JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1 AND c.productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');
    const row = cRes.rows[0];
    const prod = {
        id: Number(row.prod_id),
        cuit: row.cuit,
        razon_social: row.razon_social,
        nombre_marca: row.nombre_marca,
        condicion_iva: row.condicion_iva,
        direccion_planta: row.direccion_planta,
        localidad: row.localidad,
        provincia: row.provincia,
        arca_delegacion_estado: row.arca_delegacion_estado,
        arca_pto_vta_ws: row.arca_pto_vta_ws,
        arca_condicion_iibb: row.arca_condicion_iibb
    };
    const camp = {
        id: Number(row.camp_id),
        codigo: row.codigo,
        producto_nombre: row.producto_nombre,
        tipo_envase: row.tipo_envase,
        peso_neto_caja_kg: row.peso_neto_caja_kg,
        alicuota_iva_producto: row.alicuota_iva_producto,
        modo_facturacion_pool: row.modo_facturacion_pool,
        visibilidad_campana: row.visibilidad_campana,
        es_ensayo: Boolean(row.es_ensayo)
    };

    const isLab = esModoLaboratorioAfip();
    const esEnsayo = esCampanaDeEnsayo(camp);

    // BLINDAJE A: un lote en ENSAYO_PRIVADO / es_ensayo JAMÁS golpea WSFE real en Producción
    if (!isLab && esEnsayo && !soloPrevisualizarEnsayo) {
        throw crearErrorHttp(
            409,
            'Bloqueado por seguridad fiscal: este lote está en Modo Prueba Privado (ENSAYO_PRIVADO) y jamás puede emitir comprobantes fiscales reales en ARCA. Pasalo a SOLO_PILOTO o GENERAL desde Torre LAMDA antes de facturar.'
        );
    }

    if (soloPrevisualizarEnsayo) {
        if (!isLab && !esEnsayo) {
            throw crearErrorHttp(409, 'La vista previa de ensayo sin validez fiscal solo aplica a lotes en Modo Prueba Privado.');
        }
        const ordPrevRes = await db.query(
            `SELECT * FROM public.pool_ordenes
             WHERE campana_id = $1 AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
             ORDER BY id ASC LIMIT 1`,
            [camp.id]
        );
        const ordPrev = ordPrevRes.rows[0] || {
            codigo_orden: `${camp.codigo}-ENSAYO`,
            comprador_razon_social: 'COMERCIO DE EJEMPLO S.A.',
            comprador_cuit: '30711223349',
            comprador_condicion_iva: 'Responsable Inscripto',
            entrega_direccion: 'Av. 19 N° 406',
            entrega_localidad: 'La Plata',
            cantidad_cajas: 1,
            monto_total_orden: Number(row.precio_productor_neto_caja || 0) * (1 + Number(camp.alicuota_iva_producto || 10.5) / 100)
        };
        const mPrev = calcularMontosFacturaOrden(ordPrev, camp, prod);
        const ptoVtaPrev = Number(prod.arca_pto_vta_ws || 1);
        const fechaPrev = new Date().toISOString().slice(0, 10);
        const facturaPrev = {
            cuit_emisor: prod.cuit,
            cuit_receptor: ordPrev.comprador_cuit,
            razon_social_receptor: ordPrev.comprador_razon_social || ordPrev.comprador_nombre_fantasia || 'COMERCIO DE EJEMPLO S.A.',
            condicion_iva_receptor: ordPrev.comprador_condicion_iva || 'Responsable Inscripto',
            tipo_cbte: mPrev.tipoCbte,
            pto_vta: ptoVtaPrev,
            cbte_nro: 0,
            fecha_emision: fechaPrev,
            imp_neto: mPrev.imp_neto,
            imp_iva: mPrev.imp_iva,
            alicuota_iva: mPrev.alicuota_iva,
            imp_total: mPrev.imp_total,
            cae: '00000000000000',
            cae_vto: fechaPrev,
            origen_emision: 'ARCA_LAB_SIMULADO',
            es_ensayo_sin_validez: true
        };
        const pdfBuf = await generarPdfFacturaLegalProductor({ factura: facturaPrev, campana: camp, productor: prod, orden: ordPrev });
        const filename = `ENSAYO_SIN_VALIDEZ_${camp.codigo}.pdf`;
        const savedPrev = await guardarArchivoBinarioPool({
            db,
            buffer: pdfBuf,
            nombreOriginal: filename,
            mimeType: 'application/pdf',
            ext: 'pdf',
            categoria: 'FACTURA_PRODUCTOR',
            campanaId: camp.id,
            productorId: prod.id,
            actorTipo: String(actor.tipo || 'PRODUCTOR'),
            actorLabel: 'Vista previa ensayo sin validez fiscal'
        });
        return {
            preview_ensayo_sin_validez: true,
            url_publica: savedPrev.url_publica,
            filename,
            archivo_uid: savedPrev.archivo_uid,
            mensaje: 'Documento de ensayo generado sin contactar a ARCA ni registrar factura fiscal.'
        };
    }

    if (prod.arca_delegacion_estado !== 'ACTIVA' || !prod.arca_pto_vta_ws) {
        throw crearErrorHttp(409, 'Tu delegación ARCA wsfe todavía no está activa. Configurá tu Punto de Venta y probá la conexión desde "Cuenta y ARCA".');
    }

    const ordFilter = Array.isArray(ordenIds) && ordenIds.length > 0
        ? `AND o.id = ANY($2::bigint[])`
        : '';
    const ordParams = Array.isArray(ordenIds) && ordenIds.length > 0
        ? [camp.id, ordenIds.map(Number)]
        : [camp.id];

    const ordRes = await db.query(
        `SELECT o.*
         FROM public.pool_ordenes o
         WHERE o.campana_id = $1
           AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
           ${ordFilter}
           AND NOT EXISTS (
               SELECT 1 FROM public.pool_productor_facturas_arca fa
               WHERE fa.orden_id = o.id AND fa.estado = 'EMITIDA'
           )
         ORDER BY o.id ASC`,
        ordParams
    );

    if (ordRes.rowCount === 0) {
        return {
            emitidas: [],
            ya_emitidas: true,
            errores: [],
            mensaje: 'Todas las órdenes seleccionadas ya tienen su factura emitida.'
        };
    }

    const afipClient = isLab ? null : new (obtenerAfipClass())({
        CUIT: parseInt(String(prod.cuit).replace(/\D+/g, ''), 10),
        cert: CERTIFICADOS[ENTORNO].CERT,
        key: CERTIFICADOS[ENTORNO].KEY,
        res_folder: path.resolve(__dirname, '../../facturacion/certs/'),
        production: ENTORNO === 'PROD'
    });

    const ptoVta = Number(prod.arca_pto_vta_ws);
    const fechaEmision = new Date().toISOString().slice(0, 10);
    const caeVto = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
    const emitidas = [];
    const errores = [];

    for (const ord of ordRes.rows) {
        try {
            const m = calcularMontosFacturaOrden(ord, camp, prod);
            let cbteNro;
            let cae;
            let vtoFinal = caeVto;
            const origenEmision = isLab ? 'ARCA_LAB_SIMULADO' : 'ARCA_WSFE_DELEGADO';

            if (isLab) {
                const maxR = await db.query(
                    `SELECT COALESCE(MAX(cbte_nro), 0)::bigint AS mx
                     FROM public.pool_productor_facturas_arca
                     WHERE productor_id = $1 AND pto_vta = $2 AND tipo_cbte = $3`,
                    [prod.id, ptoVta, m.tipoCbte]
                );
                cbteNro = Number(maxR.rows[0].mx) + 1;
                cae = `79999${padLeft(Date.now() % 1000000, 6)}${padLeft(cbteNro, 3)}`;
            } else {
                const lastV = await afipClient.ElectronicBilling.getLastVoucher(ptoVta, m.tipoCbte);
                cbteNro = Number(lastV) + 1;
                const reqData = {
                    CantReg: 1,
                    PtoVta: ptoVta,
                    CbteTipo: m.tipoCbte,
                    Concepto: 1,
                    DocTipo: 80,
                    DocNro: parseInt(String(ord.comprador_cuit).replace(/\D+/g, ''), 10),
                    CbteDesde: cbteNro,
                    CbteHasta: cbteNro,
                    CbteFch: fechaEmision.replace(/-/g, ''),
                    ImpTotal: m.imp_total,
                    ImpTotConc: 0,
                    ImpNeto: m.imp_neto,
                    ImpOpEx: 0,
                    ImpIVA: m.imp_iva,
                    ImpTrib: 0,
                    MonId: 'PES',
                    MonCotiz: 1,
                    CondicionIVAReceptorId: m.condRecId,
                    ...(m.tipoCbte !== 11 ? {
                        Iva: [{ Id: m.alic_iva_id, BaseImp: m.imp_neto, Importe: m.imp_iva }]
                    } : {})
                };
                const resp = await afipClient.ElectronicBilling.createVoucher(reqData);
                cae = String(resp.CAE || '');
                if (resp.CAEFchVto) {
                    const s = String(resp.CAEFchVto);
                    vtoFinal = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
                }
            }

            const nroFmt = `FC-${m.letra}-${padLeft(ptoVta, 5)}-${padLeft(cbteNro, 8)}`;
            const facObj = {
                origen_emision: origenEmision,
                cuit_emisor: String(prod.cuit).replace(/\D+/g, ''),
                cuit_receptor: String(ord.comprador_cuit).replace(/\D+/g, ''),
                razon_social_receptor: ord.comprador_razon_social || ord.comprador_nombre_fantasia,
                condicion_iva_receptor: ord.comprador_condicion_iva || 'Responsable Inscripto',
                tipo_cbte: m.tipoCbte,
                pto_vta: ptoVta,
                cbte_nro: cbteNro,
                fecha_emision: fechaEmision,
                cae,
                cae_vto: vtoFinal,
                imp_neto: m.imp_neto,
                imp_iva: m.imp_iva,
                alicuota_iva: m.alicuota_iva,
                imp_total: m.imp_total
            };

            const pdfBuf = await generarPdfFacturaLegalProductor({ factura: facObj, campana: camp, productor: prod, orden: ord });
            const savedPdf = await guardarArchivoBinarioPool({
                db,
                buffer: pdfBuf,
                nombreOriginal: `${nroFmt}_${ord.codigo_orden}.pdf`,
                mimeType: 'application/pdf',
                ext: 'pdf',
                categoria: 'FACTURA_PRODUCTOR',
                campanaId: camp.id,
                productorId: prod.id,
                ordenId: ord.id,
                actorTipo: isLab ? 'SISTEMA' : 'PRODUCTOR',
                actorLabel: prod.razon_social || prod.nombre_marca
            });

            await ejecutarTransaccion(async (client) => {
                await client.query(
                    `INSERT INTO public.pool_productor_facturas_arca (
                        campana_id, orden_id, productor_id, origen_emision,
                        cuit_emisor, razon_social_emisor, cuit_receptor, razon_social_receptor, condicion_iva_receptor,
                        tipo_cbte, pto_vta, cbte_nro, numero_comprobante_fmt, cae, cae_vto, fecha_emision,
                        imp_neto, imp_iva, alicuota_iva, imp_total, pdf_archivo_id, estado, metadata_json
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::date,$16::date,$17,$18,$19,$20,$21,'EMITIDA',$22::jsonb)`,
                    [
                        camp.id, ord.id, prod.id, origenEmision,
                        facObj.cuit_emisor, prod.razon_social, facObj.cuit_receptor, facObj.razon_social_receptor, facObj.condicion_iva_receptor,
                        m.tipoCbte, ptoVta, cbteNro, nroFmt, cae, vtoFinal, fechaEmision,
                        m.imp_neto, m.imp_iva, m.alicuota_iva, m.imp_total, savedPdf.id,
                        JSON.stringify({ simulado_laboratorio: isLab })
                    ]
                );
                await client.query(
                    `UPDATE public.pool_ordenes
                     SET factura_productor_nro = $2,
                         factura_productor_archivo_id = $3,
                         updated_at = NOW()
                     WHERE id = $1`,
                    [ord.id, nroFmt, savedPdf.id]
                );
            });

            emitidas.push({
                orden_id: Number(ord.id),
                codigo_orden: ord.codigo_orden,
                comprador_razon_social: facObj.razon_social_receptor,
                numero_comprobante_fmt: nroFmt,
                cae,
                cae_vto: vtoFinal,
                imp_total: m.imp_total,
                origen_emision: origenEmision,
                pdf_url: savedPdf.url_publica
            });
        } catch (errOrd) {
            errores.push({ orden_id: Number(ord.id), codigo_orden: ord.codigo_orden, error: errOrd.message });
        }
    }

    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (campana_id, actor_tipo, actor_id, actor_nombre, tipo_evento, entidad_afectada, visible_cliente, payload)
         VALUES ($1,$2,$3,$4,'FACTURACION_MASIVA_ARCA_EMITIDA','FACTURACION_PRODUCTOR',FALSE,$5::jsonb)`,
        [
            camp.id,
            String(actor.tipo || 'PRODUCTOR'),
            String(actor.id || prod.id),
            String(actor.nombre || prod.nombre_marca),
            JSON.stringify({ emitidas_count: emitidas.length, errores_count: errores.length, simulado_laboratorio: isLab })
        ]
    );

    return {
        simulado_laboratorio: isLab,
        emitidas,
        errores,
        mensaje: emitidas.length > 0
            ? `${emitidas.length} factura(s) emitida(s)${isLab ? ' en modo simulación Laboratorio' : ' en ARCA'}.`
            : 'No se pudo emitir ninguna factura.'
    };
}

// ============================================================================
// EMPAQUETADOR ZIP NATIVO (ZERO DEPENDENCIAS: CRC32 + DEFLATE)
// ============================================================================
const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        tbl[i] = c >>> 0;
    }
    return tbl;
})();

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function crearZipBuffer(entries = []) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const ent of entries) {
        const nameBuf = Buffer.from(String(ent.name).replace(/\\/g, '/'), 'utf8');
        const dataBuf = Buffer.isBuffer(ent.data) ? ent.data : Buffer.from(ent.data);
        const crc = crc32(dataBuf);
        const comp = zlib.deflateRawSync(dataBuf);

        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0, 6);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt16LE(0, 10);
        lh.writeUInt16LE(0x5421, 12);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(comp.length, 18);
        lh.writeUInt32LE(dataBuf.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        lh.writeUInt16LE(0, 28);
        localParts.push(lh, nameBuf, comp);

        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0);
        ch.writeUInt16LE(20, 4);
        ch.writeUInt16LE(20, 6);
        ch.writeUInt16LE(0, 8);
        ch.writeUInt16LE(8, 10);
        ch.writeUInt16LE(0, 12);
        ch.writeUInt16LE(0x5421, 14);
        ch.writeUInt32LE(crc, 16);
        ch.writeUInt32LE(comp.length, 20);
        ch.writeUInt32LE(dataBuf.length, 24);
        ch.writeUInt16LE(nameBuf.length, 28);
        ch.writeUInt16LE(0, 30);
        ch.writeUInt16LE(0, 32);
        ch.writeUInt16LE(0, 34);
        ch.writeUInt16LE(0, 36);
        ch.writeUInt32LE(0, 38);
        ch.writeUInt32LE(offset, 42);
        centralParts.push(ch, nameBuf);

        offset += lh.length + nameBuf.length + comp.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

async function generarZipContableFacturasLote(db, { productorId, campanaId }) {
    const cRes = await db.query(
        `SELECT id, codigo FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 LIMIT 1`,
        [Number(campanaId), Number(productorId)]
    );
    if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');
    const camp = cRes.rows[0];

    const facRes = await db.query(
        `SELECT fa.*, a.archivo_uid, a.nombre_original
         FROM public.pool_productor_facturas_arca fa
         LEFT JOIN public.pool_archivos a ON a.id = fa.pdf_archivo_id
         WHERE fa.campana_id = $1 AND fa.estado = 'EMITIDA'
         ORDER BY fa.pto_vta ASC, fa.tipo_cbte ASC, fa.cbte_nro ASC`,
        [camp.id]
    );

    const entries = [];
    const csvLines = ['Fecha;Tipo;PuntoVenta;Numero;CUIT_Receptor;Razon_Social;Neto;Alic_IVA;IVA;Total;CAE;CAE_Vto;Origen'];
    let pdfsCount = 0;

    for (const f of facRes.rows) {
        csvLines.push([
            String(f.fecha_emision).slice(0, 10),
            f.tipo_cbte,
            padLeft(f.pto_vta, 5),
            padLeft(f.cbte_nro, 8),
            f.cuit_receptor,
            `"${String(f.razon_social_receptor || '').replace(/"/g, '""')}"`,
            Number(f.imp_neto).toFixed(2),
            Number(f.alicuota_iva).toFixed(2),
            Number(f.imp_iva).toFixed(2),
            Number(f.imp_total).toFixed(2),
            f.cae || '',
            f.cae_vto ? String(f.cae_vto).slice(0, 10) : '',
            f.origen_emision
        ].join(';'));

        if (f.archivo_uid) {
            const found = await obtenerArchivoPoolPorUid(db, f.archivo_uid).catch(() => null);
            if (found && fs.existsSync(found.absPath)) {
                entries.push({
                    name: `PDFs/${f.numero_comprobante_fmt || f.archivo_uid}.pdf`,
                    data: await fs.promises.readFile(found.absPath)
                });
                pdfsCount++;
            }
        }
    }

    entries.push({
        name: `Libro_IVA_Ventas_${camp.codigo}.csv`,
        data: Buffer.from('\uFEFF' + csvLines.join('\r\n'), 'utf8')
    });

    const pkg = await exportarPaqueteContableLote(db, { productorId, campanaId });
    const pkgFile = await obtenerArchivoPoolPorUid(db, pkg.archivo_uid).catch(() => null);
    if (pkgFile && fs.existsSync(pkgFile.absPath)) {
        entries.push({
            name: pkg.filename,
            data: await fs.promises.readFile(pkgFile.absPath)
        });
    }

    const zipBuf = crearZipBuffer(entries);
    const filename = `Facturas_y_LibroIVA_${camp.codigo}.zip`;
    const savedZip = await guardarArchivoBinarioPool({
        db,
        buffer: zipBuf,
        nombreOriginal: filename,
        mimeType: 'application/zip',
        ext: 'zip',
        categoria: 'FACTURAS_LOTE_ZIP',
        campanaId: camp.id,
        productorId: Number(productorId),
        actorTipo: 'SISTEMA',
        actorLabel: 'ZIP Contable Lote'
    });

    return {
        archivo_uid: savedZip.archivo_uid,
        url_publica: savedZip.url_publica,
        filename,
        cantidad_pdfs: pdfsCount,
        cantidad_registros: facRes.rowCount,
        bytes: savedZip.bytes
    };
}

module.exports = {
    esModoLaboratorioAfip,
    esCampanaDeEnsayo,
    calcularMontosFacturaOrden,
    exportarPaqueteContableLote,
    importarFacturasPdfLote,
    configurarArcaDelegadoProductor,
    probarConexionArcaDelegado,
    emitirFacturasMasivasArcaLote,
    generarZipContableFacturasLote
};
