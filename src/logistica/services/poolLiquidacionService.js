'use strict';

/**
 * Servicio de Liquidación Contable, Borrador de Factura ARCA (Servicios 21%)
 * y Resumen PDF descargable para el módulo Pool Mayorista B2B.
 *
 * Respeta 100% el blindaje de Laboratorio (`IS_MODO_LABORATORIO` / `AFIP_ENV = HOMO`)
 * desde `src/facturacion/config/afip.js` y utiliza `alic_iva_id = 1` (IVA 21% local).
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const { PTO_VTA, ENTORNO, IS_MODO_LABORATORIO, TIPOS_COMPROBANTE, CONDICIONES_IVA } = require('../../facturacion/config/afip');
const { validarCUIT } = require('../../facturacion/utils/validaciones');
const facturaService = require('../../facturacion/services/facturaService');
const PoolSvc = require('./poolMayoristaService');

const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

function fmtArs(n) {
    return Number(n || 0).toLocaleString('es-AR', {
        style: 'currency',
        currency: 'ARS',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function resolverCondicionIvaProductor(rawCondicion = '', razonSocial = '') {
    const txt = String(rawCondicion || '').trim();
    if (/monotrib/i.test(txt)) return { id: 6, label: CONDICIONES_IVA[6] || 'Responsable Monotributo' };
    if (/exent/i.test(txt)) return { id: 4, label: CONDICIONES_IVA[4] || 'Exento' };
    if (/consumidor/i.test(txt)) return { id: 5, label: CONDICIONES_IVA[5] || 'Consumidor Final' };
    if (/inscript/i.test(txt) || /\b(S\.?A\.?S\.?|S\.?R\.?L\.?|S\.?A\.?)\b/i.test(razonSocial)) {
        return { id: 1, label: CONDICIONES_IVA[1] || 'Responsable Inscripto' };
    }
    return { id: 1, label: CONDICIONES_IVA[1] || 'Responsable Inscripto' };
}

function formatearFechaYmd(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

/**
 * Genera (de forma idempotente) el borrador de Factura ARCA de Comisión LAMDA
 * hacia el Productor de la campaña (`concepto = 2` Servicios, IVA 21% `alic_iva_id = 1`).
 */
