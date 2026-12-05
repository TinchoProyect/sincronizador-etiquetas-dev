#!/usr/bin/env node
/**
 * Suite de verificación integral en Modo Laboratorio (`etiquetas_pruebas`):
 * - Regla N° 0 en `bunker_lista_articulos` (`lista_id <> 8`)
 * - Escenario 1: Réplica exacta `CB-0005` (> 14 días, 16d, ARCA Pto. 0032 con CAE) con BEGIN ... ROLLBACK
 * - Escenario 2: Cliente real `CB-0030` (11-14 días sin comodines 0/3, Interno Pto. 0090) con BEGIN ... ROLLBACK
 * - Escenario 3: Históricos existentes en etiquetas_pruebas (`#470` banco multi-factura y `#444` Sobre `#SOB-7613`)
 * - Escenario 4: PDF propio de la Factura (`generador.js`) para `#507` / `#470` (sin solapamientos ni palabras prohibidas)
 * - Escenario 5: Despacho simulado WhatsApp + Email con 2 PDFs adjuntos y actualización real de `es_enviado`
 * - Escenario 6: Auditoría geométrica PDFKit (1 página A4, 0 solapamientos) y lint terminológico estricto
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PDFDocumentRoot = require('pdfkit');
const PDFDocumentFacturacion = require(require.resolve('pdfkit', { paths: [path.join(__dirname, '..', 'src', 'facturacion', 'services')] }));
const PDF_CLASSES = Array.from(new Set([PDFDocumentRoot, PDFDocumentFacturacion]));

// Blindaje estricto: forzar Laboratorio ANTES de requerir pools/servicios
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

if (process.env.DB_NAME !== 'etiquetas_pruebas') {
    console.error('❌ ABORTADO: Este script solo puede ejecutarse contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/facturacion/config/database');
const trazService = require('../src/facturacion/services/trazabilidadFinanciacionPdfService');
const facturaService = require('../src/facturacion/services/facturaService');
const { generarPDF } = require('../src/facturacion/pdf/generador');
const facturasController = require('../src/facturacion/controllers/facturas');
const whatsappController = require('../src/facturacion/controllers/whatsappController');
const emailController = require('../src/facturacion/controllers/emailController');

const REGEX_PALABRAS_PROHIBIDAS = /inter[eé]s(?:es)?|punitori[oa]s?|\bmora\b|\bmoros[oa]s?/i;

function createMockRes() {
    const headers = {};
    let statusCode = 200;
    let body = null;
    const res = {
        status(code) { statusCode = code; return res; },
        setHeader(k, v) { headers[k.toLowerCase()] = v; },
        json(obj) { body = obj; return res; },
        send(buf) { body = buf; return res; },
        _getStatus: () => statusCode,
        _getHeaders: () => headers,
        _getBody: () => body
    };
    return res;
}

/**
 * Spy geométrico y de texto sobre PDFDocument para auditar páginas, cajas y terminología.
 */
