'use strict';

/**
 * Generación de rótulos físicos Zebra 203 dpi (^PW830 ^LL280 doble columna 50x25mm)
 * y alternativa PDF para cajas lisas en recepción de Pool Mayorista.
 *
 * Garantía estricta de paridad: cuando el total de etiquetas es impar (ej. 1 o 3 cajas),
 * en el último bloque ^XA...^XZ la mitad derecha (X >= 420) queda 100% vacía sin ningún
 * comando ZPL que repita QR o pise coordenadas.
 */

const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const { despacharZplAZebra } = require('../../services/zebraPrintBridgeService');

const OFFSET_COL_IZQ = 23;
const OFFSET_COL_DER = 443;

function limpiarTextoZpl(texto = '') {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\^~\\]/g, ' ')
        .replace(/[^\x20-\x7E]/g, ' ')
        .trim();
}

function truncar(texto = '', maxLen = 28) {
    const clean = limpiarTextoZpl(texto);
    if (clean.length <= maxLen) return clean;
    return `${clean.slice(0, Math.max(1, maxLen - 1))}.`;
}

function escapeXml(str = '') {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Renderiza UNA etiqueta individual dentro de su columna (ancho máx 380 dots a partir de offsetX).
 * Coordenadas garantizadas dentro de [offsetX, offsetX + 380].
 */
function renderRotuloCajaZpl(caja, offsetX) {
    const x = Number(offsetX);
    const codigoCampana = truncar(caja.campana_codigo || 'POOL', 16);
    const codigoOrden = truncar(caja.codigo_orden || 'PM', 14);
    const numCaja = Number(caja.numero_caja_en_orden || 1);
    const totalOrden = Number(caja.cantidad_cajas_orden || 1);
    const estadoQc = String(caja.estado_qc || 'PENDIENTE').toUpperCase();
    const marcaProd = truncar(`${caja.nombre_marca || ''} ${caja.producto_nombre || ''}`.trim(), 21);
    const envase = truncar(caja.tipo_envase || `${caja.peso_neto_caja_kg || 10} kg`, 21);
    const comprador = truncar(caja.comprador_nombre || 'Cliente Pool', 21);
    const codigoRotulo = truncar(caja.codigo_rotulo || `${codigoOrden}-C${String(numCaja).padStart(2, '0')}`, 22);
    const qrPayload = limpiarTextoZpl(`LAMDA-POOL|${codigoRotulo}|${codigoOrden}|QC:${estadoQc}`);

    let bannerZpl = '';
    if (estadoQc === 'CUARENTENA') {
        bannerZpl = [
            `^FO${x},36^GB374,34,34^FS`,
            `^FO${x + 10},44^FR^A0N,22,22^FD!! CUARENTENA !! C${numCaja}/${totalOrden}^FS`
        ].join('\n');
    } else if (estadoQc === 'APROBADA' || estadoQc === 'ENTREGADA') {
        bannerZpl = [
            `^FO${x},36^GB374,32,2^FS`,
            `^FO${x + 10},43^A0N,21,21^FDQC: ${estadoQc} · CAJA ${numCaja}/${totalOrden}^FS`
        ].join('\n');
    } else {
        bannerZpl = [
            `^FO${x},36^GB374,30,1^FS`,
            `^FO${x + 10},43^A0N,20,20^FDQC: PENDIENTE · CAJA ${numCaja}/${totalOrden}^FS`
        ].join('\n');
    }

    const xQr = x + 245; // 245 + ~120 = 365 <= 380 dots dentro de la columna
    return [
        `^FO${x},10^A0N,20,20^FD${codigoCampana} / ${codigoOrden}^FS`,
        bannerZpl,
        `^FO${x},78^A0N,20,20^FD${marcaProd}^FS`,
        `^FO${x},104^A0N,18,18^FD${envase}^FS`,
        `^FO${x},130^A0N,20,20^FD${comprador}^FS`,
        `^FO${x},160^A0N,18,18^FDID: ${codigoRotulo}^FS`,
        `^FO${x},186^A0N,16,16^FDLAMDA DEPOSITO LP^FS`,
        `^FO${xQr},76^BQN,2,3^FDLA,${qrPayload}^FS`
    ].join('\n');
}

/**
 * Genera bloques ZPL ^XA...^XZ en pares de 2 etiquetas (50x25 mm x 2 = ^PW830 ^LL280).
 * Si cajas.length es impar, la columna derecha de la última fila queda completamente vacía.
 */
function generarZplDobleColumnaCajas(cajas = []) {
    if (!Array.isArray(cajas) || cajas.length === 0) {
        return { zpl: '', filas: 0, total_etiquetas: 0 };
    }
    const bloques = [];
    for (let i = 0; i < cajas.length; i += 2) {
        const izq = cajas[i];
        const der = cajas[i + 1] || null;
        const lines = [
            '^XA',
            '^CI28',
            '^PW830',
            '^LL280',
            '^LH0,0',
            renderRotuloCajaZpl(izq, OFFSET_COL_IZQ)
        ];
        if (der) {
            lines.push(renderRotuloCajaZpl(der, OFFSET_COL_DER));
        }
        lines.push('^XZ');
        bloques.push(lines.join('\n'));
    }
    return {
        zpl: bloques.join('\n\n'),
        filas: bloques.length,
        total_etiquetas: cajas.length
    };
}

function renderColumnaSvg(caja, offsetX, qrSvgMarkup = '') {
    if (!caja) {
        return `
            <rect x="${offsetX}" y="8" width="374" height="260" rx="8" fill="#f8fafc" stroke="#cbd5e1" stroke-dasharray="6 4" />
            <text x="${offsetX + 187}" y="138" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#94a3b8" font-weight="700">
                MITAD DERECHA EN BLANCO
            </text>
            <text x="${offsetX + 187}" y="158" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#94a3b8">
                (Cantidad impar — sin duplicado)
            </text>
        `;
    }

    const estadoQc = String(caja.estado_qc || 'PENDIENTE').toUpperCase();
    const isCuarentena = estadoQc === 'CUARENTENA';
    const isAprobada = estadoQc === 'APROBADA' || estadoQc === 'ENTREGADA';
    const bannerBg = isCuarentena ? '#0f172a' : (isAprobada ? '#ecfdf5' : '#fefce8');
    const bannerBorder = isCuarentena ? '#0f172a' : (isAprobada ? '#047857' : '#ca8a04');
    const bannerTextCol = isCuarentena ? '#ffffff' : (isAprobada ? '#065f46' : '#854d0e');
    const numCaja = Number(caja.numero_caja_en_orden || 1);
    const totalOrden = Number(caja.cantidad_cajas_orden || 1);
    const bannerLabel = isCuarentena
        ? `!! CUARENTENA !! C${numCaja}/${totalOrden}`
        : `QC: ${estadoQc} · CAJA ${numCaja}/${totalOrden}`;

    return `
        <rect x="${offsetX}" y="8" width="374" height="260" rx="6" fill="#ffffff" stroke="#cbd5e1" stroke-width="1.5" />
        <text x="${offsetX + 10}" y="28" font-family="monospace" font-size="14" font-weight="800" fill="#0f172a">
            ${escapeXml(truncar(caja.campana_codigo || 'POOL', 16))} / ${escapeXml(truncar(caja.codigo_orden || 'PM', 14))}
        </text>
        <rect x="${offsetX + 8}" y="38" width="358" height="32" rx="4" fill="${bannerBg}" stroke="${bannerBorder}" stroke-width="2" />
        <text x="${offsetX + 18}" y="59" font-family="sans-serif" font-size="15" font-weight="800" fill="${bannerTextCol}">
            ${escapeXml(bannerLabel)}
        </text>
        <text x="${offsetX + 10}" y="94" font-family="sans-serif" font-size="14" font-weight="700" fill="#0f172a">
            ${escapeXml(truncar(`${caja.nombre_marca || ''} ${caja.producto_nombre || ''}`.trim(), 24))}
        </text>
        <text x="${offsetX + 10}" y="118" font-family="sans-serif" font-size="13" fill="#334155">
            ${escapeXml(truncar(caja.tipo_envase || `${caja.peso_neto_caja_kg || 10} kg`, 24))}
        </text>
        <text x="${offsetX + 10}" y="144" font-family="sans-serif" font-size="14" font-weight="700" fill="#0f172a">
            ${escapeXml(truncar(caja.comprador_nombre || 'Cliente Pool', 24))}
        </text>
        <text x="${offsetX + 10}" y="172" font-family="monospace" font-size="13" font-weight="700" fill="#475569">
            ${escapeXml(truncar(caja.codigo_rotulo || '', 24))}
        </text>
        <text x="${offsetX + 10}" y="200" font-family="sans-serif" font-size="11" fill="#64748b">
            LAMDA DEPOSITO LA PLATA
        </text>
        ${qrSvgMarkup ? `<g transform="translate(${offsetX + 245}, 78)">${qrSvgMarkup}</g>` : ''}
    `;
}

async function generarPreviewSvgFilas(cajas = []) {
    const filas = [];
    for (let i = 0; i < cajas.length; i += 2) {
        const izq = cajas[i];
        const der = cajas[i + 1] || null;
        let qrIzq = '';
        let qrDer = '';
        try {
            const rawSvgI = await QRCode.toString(`LAMDA-POOL|${izq.codigo_rotulo}`, { type: 'svg', margin: 0, width: 112 });
            qrIzq = rawSvgI.replace(/<\?xml.*?\?>/g, '');
            if (der) {
                const rawSvgD = await QRCode.toString(`LAMDA-POOL|${der.codigo_rotulo}`, { type: 'svg', margin: 0, width: 112 });
                qrDer = rawSvgD.replace(/<\?xml.*?\?>/g, '');
            }
        } catch (_) {}

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 830 280" style="width:100%;max-width:620px;height:auto;background:#ffffff;border:1px solid #cbd5e1;border-radius:8px;">
            ${renderColumnaSvg(izq, OFFSET_COL_IZQ, qrIzq)}
            ${renderColumnaSvg(der, OFFSET_COL_DER, qrDer)}
        </svg>`;
        filas.push({
            fila: (i / 2) + 1,
            izquierda: izq.codigo_rotulo,
            derecha: der ? der.codigo_rotulo : null,
            svg
        });
    }
    return filas;
}

async function imprimirRotulosCajasZebra(db, { ordenId, cajaIds = null, soloPreview = false }) {
    let sql = `
        SELECT r.*,
               o.codigo_orden,
               o.cantidad_cajas AS cantidad_cajas_orden,
               COALESCE(NULLIF(TRIM(o.comprador_nombre_fantasia), ''), o.comprador_razon_social) AS comprador_nombre,
               c.codigo AS campana_codigo,
               c.producto_nombre,
               c.tipo_envase,
               c.peso_neto_caja_kg,
               p.nombre_marca
        FROM public.pool_cajas_rotulos r
        INNER JOIN public.pool_ordenes o ON o.id = r.orden_id
        INNER JOIN public.pool_campanas c ON c.id = r.campana_id
        INNER JOIN public.pool_productores p ON p.id = c.productor_id
        WHERE r.orden_id = $1
    `;
    const params = [Number(ordenId)];
    if (Array.isArray(cajaIds) && cajaIds.length > 0) {
        sql += ` AND r.id = ANY($2::bigint[])`;
        params.push(cajaIds.map(Number));
    }
    sql += ` ORDER BY r.numero_caja_en_orden ASC`;

    const res = await db.query(sql, params);
    if (res.rowCount === 0) {
        const err = new Error('No hay cajas/rótulos generados para esta orden. Registrá primero la recepción en depósito.');
        err.statusCode = 404;
        throw err;
    }

    const cajas = res.rows;
    const { zpl, filas, total_etiquetas } = generarZplDobleColumnaCajas(cajas);
    const previewFilas = await generarPreviewSvgFilas(cajas);

    let despacho = null;
    if (!soloPreview) {
        despacho = await despacharZplAZebra({
            zplContent: zpl,
            tipoEtiqueta: 'POOL_MAYORISTA_CAJA_QC',
            descripcion: `Pool ${cajas[0].campana_codigo} · ${cajas[0].codigo_orden} (${total_etiquetas} caja/s)`,
            nombreImpresora: 'Zebra'
        });

        await db.query(
            `UPDATE public.pool_cajas_rotulos
             SET impreso_count = impreso_count + 1,
                 ultimo_zebra_queue_id = $2,
                 ultimo_impreso_at = NOW(),
                 updated_at = NOW()
             WHERE id = ANY($1::bigint[])`,
            [cajas.map(c => Number(c.id)), despacho?.queueId ? Number(despacho.queueId) : null]
        );
    }

    return {
        orden_id: Number(ordenId),
        codigo_orden: cajas[0].codigo_orden,
        total_etiquetas,
        filas,
        zpl,
        preview_filas: previewFilas,
        despacho_zebra: despacho
    };
}

async function generarPdfRotulosOrden(db, ordenId) {
    const res = await db.query(
        `SELECT r.*, o.codigo_orden, o.cantidad_cajas AS cantidad_cajas_orden,
                COALESCE(NULLIF(TRIM(o.comprador_nombre_fantasia), ''), o.comprador_razon_social) AS comprador_nombre,
                c.codigo AS campana_codigo, c.producto_nombre, c.tipo_envase, c.peso_neto_caja_kg,
                p.nombre_marca
         FROM public.pool_cajas_rotulos r
         INNER JOIN public.pool_ordenes o ON o.id = r.orden_id
         INNER JOIN public.pool_campanas c ON c.id = r.campana_id
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE r.orden_id = $1
         ORDER BY r.numero_caja_en_orden ASC`,
        [Number(ordenId)]
    );
    if (res.rowCount === 0) {
        const err = new Error('No hay rótulos para generar PDF.');
        err.statusCode = 404;
        throw err;
    }

    const cajas = res.rows;
    const doc = new PDFDocument({ size: 'A4', margin: 28 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));

    const donePromise = new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    doc.fontSize(14).font('Helvetica-Bold').text(`Rótulos Físicos Depósito LAMDA — ${cajas[0].codigo_orden}`);
    doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`${cajas[0].campana_codigo} · ${cajas[0].nombre_marca} — ${cajas[0].producto_nombre}`);
    doc.moveDown(0.8);

    for (let i = 0; i < cajas.length; i++) {
        const caja = cajas[i];
        const col = i % 2;
        const rowOnPage = Math.floor((i % 8) / 2);
        if (i > 0 && i % 8 === 0) doc.addPage();

        const x = col === 0 ? 28 : 306;
        const y = 90 + rowOnPage * 170;
        const isCuar = caja.estado_qc === 'CUARENTENA';

        doc.save();
        doc.roundedRect(x, y, 260, 150, 6).strokeColor('#94a3b8').stroke();
        doc.rect(x + 8, y + 8, 244, 24).fill(isCuar ? '#0f172a' : '#ecfdf5');
        doc.fillColor(isCuar ? '#ffffff' : '#065f46').font('Helvetica-Bold').fontSize(10)
            .text(`${isCuar ? '!! CUARENTENA !!' : `QC: ${caja.estado_qc}`} · CAJA ${caja.numero_caja_en_orden}/${caja.cantidad_cajas_orden}`, x + 14, y + 15);
        doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(10).text(caja.comprador_nombre, x + 10, y + 42, { width: 160 });
        doc.font('Helvetica').fontSize(9).text(`${caja.nombre_marca} — ${caja.producto_nombre}`, x + 10, y + 66, { width: 160 });
        doc.text(caja.tipo_envase, x + 10, y + 92, { width: 160 });
        doc.font('Helvetica-Bold').fontSize(9).text(caja.codigo_rotulo, x + 10, y + 120, { width: 160 });

        try {
            const qrBuf = await QRCode.toBuffer(`LAMDA-POOL|${caja.codigo_rotulo}`, { width: 72, margin: 0 });
            doc.image(qrBuf, x + 178, y + 46, { width: 72, height: 72 });
        } catch (_) {}
        doc.restore();
    }

    doc.end();
    const buffer = await donePromise;
    return { buffer, filename: `Rotulos_${cajas[0].codigo_orden}.pdf` };
}

module.exports = {
    OFFSET_COL_IZQ,
    OFFSET_COL_DER,
    renderRotuloCajaZpl,
    generarZplDobleColumnaCajas,
    generarPreviewSvgFilas,
    imprimirRotulosCajasZebra,
    generarPdfRotulosOrden
};