async function generarBorradorFacturaComision(db, campanaId, { incluirAjusteFlete = false } = {}, usuario = {}) {
    // 1. Recalcular y persistir liquidación actualizada con entregas y cuarentenas reales
    const liq = await PoolSvc.calcularYGuardarLiquidacion(db, campanaId, {}, usuario);

    const campRes = await db.query(
        `SELECT c.*,
                p.razon_social AS productor_razon_social,
                p.nombre_marca AS productor_marca,
                p.cuit AS productor_cuit,
                p.condicion_iva AS productor_condicion_iva,
                p.direccion_planta AS productor_direccion,
                p.localidad AS productor_localidad,
                p.provincia AS productor_provincia,
                p.email AS productor_email
         FROM public.pool_campanas c
         INNER JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1::bigint
         LIMIT 1`,
        [Number(campanaId)]
    );
    if (campRes.rowCount === 0) {
        const err = new Error('Campaña no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    const camp = campRes.rows[0];

    // 2. Idempotencia: si ya tiene borrador o factura vigente no anulada, devolverla sin duplicar
    if (liq.factura_lamda_id) {
        const fExist = await db.query(
            `SELECT * FROM public.factura_facturas WHERE id = $1::bigint LIMIT 1`,
            [Number(liq.factura_lamda_id)]
        );
        if (fExist.rowCount > 0 && !['ANULADA', 'RECHAZADA'].includes(String(fExist.rows[0].estado || '').toUpperCase())) {
            const itemsExist = await db.query(
                `SELECT * FROM public.factura_factura_items WHERE factura_id = $1::bigint ORDER BY orden ASC`,
                [Number(fExist.rows[0].id)]
            );
            return {
                idempotente: true,
                entorno_laboratorio: IS_MODO_LABORATORIO,
                entorno_afip: ENTORNO,
                liquidacion: liq,
                factura: {
                    ...fExist.rows[0],
                    items: itemsExist.rows
                }
            };
        }
    }

    // 3. Validar CUIT del Productor (mod-11 AFIP)
    const cuitClean = String(camp.productor_cuit || '').replace(/\D+/g, '');
    const valCuit = validarCUIT(cuitClean);
    if (!valCuit.valido) {
        const err = new Error(`El CUIT del productor (${camp.productor_cuit || 'vacío'}) no es válido para ARCA: ${valCuit.error}`);
        err.statusCode = 400;
        throw err;
    }

    const condIva = resolverCondicionIvaProductor(camp.productor_condicion_iva, camp.productor_razon_social);
    const tipoCbte = condIva.id === 1 ? 1 : 6; // 1 = Factura A (RI), 6 = Factura B (Mono/Exento/CF)

    const comisionNeta = round2(liq.comision_neta_lamda);
    if (comisionNeta <= 0) {
        const err = new Error('La comisión neta liquidada debe ser mayor a $0 para emitir borrador de factura.');
        err.statusCode = 400;
        throw err;
    }

    const kgLiquidados = round2(Number(liq.cajas_vendidas_liquidadas || 0) * Number(camp.peso_neto_caja_kg || 10));
    const items = [{
        descripcion: `Comisión comercial y operación logística Pool Mayorista [${camp.codigo}] — ${liq.cajas_vendidas_liquidadas} cajas (${kgLiquidados} kg)`,
        articulo_id: null,
        qty: 1,
        p_unit: comisionNeta,
        alic_iva_id: 1, // ID 1 en factura_iva_alicuotas = IVA 21% (codigo_afip 5)
        costo_unitario: 0.01
    }];

    const pagadorFlete = String(liq.pagador_flete || camp.pagador_flete || 'PRODUCTOR').toUpperCase();
    const montoRecupero = round2(liq.monto_recupero_flete);
    if (pagadorFlete === 'LAMDA_CON_RECUPERO' && montoRecupero > 0) {
        items.push({
            descripcion: `Recupero flete troncal interjurisdiccional Pool [${camp.codigo}] — Expreso según guía`,
            articulo_id: null,
            qty: 1,
            p_unit: montoRecupero,
            alic_iva_id: 1, // IVA 21%
            costo_unitario: 0.01
        });
    } else if (pagadorFlete === 'PRODUCTOR' && incluirAjusteFlete === true && Number(liq.ajuste_diferencia_flete_lamda || 0) > 0) {
        items.push({
            descripcion: `Ajuste diferencia flete conciliado Pool [${camp.codigo}]`,
            articulo_id: null,
            qty: 1,
            p_unit: round2(liq.ajuste_diferencia_flete_lamda),
            alic_iva_id: 1,
            costo_unitario: 0.01
        });
    }

    const domProductor = [camp.productor_direccion, camp.productor_localidad, camp.productor_provincia].filter(Boolean).join(', ');
    const receptorSnapshot = {
        origen: 'POOL_MAYORISTA_LIQUIDACION',
        campana_id: Number(camp.id),
        campana_codigo: camp.codigo,
        nombre: camp.productor_razon_social,
        razon_social: camp.productor_razon_social,
        nombre_fantasia: camp.productor_marca,
        doc_tipo: 80,
        doc_nro: cuitClean,
        cuit: cuitClean,
        condicion_iva_id: condIva.id,
        condicion_iva: condIva.label,
        domicilio: domProductor || null,
        email: camp.productor_email || null
    };

    const hoy = new Date();
    const fchDesde = camp.fecha_inicio_publicacion ? formatearFechaYmd(camp.fecha_inicio_publicacion) : formatearFechaYmd(hoy);
    const fchHasta = formatearFechaYmd(hoy);
    const vtoPagoDate = new Date(hoy.getTime() + 10 * 86400 * 1000);
    const fchVtoPago = formatearFechaYmd(vtoPagoDate);

    // 4. Crear borrador en factura_facturas mediante el servicio oficial de Facturación (:3004)
    const borrador = await facturaService.crearBorrador({
        tipo_cbte: tipoCbte,
        pto_vta: PTO_VTA,
        concepto: 2, // Servicios
        fecha_emision: formatearFechaYmd(hoy),
        fch_serv_desde: fchDesde,
        fch_serv_hasta: fchHasta,
        fch_vto_pago: fchVtoPago,
        precio_modo: 'NETO',
        requiere_afip: true,
        stock_descontado: true,
        mover_stock: false,
        moneda: 'PES',
        mon_cotiz: 1,
        cliente: {
            cliente_id: null,
            doc_tipo: 80,
            doc_nro: cuitClean,
            condicion_iva_id: condIva.id
        },
        receptor_snapshot_json: receptorSnapshot,
        items
    });

    // 5. Completar fechas de servicio obligatorias para Concepto 2 (Servicios) en ARCA
    await db.query(
        `UPDATE public.factura_facturas
         SET fch_serv_desde = $2::date,
             fch_serv_hasta = $3::date,
             fch_vto_pago = $4::date,
             updated_at = NOW()
         WHERE id = $1::bigint`,
        [Number(borrador.id), fchDesde, fchHasta, fchVtoPago]
    );

    const fUpdRes = await db.query(`SELECT * FROM public.factura_facturas WHERE id = $1::bigint LIMIT 1`, [Number(borrador.id)]);
    const itemsRes = await db.query(`SELECT * FROM public.factura_factura_items WHERE factura_id = $1::bigint ORDER BY orden ASC`, [Number(borrador.id)]);

    // 6. Vincular en pool_liquidaciones
    const liqUpd = await db.query(
        `UPDATE public.pool_liquidaciones
         SET factura_lamda_id = $2::bigint,
             estado = 'FACTURA_BORRADOR_GENERADA',
             updated_at = NOW()
         WHERE campana_id = $1::bigint
         RETURNING *`,
        [Number(camp.id), Number(borrador.id)]
    );

    await PoolSvc.registrarEventoAuditoria(db, {
        campanaId: camp.id,
        actorTipo: 'LAMDA_ADMIN',
        actorId: usuario?.id || 1,
        actorNombre: usuario?.usuario || 'Operador LAMDA',
        tipoEvento: 'FACTURA_COMISION_BORRADOR_GENERADA',
        entidadAfectada: 'LIQUIDACION',
        estadoAnterior: liq.estado,
        estadoNuevo: 'FACTURA_BORRADOR_GENERADA',
        payload: {
            factura_id: Number(borrador.id),
            tipo_cbte: tipoCbte,
            tipo_cbte_nombre: TIPOS_COMPROBANTE[tipoCbte] || 'Factura',
            pto_vta: PTO_VTA,
            cbte_nro: borrador.cbte_nro,
            imp_neto: Number(borrador.imp_neto),
            imp_iva: Number(borrador.imp_iva),
            imp_total: Number(borrador.imp_total),
            pagador_flete: pagadorFlete,
            entorno_afip: ENTORNO,
            modo_laboratorio: IS_MODO_LABORATORIO
        }
    });

    return {
        idempotente: false,
        entorno_laboratorio: IS_MODO_LABORATORIO,
        entorno_afip: ENTORNO,
        liquidacion: liqUpd.rows[0],
        factura: {
            ...(fUpdRes.rows[0] || borrador),
            tipo_cbte_nombre: TIPOS_COMPROBANTE[tipoCbte] || 'Factura',
            items: itemsRes.rows
        }
    };
}

/**
 * Genera el resumen PDF descargable de liquidación (cajas entregadas, cuarentena,
 * conciliación de flete real vs prorrateado y comisión LAMDA).
 */
async function generarPdfResumenLiquidacion(db, campanaId) {
    const detalle = await PoolSvc.obtenerCampanaDetalle360(db, campanaId);
    const camp = detalle.campana;
    const liq = detalle.liquidacion || await PoolSvc.calcularYGuardarLiquidacion(db, campanaId, {}, { usuario: 'PDF Liquidación' });
    const ordenesActivas = (detalle.ordenes || []).filter(o =>
        !['CANCELADA_POR_CLIENTE', 'CANCELADA_POOL_NO_COMPLETADO', 'CANCELADA_FALTA_DE_PAGO'].includes(o.estado)
    );

    let facturaInfo = null;
    if (liq.factura_lamda_id) {
        const fRes = await db.query(`SELECT id, tipo_cbte, pto_vta, cbte_nro, estado, imp_neto, imp_iva, imp_total FROM public.factura_facturas WHERE id = $1::bigint LIMIT 1`, [Number(liq.factura_lamda_id)]);
        if (fRes.rowCount > 0) facturaInfo = fRes.rows[0];
    }

    const doc = new PDFDocument({ size: 'A4', margin: 38 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));

    const logoPath = path.resolve(__dirname, '../../app-etiquetas/img/logo_LAMDA.png');
    const topY = 36;
    if (fs.existsSync(logoPath)) {
        try { doc.image(logoPath, 38, topY, { width: 92 }); } catch (_) {}
    }

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#0f172a')
        .text('Liquidación Pool Mayorista B2B', 142, topY + 2);
    doc.font('Helvetica').fontSize(9.5).fillColor('#475569')
        .text(`Campaña: ${camp.codigo} · ${camp.titulo_comercial}`, 142, topY + 22)
        .text(`Emitido: ${new Date().toLocaleString('es-AR')}${IS_MODO_LABORATORIO ? ' · MODO LABORATORIO (HOMO)' : ''}`, 142, topY + 35);

    doc.moveTo(38, 92).lineTo(557, 92).strokeColor('#cbd5e1').lineWidth(1).stroke();

    // Bloque Productor & Operación
    let y = 104;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1e1b4b').text('1. Datos del Productor y Modalidad de Flete', 38, y);
    y += 16;
    doc.font('Helvetica').fontSize(9).fillColor('#1e293b')
        .text(`Razón Social / Marca: ${camp.productor_razon_social} (${camp.productor_marca})`, 38, y)
        .text(`CUIT: ${camp.productor_cuit} · Condición IVA: ${camp.productor_condicion_iva || 'Responsable Inscripto'}`, 38, y + 13)
        .text(`Producto: ${camp.producto_nombre} (${camp.peso_neto_caja_kg} kg/caja) · Pagador Flete: ${liq.pagador_flete}`, 38, y + 26);

    y += 50;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1e1b4b').text('2. Detalle por Orden de Compra (Cajas, QC y Entregas)', 38, y);
    y += 16;

    // Cabecera tabla
    const cols = { cod: 38, cli: 112, res: 270, apr: 312, cuar: 356, ent: 400, est: 444, tot: 505 };
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#475569');
    doc.text('Orden', cols.cod, y);
    doc.text('Comercio', cols.cli, y);
    doc.text('Res.', cols.res, y);
    doc.text('QC OK', cols.apr, y);
    doc.text('Cuar.', cols.cuar, y);
    doc.text('Entr.', cols.ent, y);
    doc.text('Estado', cols.est, y);
    doc.text('Total c/IVA', cols.tot, y);
    y += 12;
    doc.moveTo(38, y).lineTo(557, y).strokeColor('#e2e8f0').stroke();
    y += 5;

    doc.font('Helvetica').fontSize(8).fillColor('#0f172a');
    for (const o of ordenesActivas) {
        if (y > 720) {
            doc.addPage();
            y = 40;
        }
        doc.text(String(o.codigo_orden || `PM-${o.id}`).slice(0, 14), cols.cod, y);
        doc.text(String(o.comprador_nombre_fantasia || o.comprador_razon_social || '').slice(0, 28), cols.cli, y);
        doc.text(String(o.cantidad_cajas || 0), cols.res, y);
        doc.text(String(o.cajas_aprobadas_qc || 0), cols.apr, y);
        doc.text(String(o.cajas_cuarentena_qc || 0), cols.cuar, y);
        doc.text(String(o.cajas_entregadas || 0), cols.ent, y);
        doc.text(String(o.estado || '').slice(0, 13), cols.est, y);
        doc.text(fmtArs(o.total_final), cols.tot, y);
        y += 14;
    }

    if (y > 650) {
        doc.addPage();
        y = 40;
    }
    y += 10;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1e1b4b').text('3. Conciliación de Flete Troncal', 38, y);
    y += 16;
    doc.font('Helvetica').fontSize(9).fillColor('#1e293b')
        .text(`Flete cotizado aprobado (neto): ${fmtArs(liq.monto_flete_cotizado_aprobado)}`, 38, y)
        .text(`Flete prorrateado recaudado (${liq.cajas_vendidas_liquidadas} cajas liquidadas): ${fmtArs(liq.flete_prorrateado_recaudado)}`, 38, y + 13)
        .text(`Flete real final guía expreso (neto): ${fmtArs(liq.monto_flete_real_final ?? liq.monto_flete_cotizado_aprobado)}`, 38, y + 26)
        .text(`Diferencia (Recaudado - Real): ${fmtArs(liq.diferencia_flete)} · Destino diferencia: ${liq.destino_diferencia_flete}`, 38, y + 39);

    y += 62;
    doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#1e1b4b').text('4. Liquidación de Comisión LAMDA', 38, y);
    y += 16;
    doc.font('Helvetica').fontSize(9.5).fillColor('#0f172a')
        .text(`Cajas vendidas liquidadas (excluidas ${liq.cajas_cuarentena_excluidas} en cuarentena): ${liq.cajas_vendidas_liquidadas}`, 38, y)
        .text(`Comisión Neta LAMDA: ${fmtArs(liq.comision_neta_lamda)}`, 38, y + 14)
        .text(`IVA Comisión (${Number(liq.alicuota_iva_comision || 21)}%): ${fmtArs(liq.iva_comision_lamda)}`, 38, y + 28)
        .text(`Recupero Flete (${liq.pagador_flete}): ${fmtArs(liq.monto_recupero_flete)}`, 38, y + 42);

    doc.font('Helvetica-Bold').fontSize(11).fillColor('#4f46e5')
        .text(`TOTAL A FACTURAR AL PRODUCTOR: ${fmtArs(liq.total_a_facturar_productor)}`, 38, y + 58);

    y += 82;
    if (facturaInfo) {
        const tipoNom = TIPOS_COMPROBANTE[facturaInfo.tipo_cbte] || `Cbte ${facturaInfo.tipo_cbte}`;
        const ptoStr = String(facturaInfo.pto_vta).padStart(5, '0');
        const nroStr = String(facturaInfo.cbte_nro || 0).padStart(8, '0');
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#065f46')
            .text(`Borrador ARCA vinculado: ${tipoNom} ${ptoStr}-${nroStr} (ID #${facturaInfo.id} · Estado: ${facturaInfo.estado} · Total: ${fmtArs(facturaInfo.imp_total)})`, 38, y);
    } else {
        doc.font('Helvetica').fontSize(9).fillColor('#64748b')
            .text('Estado de facturación: Sin borrador ARCA generado aún.', 38, y);
    }

    if (liq.observaciones) {
        y += 18;
        doc.font('Helvetica').fontSize(8.5).fillColor('#475569').text(`Observaciones: ${liq.observaciones}`, 38, y);
    }

    doc.end();

    const buffer = await new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    return {
        buffer,
        filename: `Liquidacion_${camp.codigo}.pdf`
    };
}

module.exports = {
    generarBorradorFacturaComision,
    generarPdfResumenLiquidacion
};