async function capturarAuditoriaPdf(fnAsync) {
    const originals = PDF_CLASSES.map(Cls => ({
        Cls,
        origText: Cls.prototype.text,
        origAddPage: Cls.prototype.addPage
    }));
    const boxes = [];
    const allTexts = [];
    let currentPage = 0;

    for (const { Cls, origText, origAddPage } of originals) {
        Cls.prototype.addPage = function (...args) {
            currentPage += 1;
            return origAddPage.apply(this, args);
        };

        Cls.prototype.text = function (text, x, y, options) {
            const str = text === undefined || text === null ? '' : String(text);
            if (str.trim()) allTexts.push(str);

            if (typeof x === 'number' && typeof y === 'number' && str.trim()) {
                const opts = (options && typeof options === 'object') ? options : {};
                const availW = opts.width || (this.page.width - this.page.margins.right - x);
                let h = 10;
                try {
                    h = this.heightOfString(str, { ...opts, width: availW });
                } catch (_) {}
                boxes.push({
                    page: currentPage,
                    x: Math.round(x * 100) / 100,
                    y: Math.round(y * 100) / 100,
                    w: Math.round(availW * 100) / 100,
                    h: Math.round(h * 100) / 100,
                    str: str.slice(0, 80)
                });
            }
            return origText.apply(this, arguments);
        };
    }

    try {
        const result = await fnAsync();
        assert.ok(boxes.length >= 15, `Spy geométrico debe capturar cajas reales del PDF (capturó ${boxes.length})`);

        // Verificar solapamientos entre cajas explícitas en la misma página
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++) {
            const a = boxes[i];
            for (let j = i + 1; j < boxes.length; j++) {
                const b = boxes[j];
                if (a.page !== b.page) continue;
                const interX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const interY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                if (interX > 2 && interY > 2) {
                    overlaps.push({ a, b, interX, interY });
                }
            }
        }

        const outOfBounds = boxes.filter(b => (b.y + b.h) > 820);
        const combinedText = allTexts.join(' ');
        const forbiddenMatch = combinedText.match(REGEX_PALABRAS_PROHIBIDAS);

        return {
            result,
            pages: currentPage,
            boxCount: boxes.length,
            boxes,
            overlaps,
            outOfBounds,
            combinedText,
            forbiddenMatch
        };
    } finally {
        for (const { Cls, origText, origAddPage } of originals) {
            Cls.prototype.text = origText;
            Cls.prototype.addPage = origAddPage;
        }
    }
}

