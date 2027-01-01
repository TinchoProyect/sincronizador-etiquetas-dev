'use strict';

/**
 * Generador PDF A4 ejecutivo del Acta de Liquidación de Tienda / Nodo.
 * Pensado para compartirle al titular de la tienda (o archivar en tesorería) con el detalle
 * auditable al centavo de cada pedido liquidado, retenciones fiscales y destino de acreditación/pago.
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

function fmtMoneda(val) {
    const num = Number(val || 0);
    const abs = Math.abs(num).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${num < 0 ? '-' : ''}$ ${abs}`;
}

function fmtFecha(val, conHora = false) {
    if (!val) return '—';
    const d = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(d.getTime())) return String(val).slice(0, 10);
    const opts = { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric' };
    if (conHora) {
        opts.hour = '2-digit';
        opts.minute = '2-digit';
    }
    return d.toLocaleString('es-AR', opts);
}

function cleanHex(c, fallback = '#0f766e') {
    const s = String(c || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(s) ? s : fallback;
}

/**
 * @param {Object} acta - Resultado de `obtenerDetalleActaLiquidacionNodo`
 * @returns {Promise<Buffer>}
 */
async function generarPdfActaLiquidacionNodo(acta = {}) {
    const accent = cleanHex(acta.nodo_color_primario, '#0f766e');
    const logoPath = path.join(__dirname, '../../app-etiquetas/img/logo_LAMDA.png');
    const hasLogo = fs.existsSync(logoPath);

    const doc = new PDFDocument({
        size: 'A4',
        margins: { top: 36, bottom: 42, left: 36, right: 36 },
        info: {
            Title: `Acta de Liquidación ${acta.codigo_liquidacion || ''}`,
            Author: 'LAMDA',
            Subject: `Liquidación de comisiones — ${acta.nombre_marca || 'Tienda'}`
        }
    });

    const chunks = [];
    doc.on('data', c => chunks.push(c));
    const done = new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    const pageW = doc.page.width;
    const left = 36;
    const right = pageW - 36;
    const contentW = right - left;

    // 1. Franja superior y encabezado limpio
    doc.rect(0, 0, pageW, 6).fill(accent);
    let y = 26;

    if (hasLogo) {
        try {
            doc.image(logoPath, left, y, { fit: [120, 34] });
        } catch (_) {}
    } else {
        doc.font('Helvetica-Bold').fontSize(16).fillColor('#0f172a').text('LAMDA', left, y + 6);
    }

    // Título derecha
    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a')
        .text('ACTA DE LIQUIDACIÓN', left, y, { width: contentW, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(11).fillColor(accent)
        .text(String(acta.codigo_liquidacion || 'LIQ'), left, y + 19, { width: contentW, align: 'right' });
    doc.font('Helvetica').fontSize(8.5).fillColor('#64748b')
        .text(`Emitida: ${fmtFecha(acta.created_at, true)}${acta.es_simulacion ? '  ·  SIMULACIÓN' : ''}`, left, y + 33, { width: contentW, align: 'right' });

    y += 52;
    doc.moveTo(left, y).lineTo(right, y).strokeColor('#cbd5e1').lineWidth(0.8).stroke();
    y += 12;

    // 2. Panel Tienda / Titular / Destino
    const boxH = 66;
    doc.roundedRect(left, y, contentW, boxH, 6).fillAndStroke('#f8fafc', '#e2e8f0');
    const colW = (contentW - 24) / 2;

    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(accent).text('TIENDA / NODO', left + 12, y + 9);
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a')
        .text(String(acta.nombre_marca || 'Tienda'), left + 12, y + 19, { width: colW });
    doc.font('Helvetica').fontSize(8.2).fillColor('#475569')
        .text(`Titular / Gestor: ${acta.gestor_nombre || '—'}`, left + 12, y + 34, { width: colW })
        .text(`Ledger Tienda: ${acta.codigo_bunker_subcuenta || '—'} (${acta.codigo_nodo || ''})`, left + 12, y + 46, { width: colW });

    const esCtaTitular = String(acta.destino_pago || '').toUpperCase() === 'CUENTA_CORRIENTE_TITULAR';
    const destinoLabel = esCtaTitular
        ? `Acreditado en Cuenta Corriente ${acta.codigo_bunker_cliente_madre || 'Titular'}`
        : `Pago Directo al Gestor${acta.referencia_pago ? ` (Ref.: ${acta.referencia_pago})` : ''}`;

    doc.font('Helvetica-Bold').fontSize(7.2).fillColor(accent).text('DESTINO DE LIQUIDACIÓN', left + 12 + colW + 8, y + 9);
    doc.font('Helvetica-Bold').fontSize(9.2).fillColor('#0f172a')
        .text(destinoLabel, left + 12 + colW + 8, y + 20, { width: colW });
    const canastosTxt = Array.isArray(acta.lotes_canasto_codigos) && acta.lotes_canasto_codigos.length > 0
        ? acta.lotes_canasto_codigos.join(', ')
        : (acta.codigo_canasto || 'Liquidación por ventas seleccionadas');
    doc.font('Helvetica').fontSize(8.2).fillColor('#475569')
        .text(`Canasto(s): ${canastosTxt}`, left + 12 + colW + 8, y + 35, { width: colW })
        .text(`Operaciones incluidas: ${Number(acta.cantidad_ordenes || 0)} venta(s)`, left + 12 + colW + 8, y + 47, { width: colW });

    y += boxH + 14;

    // 3. Tarjetas de Resumen Económico
    const cardGap = 7;
    const totalEmpFlete = Number(acta.total_costo_empaque_lamda || 0) + Number(acta.total_costo_flete_lamda || 0);
    const cards = [
        { label: 'VENTA A COMPRADORES', val: fmtMoneda(acta.total_venta_vecinos), color: '#0f172a', bg: '#f1f5f9', border: '#cbd5e1' },
        { label: '(-) BASE LAMDA', val: `-${fmtMoneda(acta.total_base_lamda)}`, color: '#334155', bg: '#f8fafc', border: '#e2e8f0' },
        { label: '(-) RET. FISCAL', val: `-${fmtMoneda(acta.total_retencion_fiscal_margen)}`, color: '#92400e', bg: '#fffbeb', border: '#fde68a' },
        { label: '(-) EMPAQUE / FLETE', val: totalEmpFlete > 0.005 ? `-${fmtMoneda(totalEmpFlete)}` : '$ 0,00', color: '#475569', bg: '#f8fafc', border: '#cbd5e1' },
        { label: '(=) UTILIDAD NETA', val: fmtMoneda(acta.ganancia_neta_gestor), color: '#065f46', bg: '#ecfdf5', border: '#6ee7b7' }
    ];
    const cardW = (contentW - cardGap * 4) / 5;
    const cardH = 48;
    cards.forEach((c, idx) => {
        const cx = left + idx * (cardW + cardGap);
        doc.roundedRect(cx, y, cardW, cardH, 5).fillAndStroke(c.bg, c.border);
        doc.font('Helvetica-Bold').fontSize(6.2).fillColor('#64748b')
            .text(c.label, cx + 6, y + 10, { width: cardW - 12 });
        doc.font('Helvetica-Bold').fontSize(9.8).fillColor(c.color)
            .text(c.val, cx + 6, y + 24, { width: cardW - 12 });
    });
    y += cardH + 10;

    // Detalle adicional de compensación (flete, empaque, efectivo en mano)
    const extraParts = [];
    if (Number(acta.total_costo_empaque_lamda || 0) > 0.005) extraParts.push(`Empaque: -${fmtMoneda(acta.total_costo_empaque_lamda)}`);
    if (Number(acta.total_costo_flete_lamda || 0) > 0.005) extraParts.push(`Flete postal: -${fmtMoneda(acta.total_costo_flete_lamda)}`);
    if (Number(acta.total_transferencias_lamda || 0) > 0.005) extraParts.push(`Cobros por transf. en LAMDA: ${fmtMoneda(acta.total_transferencias_lamda)}`);
    if (Number(acta.total_efectivo_mano_gestor || 0) > 0.005) extraParts.push(`Cobros en efectivo en mano gestor: ${fmtMoneda(acta.total_efectivo_mano_gestor)}`);

    const dirLabel = String(acta.direccion_compensacion || '') === 'GESTOR_RINDE_A_LAMDA'
        ? `Gestor rinde a LAMDA: ${fmtMoneda(acta.monto_compensacion_final)}`
        : (String(acta.direccion_compensacion || '') === 'LAMDA_TRANSFIERE_A_GESTOR'
            ? `Monto neto acreditado / pagado al titular: ${fmtMoneda(acta.monto_compensacion_final)}`
            : 'Saldo compensado ($ 0,00)');

    doc.roundedRect(left, y, contentW, 24, 4).fillAndStroke('#f0fdf4', '#bbf7d0');
    doc.font('Helvetica-Bold').fontSize(8.2).fillColor('#166534')
        .text(dirLabel, left + 10, y + 7.5, { width: contentW * 0.48 });
    if (extraParts.length > 0) {
        doc.font('Helvetica').fontSize(7.1).fillColor('#475569')
            .text(extraParts.join('  ·  '), left + 10, y + 8, { width: contentW - 20, align: 'right' });
    }
    y += 36;

    // 4. Tabla de pedidos liquidados
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#0f172a').text('DETALLE DE OPERACIONES LIQUIDADAS', left, y);
    y += 14;

    const cols = [
        { label: 'Pedido', w: 56, align: 'left' },
        { label: 'Comprador', w: 102, align: 'left' },
        { label: 'Pago', w: 46, align: 'left' },
        { label: 'Venta', w: 60, align: 'right' },
        { label: 'Base', w: 60, align: 'right' },
        { label: 'Ret. Fisc.', w: 52, align: 'right' },
        { label: 'Emp./Flete', w: 72, align: 'right' },
        { label: 'Utilidad', w: contentW - (56 + 102 + 46 + 60 + 60 + 52 + 72), align: 'right' }
    ];

    const dibujarHeaderTabla = (yy) => {
        doc.rect(left, yy, contentW, 18).fill(accent);
        let x = left + 5;
        doc.font('Helvetica-Bold').fontSize(7.2).fillColor('#ffffff');
        for (const c of cols) {
            doc.text(c.label, x, yy + 5.5, { width: c.w - 8, align: c.align });
            x += c.w;
        }
        return yy + 18;
    };

    y = dibujarHeaderTabla(y);

    const ordenes = Array.isArray(acta.detalle_ordenes_json) ? acta.detalle_ordenes_json : [];
    for (let i = 0; i < ordenes.length; i++) {
        const o = ordenes[i];
        const itemsList = Array.isArray(o.items) ? o.items : [];
        const neededH = 20 + (itemsList.length * 10);
        if (y + neededH > doc.page.height - 95) {
            doc.addPage();
            y = 36;
            y = dibujarHeaderTabla(y);
        }
        if (i % 2 === 1) {
            doc.rect(left, y, contentW, 18).fill('#f8fafc');
        }
        const mpRaw = String(o.medio_pago || 'TRANSFERENCIA').toUpperCase();
        const mpLabel = mpRaw.includes('EFECT') ? 'Efectivo' : (mpRaw.includes('CORTES') ? 'Cortesía' : 'Transf.');
        const empModUp = String(o.empaque_modalidad || '').toUpperCase();
        const empValNum = Number(o.costo_empaque_lamda || 0) + Number(o.costo_flete_lamda || 0);
        const empLabel = empValNum > 0.005
            ? fmtMoneda(empValNum)
            : (empModUp === 'PROPIO_GESTOR' && Number(o.empaque_cantidad_usada || 0) > 0
                ? `${Number(o.empaque_cantidad_usada)}x Prop. $0`
                : '$ 0,00');
        let x = left + 5;
        const vals = [
            `#${o.codigo_pedido || o.pedido_id || ''}`,
            String(o.comprador || o.vecino_nombre || 'Consumidor Final').slice(0, 22),
            mpLabel,
            fmtMoneda(o.venta_vecino ?? o.subtotal_productos ?? o.ingreso_bruto),
            fmtMoneda(o.costo_base_lamda),
            fmtMoneda(o.retencion_fiscal_margen),
            empLabel,
            fmtMoneda(o.utilidad_neta_gestor ?? o.ganancia_neta_gestor)
        ];
        doc.font('Helvetica').fontSize(7.6).fillColor('#1e293b');
        cols.forEach((c, idx) => {
            if (idx === 0 || idx === cols.length - 1) doc.font('Helvetica-Bold');
            else doc.font('Helvetica');
            if (idx === cols.length - 1) doc.fillColor('#065f46');
            else doc.fillColor('#1e293b');
            doc.text(vals[idx], x, y + 5, { width: c.w - 8, align: c.align, lineBreak: false });
            x += c.w;
        });
        y += 18;

        if (itemsList.length > 0) {
            doc.font('Helvetica').fontSize(6.8).fillColor('#64748b');
            for (const it of itemsList) {
                const desc = it.etiqueta_oficial_lamda || `${it.sku_nodo ? `[${it.sku_nodo}] ` : ''}${it.nombre_oficial_lamda || it.nombre_publico || 'Producto'}`;
                doc.text(`• ${Number(it.cantidad || 1)}× ${desc}`, left + 14, y + 1, { width: contentW - 24 });
                y += 10;
            }
            y += 2;
        }
        doc.moveTo(left, y).lineTo(right, y).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
    }

    // Fila total de tabla
    y += 2;
    doc.rect(left, y, contentW, 20).fill('#f1f5f9');
    let tx = left + 5;
    const totVals = [
        'TOTAL',
        `${ordenes.length} venta(s)`,
        '',
        fmtMoneda(acta.total_venta_vecinos),
        fmtMoneda(acta.total_base_lamda),
        fmtMoneda(acta.total_retencion_fiscal_margen),
        fmtMoneda(totalEmpFlete),
        fmtMoneda(acta.ganancia_neta_gestor)
    ];
    cols.forEach((c, idx) => {
        doc.font('Helvetica-Bold').fontSize(7.8).fillColor(idx === cols.length - 1 ? '#065f46' : '#0f172a');
        doc.text(totVals[idx], tx, y + 6, { width: c.w - 8, align: c.align });
        tx += c.w;
    });
    y += 30;

    // 5. Observaciones si existen
    if (acta.observaciones && String(acta.observaciones).trim()) {
        doc.font('Helvetica-Bold').fontSize(7.6).fillColor('#334155').text('OBSERVACIONES', left, y);
        y += 10;
        doc.font('Helvetica').fontSize(7.8).fillColor('#475569')
            .text(String(acta.observaciones).trim(), left, y, { width: contentW });
        y += doc.heightOfString(String(acta.observaciones).trim(), { width: contentW }) + 12;
    }

    // 6. Pie de auditoría contable
    if (y > doc.page.height - 92) {
        doc.addPage();
        y = 36;
    }
    doc.roundedRect(left, y, contentW, 56, 5).fillAndStroke('#f8fafc', '#e2e8f0');
    doc.font('Helvetica-Bold').fontSize(7.2).fillColor('#334155')
        .text('TRAZABILIDAD Y AUDITORÍA CONTABLE', left + 10, y + 8);
    doc.font('Helvetica').fontSize(7.2).fillColor('#475569');
    doc.text(
        `Asiento Ledger Tienda (${acta.codigo_bunker_subcuenta || 'CB-NODO'}): ${acta.movimiento_cc_id ? `#${acta.movimiento_cc_id}` : '—'}  ·  Saldo Tienda post-cierre: ${fmtMoneda(acta.saldo_cta_cte_post_cierre)}`,
        left + 10, y + 20, { width: contentW - 20 }
    );
    doc.text(
        esCtaTitular
            ? `Asiento Cuenta Comercial (${acta.codigo_bunker_cliente_madre || 'CB'}): ${acta.movimiento_cc_madre_id ? `#${acta.movimiento_cc_madre_id}` : '—'}  ·  Saldo Cuenta Titular post-cierre: ${fmtMoneda(acta.saldo_cta_cte_madre_post_cierre)}`
            : `Modalidad: Pago Directo al Gestor${acta.referencia_pago ? ` · Referencia: ${acta.referencia_pago}` : ''} (sin impacto en cuentas corrientes Búnker)`,
        left + 10, y + 31, { width: contentW - 20 }
    );
    doc.font('Helvetica-Oblique').fontSize(6.8).fillColor('#64748b').text(
        'Nota: Los saldos a favor en custodia de clientes finales (vueltos/sobrepagos) permanecen resguardados en el ledger de la tienda y quedan excluidos de la liquidación al titular.',
        left + 10, y + 42, { width: contentW - 20 }
    );

    doc.end();
    return await done;
}

module.exports = {
    generarPdfActaLiquidacionNodo
};