async function run() {
    await new Promise(r => setTimeout(r, 1500));
    const dbCheck = await pool.query('SELECT current_database() AS db');
    assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Debe correr exclusivamente en etiquetas_pruebas');
    console.log(`✅ Base confirmada: ${dbCheck.rows[0].db} (LAMDA_MODO_LABORATORIO=${process.env.LAMDA_MODO_LABORATORIO})`);

    // Pre-snapshot Regla N° 0
    const preSnapRes = await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos
         WHERE lista_id <> 8`
    );
    const preSnap = preSnapRes.rows[0];
    console.log(`🔒 Pre-snapshot Regla N° 0: COUNT=${preSnap.cnt}, SUM=${preSnap.sum_precio}`);

    // =========================================================================
    // ESCENARIO 1: Réplica exacta CB-0005 (> 14 días = 16d, ARCA Pto. 0032 CAE)
    // =========================================================================
    const client1 = await pool.connect();
    try {
        await client1.query('BEGIN');

        const cb5Res = await client1.query(
            `SELECT cc.id AS cc_id, bc.id AS bc_id, bc.lomas_soft_id
             FROM public.factura_cuentas_corrientes cc
             JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente
             WHERE cc.codigo_bunker_cliente = 'CB-0005' AND cc.nombre_cuenta = 'Cuenta Principal'
             LIMIT 1`
        );
        assert.strictEqual(cb5Res.rows.length, 1, 'Debe existir CC Principal de CB-0005');
        const { cc_id: cc5Id, lomas_soft_id: lomas5 } = cb5Res.rows[0];
        const cliente5Num = parseInt(String(lomas5 || '').replace(/\D/g, ''), 10) || 34;

        // Buscar débito real de factura 477 (0032-00000181) en CB-0005
        const deb477Res = await client1.query(
            `SELECT id, comprobante_id, descripcion, monto
             FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1 AND comprobante_id = 477 AND tipo_movimiento = 'DEBITO'
             LIMIT 1`,
            [cc5Id]
        );
        assert.strictEqual(deb477Res.rows.length, 1, 'Debe existir débito CC para factura 477 de CB-0005');
        const deb477 = deb477Res.rows[0];

        // Insertar factura SERV-FIN-LAMDA APROBADA con CAE simulado
        const fac1Res = await client1.query(
            `INSERT INTO public.factura_facturas (
                tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision, emitida_en,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id, moneda, mon_cotiz,
                imp_neto, imp_iva, imp_trib, imp_total, cae, cae_vto, estado,
                requiere_afip, stock_descontado
             ) VALUES (
                1, 32, 999181, 1, '2026-12-04', NOW(),
                $1, 80, '30715283118', 1, 'PES', 1,
                1788.33, 375.55, 0.00, 2163.88, '79999000000911', '2026-12-14', 'APROBADA',
                TRUE, TRUE
             ) RETURNING id`,
            [cliente5Num]
        );
        const fac1Id = fac1Res.rows[0].id;

        await client1.query(
            `INSERT INTO public.factura_factura_items (
                factura_id, articulo_id, descripcion, qty, p_unit, alic_iva_id, imp_neto, imp_iva, orden
             ) VALUES ($1, 'SERV-FIN-LAMDA', $2, 1, 1788.33, 1, 1788.33, 375.55, 1)`,
            [fac1Id, 'Servicio de Financiación LAMDA s/ capital cancelado ($ 111.770,85) de Factura A 0032-00000181 (16d al 3% mensual) — Transferencia Bancaria [Mov: 71700]']
        );

        const detalles1 = [{
            debito_mov_id: deb477.id,
            comprobante_id: '477',
            comprobante_descripcion: deb477.descripcion,
            dias_al_pago: 16,
            tasa_tem: 3,
            tasa_neta_pct: 1.6,
            con_financiacion: true,
            monto_total_aplicado: 113934.73,
            capital_cancelado: 111770.85,
            financiacion_neta_cancelada: 1788.33,
            financiacion_iva_cancelada: 375.55,
            financiacion_con_iva_cancelada: 2163.88,
            capital_remanente_comprobante: 2163.88
        }];

        const credCapRes = await client1.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante,
                descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', 111770.85, 0, 'COBRO_BANCARIO', $2, '2026-12-04T15:00:00Z', $3)
             RETURNING id`,
            [cc5Id, 'Cobro Bancario [Mov: 71700] — Cancelación Capital s/ Factura A 0032-00000181', JSON.stringify({
                tipo_pago: 'Transferencia Bancaria',
                movimiento_bancario_id: 71700,
                monto_total_sobre: 113934.73,
                capital_cancelado_sobre: 111770.85,
                financiacion_facturada_id: fac1Id,
                detalles_comprobantes: detalles1
            })]
        );
        const credFinRes = await client1.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante,
                descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', 2163.88, 0, 'COBRO_BANCARIO', $2, '2026-12-04T14:59:59Z', $3)
             RETURNING id`,
            [cc5Id, 'Cobro Bancario [Mov: 71700] — Cancelación Servicio de Financiación 16d', JSON.stringify({
                es_pago_financiacion: true,
                movimiento_bancario_id: 71700,
                monto_total_sobre: 113934.73,
                financiacion_facturada_id: fac1Id,
                detalles_comprobantes: detalles1
            })]
        );

        await client1.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, comprobante_id,
                descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'DEBITO', 2163.88, 0, 'FACTURA', $2, $3, '2026-12-04T14:59:58Z', $4)`,
            [cc5Id, fac1Id, `Factura A 0032-00999181 (CAE: 79999000000911) — Servicio Financiación (Transf. [Mov: 71700])`, JSON.stringify({
                es_cargo_financiacion: true,
                modo_facturacion: 'ARCA',
                movimiento_bancario_id: 71700,
                pago_origen_id: credCapRes.rows[0].id,
                pago_interes_mov_id: credFinRes.rows[0].id,
                monto_total_sobre: 113934.73,
                capital_cancelado: 111770.85,
                financiacion_neta: 1788.33,
                financiacion_iva: 375.55,
                financiacion_con_iva: 2163.88,
                detalles_comprobantes: detalles1
            })]
        );

        assert.strictEqual(await trazService.esFacturaServicioFinanciacion(fac1Id, client1), true);
        const audit1 = await capturarAuditoriaPdf(() => trazService.generarTrazabilidadFinanciacionPdfBuffer(fac1Id, client1));
        const d1 = audit1.result.datos;

        assert.strictEqual(d1.origenes.length, 1);
        assert.strictEqual(d1.origenes[0].dias_al_pago, 16);
        assert.ok(d1.origenes[0].punto_cero_evento.includes('Chofer'), `Punto Cero esperado Chofer, obtenido: ${d1.origenes[0].punto_cero_evento}`);
        assert.strictEqual(d1.diagnostico.tipo, 'SUPERA_TOPE_COMODIN');
        assert.strictEqual(d1.comodines.cupo_anual, 3);
        assert.strictEqual(d1.comodines.usados, 1);
        assert.strictEqual(d1.comodines.disponibles, 2);
        assert.strictEqual(d1.comodines.historial.length, 1);
        assert.ok(d1.comodines.historial[0].comprobante.includes('00000022'));
        assert.strictEqual(d1.comodines.fecha_renovacion, '01/01/2027');
        assert.strictEqual(d1.acompanamiento_historico.total_bonificado_con_iva, 27276.08);
        assert.strictEqual(d1.liquidacion.imp_total, 2163.88);
        assert.strictEqual(d1.liquidacion.capital_remanente_al_pago, 2163.88);

        assert.strictEqual(audit1.pages, 1, `Escenario 1 debe ocupar 1 página A4 (tuvo ${audit1.pages})`);
        assert.strictEqual(audit1.overlaps.length, 0, `Escenario 1 sin solapamientos: ${JSON.stringify(audit1.overlaps)}`);
        assert.strictEqual(audit1.outOfBounds.length, 0, `Escenario 1 fuera de A4: ${JSON.stringify(audit1.outOfBounds)}`);
        assert.strictEqual(audit1.forbiddenMatch, null, `Palabra prohibida en Escenario 1: ${audit1.forbiddenMatch}`);
        assert.ok(audit1.combinedText.includes('Servicio de Financiación'), 'Debe mencionar Servicio de Financiación');

        const msgDef1 = trazService.construirMensajeDefaultServicioFinanciacion({ id: fac1Id, pto_vta: 32, cbte_nro: 999181, tipo_cbte: 1, imp_total: 2163.88 }, d1);
        assert.strictEqual(REGEX_PALABRAS_PROHIBIDAS.test(msgDef1), false, `Mensaje default contiene palabra prohibida: ${msgDef1}`);
        assert.strictEqual(/[\p{Extended_Pictographic}\uFE0F]/u.test(msgDef1), false, `Mensaje default contiene emoji: ${msgDef1}`);
        assert.strictEqual(/https?:\/\//i.test(msgDef1), false, `Mensaje default contiene URL: ${msgDef1}`);

        console.log(`✅ Escenario 1 (CB-0005 >14d ARCA CAE) PASS — ${audit1.pages} pág, ${audit1.boxCount} cajas, 0 solapamientos, 0 palabras prohibidas`);
        await client1.query('ROLLBACK');
    } finally {
        client1.release();
    }

    // =========================================================================
    // ESCENARIO 2: Cliente real CB-0030 (11-14d sin comodines 0/3, Interno Pto. 0090)
    // =========================================================================
    const client2 = await pool.connect();
    try {
        await client2.query('BEGIN');

        const cb30Res = await client2.query(
            `SELECT cc.id AS cc_id, bc.lomas_soft_id
             FROM public.factura_cuentas_corrientes cc
             JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = cc.codigo_bunker_cliente
             WHERE cc.codigo_bunker_cliente = 'CB-0030' AND cc.nombre_cuenta = 'Cuenta Principal'
             LIMIT 1`
        );
        assert.strictEqual(cb30Res.rows.length, 1, 'Debe existir CC Principal de CB-0030');
        const { cc_id: cc30Id, lomas_soft_id: lomas30 } = cb30Res.rows[0];
        const cliente30Num = parseInt(String(lomas30 || '').replace(/\D/g, ''), 10) || 1;

        // Comprobante comercial origen interno cancelado al día 12 en Agosto 2026 (tras los 3 comodines de Julio 2026)
        const facOrig30 = await client2.query(
            `INSERT INTO public.factura_facturas (
                tipo_cbte, pto_vta, nro_interno, serie_interna, concepto, fecha_emision, emitida_en,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id, moneda, mon_cotiz,
                imp_neto, imp_iva, imp_trib, imp_total, estado, requiere_afip, stock_descontado
             ) VALUES (
                6, 90, 999029, 'X', 1, '2026-08-10', '2026-08-10T15:00:00Z',
                $1, 80, '20123456789', 1, 'PES', 1,
                41322.31, 8677.69, 0, 50000.00, 'APROBADA_LOCAL', FALSE, TRUE
             ) RETURNING id`,
            [cliente30Num]
        );
        const debOrig30 = await client2.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, comprobante_id,
                descripcion, fecha_movimiento
             ) VALUES ($1, 'DEBITO', 50000.00, 0, 'FACTURA', $2, 'Fac X0090-00999029', '2026-08-10T15:00:00Z')
             RETURNING id`,
            [cc30Id, facOrig30.rows[0].id]
        );

        const facFin30 = await client2.query(
            `INSERT INTO public.factura_facturas (
                tipo_cbte, pto_vta, nro_interno, serie_interna, concepto, fecha_emision, emitida_en,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id, moneda, mon_cotiz,
                imp_neto, imp_iva, imp_trib, imp_total, estado, requiere_afip, stock_descontado
             ) VALUES (
                6, 90, 999030, 'X', 1, '2026-08-22', NOW(),
                $1, 80, '20123456789', 1, 'PES', 1,
                591.27, 124.17, 0, 715.44, 'APROBADA_LOCAL', FALSE, TRUE
             ) RETURNING id`,
            [cliente30Num]
        );
        const facFin30Id = facFin30.rows[0].id;

        await client2.query(
            `INSERT INTO public.factura_factura_items (
                factura_id, articulo_id, descripcion, qty, p_unit, alic_iva_id, imp_neto, imp_iva, orden
             ) VALUES ($1, 'SERV-FIN-LAMDA', $2, 1, 591.27, 1, 591.27, 124.17, 1)`,
            [facFin30Id, 'Servicio de Financiación LAMDA s/ capital cancelado ($ 49.284,56) de Comprobante Interno 0090-00999029 (12d al 3% mensual)']
        );

        const det2 = [{
            debito_mov_id: debOrig30.rows[0].id,
            comprobante_id: String(facOrig30.rows[0].id),
            comprobante_descripcion: 'Fac X0090-00999029',
            dias_al_pago: 12,
            tasa_tem: 3,
            tasa_neta_pct: 1.2,
            con_financiacion: true,
            monto_total_aplicado: 50000.00,
            capital_cancelado: 49284.56,
            financiacion_neta_cancelada: 591.27,
            financiacion_iva_cancelada: 124.17,
            financiacion_con_iva_cancelada: 715.44,
            capital_remanente_comprobante: 715.44
        }];

        const credCap30 = await client2.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante,
                descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'CREDITO', 49284.56, 0, 'RECIBO_PAGO', 'Pago Efectivo — Cancelación Capital', '2026-08-22T16:00:00Z', $2)
             RETURNING id`,
            [cc30Id, JSON.stringify({ tipo_pago: 'Efectivo', monto_total_sobre: 50000.00, financiacion_facturada_id: facFin30Id, detalles_comprobantes: det2 })]
        );

        await client2.query(
            `INSERT INTO public.factura_cuenta_corriente_movimientos (
                cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante, tipo_comprobante, comprobante_id,
                descripcion, fecha_movimiento, metadatos
             ) VALUES ($1, 'DEBITO', 715.44, 0, 'FACTURA', $2, 'Fac X0090-00999030 — Servicio Financiación', '2026-08-22T15:59:58Z', $3)`,
            [cc30Id, facFin30Id, JSON.stringify({
                es_cargo_financiacion: true,
                modo_facturacion: 'INTERNA',
                pago_origen_id: credCap30.rows[0].id,
                monto_total_sobre: 50000.00,
                capital_cancelado: 49284.56,
                financiacion_neta: 591.27,
                financiacion_iva: 124.17,
                financiacion_con_iva: 715.44,
                detalles_comprobantes: det2
            })]
        );

        assert.strictEqual(await trazService.esFacturaServicioFinanciacion(facFin30Id, client2), true);
        const audit2 = await capturarAuditoriaPdf(() => trazService.generarTrazabilidadFinanciacionPdfBuffer(facFin30Id, client2));
        const d2 = audit2.result.datos;

        assert.strictEqual(d2.factura.es_interna, true);
        assert.strictEqual(d2.diagnostico.tipo, 'SIN_COMODINES_DISPONIBLES');
        assert.strictEqual(d2.comodines.usados, 3);
        assert.strictEqual(d2.comodines.disponibles, 0);
        assert.strictEqual(d2.comodines.fecha_renovacion, '01/01/2027');
        assert.strictEqual(d2.comodines.historial.length, 3);
        assert.ok(audit2.combinedText.includes('00000017'), 'Debe incluir factura de comodín #1');
        assert.ok(audit2.combinedText.includes('00000031'), 'Debe incluir factura de comodín #2');
        assert.ok(audit2.combinedText.includes('00000040'), 'Debe incluir factura de comodín #3');
        assert.ok(audit2.combinedText.includes('01/01/2027'), 'Debe incluir fecha de renovación 01/01/2027');

        assert.strictEqual(audit2.pages, 1, `Escenario 2 debe ocupar 1 página A4 (tuvo ${audit2.pages})`);
        assert.strictEqual(audit2.overlaps.length, 0, `Escenario 2 sin solapamientos: ${JSON.stringify(audit2.overlaps)}`);
        assert.strictEqual(audit2.forbiddenMatch, null, `Palabra prohibida en Escenario 2: ${audit2.forbiddenMatch}`);

        console.log(`✅ Escenario 2 (CB-0030 12d 0/3 comodines, Pto. 0090 Interno) PASS — ${audit2.pages} pág, 0 solapamientos, 3 comodines listados + renovación 01/01/2027`);
        await client2.query('ROLLBACK');
    } finally {
        client2.release();
    }

    // =========================================================================
    // ESCENARIO 3: Históricos existentes (#470 banco multi-factura y #444 Sobre)
    // =========================================================================
    const audit470 = await capturarAuditoriaPdf(() => trazService.generarTrazabilidadFinanciacionPdfBuffer(470, pool));
    assert.strictEqual(audit470.result.datos.origenes.length, 3, 'Factura 470 debe reconstruir sus 3 comprobantes origen');
    assert.strictEqual(audit470.pages, 1, `Factura 470 debe ocupar 1 página A4 (tuvo ${audit470.pages})`);
    assert.strictEqual(audit470.overlaps.length, 0, `Factura 470 sin solapamientos: ${JSON.stringify(audit470.overlaps)}`);
    assert.strictEqual(audit470.forbiddenMatch, null, `Palabra prohibida en Factura 470: ${audit470.forbiddenMatch}`);
    console.log(`✅ Escenario 3A (Histórica #470 banco multi-factura 3 orígenes) PASS — ${audit470.pages} pág, 0 solapamientos`);

    const audit444 = await capturarAuditoriaPdf(() => trazService.generarTrazabilidadFinanciacionPdfBuffer(444, pool));
    assert.strictEqual(audit444.result.datos.operacion_pago.codigo_sobre, 'SOB-7613');
    assert.strictEqual(audit444.pages, 1, `Factura 444 debe ocupar 1 página A4 (tuvo ${audit444.pages})`);
    assert.strictEqual(audit444.overlaps.length, 0, `Factura 444 sin solapamientos: ${JSON.stringify(audit444.overlaps)}`);
    assert.strictEqual(audit444.forbiddenMatch, null, `Palabra prohibida en Factura 444: ${audit444.forbiddenMatch}`);
    console.log(`✅ Escenario 3B (Histórica #444 Sobre #SOB-7613) PASS — ${audit444.pages} pág, 0 solapamientos`);

    // =========================================================================
    // ESCENARIO 4: PDF propio de la Factura (generador.js) en #507 y #470
    // =========================================================================
    const fac507 = await facturaService.obtenerPorId(507);
    assert.strictEqual(fac507.es_servicio_financiacion, true, 'obtenerPorId(507) debe marcar es_servicio_financiacion=true');
    const auditPdf507 = await capturarAuditoriaPdf(() => generarPDF(fac507, fac507.items));
    // Verificar específicamente que el bloque de descripción multi-línea de ítems no se solapa verticalmente con el bloque de totales
    const itemBoxes507 = auditPdf507.boxes.filter(b => b.y >= 198 && b.y <= 360 && b.x < 180);
    const nonHeaderAfterItems = auditPdf507.boxes.filter(b => b.y >= 200 && b.y <= 360 && b.x >= 180);
    const itemTotalOverlaps = [];
    for (const ib of itemBoxes507) {
        for (const ob of nonHeaderAfterItems) {
            if (ib.page !== ob.page) continue;
            const ix = Math.min(ib.x + ib.w, ob.x + ob.w) - Math.max(ib.x, ob.x);
            const iy = Math.min(ib.y + ib.h, ob.y + ob.h) - Math.max(ib.y, ob.y);
            if (ix > 2 && iy > 2) itemTotalOverlaps.push({ ib, ob, ix, iy });
        }
    }
    assert.strictEqual(itemBoxes507.length > 0 && itemBoxes507[0].h > 20, true, 'La descripción larga de #507 debe ocupar múltiples líneas medidas');
    assert.strictEqual(itemTotalOverlaps.length, 0, `PDF Factura #507 sin solapamiento entre ítems y columnas/totales: ${JSON.stringify(itemTotalOverlaps)}`);
    assert.strictEqual(auditPdf507.forbiddenMatch, null, `Palabra prohibida en PDF Factura #507: ${auditPdf507.forbiddenMatch}`);
    console.log(`✅ Escenario 4 (generador.js Factura #507 multi-línea, h=${itemBoxes507[0].h}pt) PASS — ${auditPdf507.pages} pág, 0 solapamientos de ítem, 0 palabras prohibidas`);

    // =========================================================================
    // ESCENARIO 5: Endpoints HTTP + Despacho WhatsApp & Email en Modo Lab
    // =========================================================================
    const resList = createMockRes();
    await facturasController.listarFacturas({ query: { limit: 100 } }, resList);
    const listBody = resList._getBody();
    assert.strictEqual(listBody.success, true);
    const fac507InList = listBody.data.find(f => String(f.id) === '507');
    assert.ok(fac507InList && fac507InList.es_servicio_financiacion === true, 'listarFacturas debe exponer es_servicio_financiacion=true en #507');

    const resTrazPdf = createMockRes();
    await facturasController.generarTrazabilidadFinanciacionPDF({ params: { id: '470' }, query: { inline: '1' } }, resTrazPdf);
    assert.strictEqual(resTrazPdf._getStatus(), 200);
    assert.strictEqual(resTrazPdf._getHeaders()['content-type'], 'application/pdf');
    assert.ok(Buffer.isBuffer(resTrazPdf._getBody()) && resTrazPdf._getBody().length > 1000);

    // Probar despacho WhatsApp + Email sobre #444 en modo simulado seguro y restaurar estado original en finally
    const prev444Res = await pool.query(`SELECT es_enviado, enviado_at, enviado_canal FROM public.factura_facturas WHERE id = 444`);
    const prev444 = prev444Res.rows[0];
    try {
        await pool.query(`UPDATE public.factura_facturas SET es_enviado = false, enviado_at = NULL, enviado_canal = NULL WHERE id = 444`);

        const resWp = createMockRes();
        await whatsappController.enviarFactura({
            params: { id: '444' },
            body: { destinatarios: ['5492215550101'], adjuntarTrazabilidadFinanciacion: true }
        }, resWp);
        const wpJson = resWp._getBody();
        assert.strictEqual(resWp._getStatus(), 200);
        assert.strictEqual(wpJson.success, true);
        assert.strictEqual(wpJson.simulated, true, 'WhatsApp DEBE estar simulado en Modo Laboratorio');
        assert.strictEqual(wpJson.data.es_servicio_financiacion, true);
        assert.strictEqual(wpJson.data.trazabilidad_consolidada, true, 'WhatsApp debe consolidar Factura + Trazabilidad en 1 único PDF multipágina');
        assert.ok(wpJson.data.paginas_total >= 2, `PDF consolidado WhatsApp debe tener >= 2 páginas (tuvo ${wpJson.data.paginas_total})`);
        assert.strictEqual(wpJson.data.adjuntos_extra.length, 0, 'WhatsApp no debe disparar globos extra separados');

        const resEm = createMockRes();
        await emailController.enviarFactura({
            params: { id: '444' },
            body: { destinatarios: ['test@example.com'], adjuntarTrazabilidadFinanciacion: true }
        }, resEm);
        const emJson = resEm._getBody();
        assert.strictEqual(resEm._getStatus(), 200);
        assert.strictEqual(emJson.success, true);
        assert.strictEqual(emJson.simulated, true, 'Email DEBE estar simulado en Modo Laboratorio');
        assert.strictEqual(emJson.data.trazabilidad_consolidada, true, 'Email debe consolidar Factura + Trazabilidad en 1 único PDF');
        assert.ok(emJson.data.paginas_total >= 2, `PDF consolidado Email debe tener >= 2 páginas (tuvo ${emJson.data.paginas_total})`);
        assert.strictEqual(emJson.data.attachmentsCount, 1, 'Email debe incluir 1 único PDF adjunto multipágina');
        assert.ok(emJson.data.attachmentFilenames.some(n => n.includes('Trazabilidad')));

        const post444 = (await pool.query(`SELECT es_enviado, enviado_canal FROM public.factura_facturas WHERE id = 444`)).rows[0];
        assert.strictEqual(post444.es_enviado, true, 'emailController + whatsappController deben persistir es_enviado=true');
        assert.ok(String(post444.enviado_canal).includes('WhatsApp') && String(post444.enviado_canal).includes('Email'));
    } finally {
        await pool.query(
            `UPDATE public.factura_facturas SET es_enviado = $1, enviado_at = $2, enviado_canal = $3 WHERE id = 444`,
            [prev444.es_enviado, prev444.enviado_at, prev444.enviado_canal]
        );
    }
    console.log('✅ Escenario 5 (Endpoints + Despacho Simulado WhatsApp & Email 1 único PDF multipágina + pool Email fix) PASS');

    // =========================================================================
    // ESCENARIO 6: Lint estático de UI (facturas.html, ver-factura.html)
    // =========================================================================
    const htmlFacturas = fs.readFileSync('src/facturacion/pages/facturas.html', 'utf8');
    const htmlVerFactura = fs.readFileSync('src/facturacion/pages/ver-factura.html', 'utf8');
    for (const [name, src] of [['facturas.html', htmlFacturas], ['ver-factura.html', htmlVerFactura]]) {
        assert.ok(src.includes('adjuntarTrazabilidadFinanciacion'), `${name} debe enviar adjuntarTrazabilidadFinanciacion`);
        assert.ok(src.includes('id="swal-adjuntar-trazabilidad-fin" checked') || src.includes('id="swal-lote-adjuntar-trazabilidad" checked'), `${name} debe tener checkbox tildado por defecto`);
        assert.ok(src.includes('👁️ Ver PDF'), `${name} debe incluir botón Ver PDF`);
        assert.strictEqual(/wa\.me|api\.whatsapp\.com|mailto:/i.test(src), false, `${name} NO puede contener wa.me ni mailto:`);
        assert.strictEqual(src.includes('-\\d${formattedNum'), false, `${name} no puede contener typo -\\d`);
    }
    console.log('✅ Escenario 6 (Lint estático UI facturas.html + ver-factura.html) PASS');

    // Post-snapshot Regla N° 0
    const postSnapRes = await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos
         WHERE lista_id <> 8`
    );
    const postSnap = postSnapRes.rows[0];
    assert.strictEqual(postSnap.cnt, preSnap.cnt, 'Regla N° 0: COUNT de bunker_lista_articulos debe ser idéntico');
    assert.strictEqual(postSnap.sum_precio, preSnap.sum_precio, 'Regla N° 0: SUM de bunker_lista_articulos debe ser idéntico');
    console.log(`🔒 Post-snapshot Regla N° 0: COUNT=${postSnap.cnt}, SUM=${postSnap.sum_precio} (Diferencia = 0)`);

    await pool.end();
    console.log('\n🎉 TODAS LAS VERIFICACIONES PASARON CON ÉXITO.');
}

run().catch(async (err) => {
    console.error('❌ FALLO EN VERIFICACIÓN:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
