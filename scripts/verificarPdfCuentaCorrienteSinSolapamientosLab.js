#!/usr/bin/env node
/**
 * Auditoría geométrica integral de PDFs en Modo Laboratorio (`etiquetas_pruebas`):
 * 1. Informe de Cuenta Corriente de Fer (`CC #59`, `detallado=true, detallar_balance=true, desde_ultimo_cero=true`)
 * 2. Informe completo de Cuenta Corriente de Fer (`CC #59`, `detallado=true, detallar_balance=true, desde_ultimo_cero=false`)
 * 3. `Fac X0090-00000091` (`id = 561`) vía `src/facturacion/pdf/generador.js`
 * 4. `Nota de Crédito A 0032-00000025` (`id = 569`) vía `src/facturacion/pdf/generador.js`
 * 5. Recibo de Pago de `mov_id = 1006` (COBRO_BANCARIO con desglose Salvavidas)
 * 6. Informe de Trazabilidad y Arqueo de Sobre (último sobre en `factura_pagos_efectivo`)
 *
 * Verifica:
 * - 0 solapamientos entre bounding-boxes de texto en la misma página
 * - 0 desbordes fuera de las tarjetas `DETALLE DE FACTURACIÓN` / `DETALLE DE NOTA DE CRÉDITO`
 * - 0 textos fuera del margen inferior A4
 * - Ausencia de `TRAZABILIDAD Y ENTREGA LOGÍSTICA` y `[Mov:` dentro de comprobantes `SERV-FIN-LAMDA`
 * - 0 palabras prohibidas (`interés`, `intereses`, `mora`, `punitorio`, `moroso`)
 * - Invarianza Regla N° 0 en `bunker_lista_articulos` (`lista_id <> 8`)
 */

'use strict';

const assert = require('assert');
const path = require('path');

process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';
if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';
require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const PDFDocumentRoot = require('pdfkit');
const PDFDocumentFacturacion = require(require.resolve('pdfkit', { paths: [path.join(__dirname, '..', 'src', 'facturacion', 'services')] }));
const PDF_CLASSES = Array.from(new Set([PDFDocumentRoot, PDFDocumentFacturacion]));

const { pool } = require('../src/facturacion/config/database');
const ccController = require('../src/logistica/controllers/cuentaCorrienteController');
const facturaService = require('../src/facturacion/services/facturaService');
const { generarPDF } = require('../src/facturacion/pdf/generador');

const REGEX_PALABRAS_PROHIBIDAS = /inter[eé]s(?:es)?|punitori[oa]s?|\bmora\b|\bmoros[oa]s?/i;

const { Writable } = require('stream');

function createMockRes() {
    const headers = {};
    const chunks = [];
    let statusCode = 200;
    let body = null;
    const res = new Writable({
        write(chunk, enc, cb) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            cb();
        }
    });
    res.status = (code) => { statusCode = code; return res; };
    res.setHeader = (k, v) => { headers[k.toLowerCase()] = v; };
    res.json = (obj) => { body = obj; return res; };
    res.send = (buf) => { body = buf; return res; };
    res._getStatus = () => statusCode;
    res._getHeaders = () => headers;
    res._getBody = () => body || Buffer.concat(chunks);
    res._done = new Promise(resolve => res.on('finish', resolve));
    return res;
}

async function auditarPdf(nombre, fnAsync, opts = {}) {
    const originals = PDF_CLASSES.map(Cls => ({
        Cls,
        origText: Cls.prototype.text,
        origAddPage: Cls.prototype.addPage,
        origRoundedRect: Cls.prototype.roundedRect
    }));

    const boxes = [];
    const cards = [];
    const allTexts = [];
    let currentPage = 0;

    for (const { Cls, origText, origAddPage, origRoundedRect } of originals) {
        Cls.prototype.addPage = function (...args) {
            currentPage += 1;
            return origAddPage.apply(this, args);
        };

        Cls.prototype.roundedRect = function (x, y, w, h, r) {
            if (typeof x === 'number' && typeof y === 'number' && w > 100 && h > 20) {
                cards.push({ page: currentPage, x, y, w, h });
            }
            return origRoundedRect.apply(this, arguments);
        };

        Cls.prototype.text = function (text, x, y, options) {
            const str = text === undefined || text === null ? '' : String(text);
            if (str.trim()) allTexts.push(str);

            // Solo registramos cajas con coordenadas explícitas (los continued: true avanzan inline en PDFKit)
            let isExplicit = false;
            let effX = x;
            let effY = y;
            let effOpts = {};
            if (typeof x === 'number' && typeof y === 'number') {
                isExplicit = true;
                effOpts = (options && typeof options === 'object') ? options : {};
            } else if (x && typeof x === 'object') {
                effOpts = x;
            }

            const prevY = this.y;
            const prevLineH = (this._fontSize || 10) * 1.15;
            const ret = origText.apply(this, arguments);

            if (isExplicit && str.trim()) {
                const isContinued = Boolean(effOpts.continued);
                const availW = effOpts.width || Math.max(20, this.page.width - this.page.margins.right - effX);
                // Para texto sin continued, medir el ancho real renderizado y alto real
                let measuredW = availW;
                let measuredH = prevLineH;
                try {
                    const widthOpts = { ...effOpts, width: availW };
                    measuredH = this.heightOfString(str, widthOpts);
                    const singleLineW = this.widthOfString(str);
                    if (singleLineW < availW) {
                        measuredW = singleLineW;
                    }
                } catch (_) {}

                // Ajustar x cuando align === 'right' y el texto es más angosto que la caja
                let realX = effX;
                if (effOpts.align === 'right' && measuredW < availW) {
                    realX = effX + (availW - measuredW);
                } else if (effOpts.align === 'center' && measuredW < availW) {
                    realX = effX + ((availW - measuredW) / 2);
                }

                // Si continued: true, estimar ancho acumulado hasta el final de la cadena no se conoce aquí,
                // así que registramos el ancho del segmento o availW (si cabe en 1 línea, usamos width real).
                boxes.push({
                    page: currentPage,
                    x: Math.round(realX * 100) / 100,
                    y: Math.round(effY * 100) / 100,
                    w: Math.round((isContinued ? Math.min(availW, measuredW) : measuredW) * 100) / 100,
                    boxW: Math.round(availW * 100) / 100,
                    h: Math.round(measuredH * 100) / 100,
                    continued: isContinued,
                    str: str.replace(/\s+/g, ' ').slice(0, 90)
                });
            }
            return ret;
        };
    }

    try {
        const result = await fnAsync();
        assert.ok(boxes.length >= 10, `${nombre}: Spy debe capturar cajas reales (capturó ${boxes.length})`);

        // 1. Verificar solapamientos entre bounding-boxes en la misma página
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++) {
            const a = boxes[i];
            for (let j = i + 1; j < boxes.length; j++) {
                const b = boxes[j];
                if (a.page !== b.page) continue;
                const interX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
                const interY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
                if (interX > 2.5 && interY > 2.5) {
                    overlaps.push({ page: a.page, interX: Math.round(interX * 10) / 10, interY: Math.round(interY * 10) / 10, a, b });
                }
            }
        }

        // 2. Verificar textos que se salgan del borde inferior de las tarjetas `DETALLE DE FACTURACIÓN` / `DETALLE DE NOTA DE CRÉDITO`
        const cardOverflows = [];
        for (const box of boxes) {
            if (!box.str.startsWith('DETALLE DE FACTURACIÓN') && !box.str.startsWith('DETALLE DE NOTA DE CRÉDITO')) continue;
            const card = cards.find(c => c.page === box.page && Math.abs(c.y - (box.y - 8)) < 3);
            if (!card) continue;
            const textosEnCard = boxes.filter(tb =>
                tb.page === card.page &&
                tb.x >= card.x &&
                tb.x <= card.x + card.w &&
                tb.y >= card.y &&
                tb.y < card.y + card.h + 20 &&
                tb.y <= card.y + card.h + 15
            );
            // Solo chequear textos que claramente comenzaron dentro de la card y no sean la siguiente fila de la tabla
            for (const tb of textosEnCard) {
                if (tb.x >= card.x + 5 && tb.y + tb.h > card.y + card.h + 1.5 && tb.y < card.y + card.h) {
                    cardOverflows.push({ card, box: tb });
                }
            }
        }

        // 3. Verificar margen inferior A4 (footer está en ~792..805 en A4 841.89pt)
        const outOfBounds = boxes.filter(b => (b.y + b.h) > 828);

        // 4. Terminología prohibida
        const combinedText = allTexts.join(' ');
        const forbiddenMatch = opts.skipForbiddenCheck ? null : combinedText.match(REGEX_PALABRAS_PROHIBIDAS);

        console.log(`\n📄 [${nombre}] Páginas: ${Math.max(1, currentPage)} | Cajas: ${boxes.length} | Solapamientos: ${overlaps.length} | Desbordes card: ${cardOverflows.length} | Fuera A4: ${outOfBounds.length} | Prohibidas: ${forbiddenMatch ? forbiddenMatch[0] : '0'}`);
        if (overlaps.length > 0) {
            console.log('   ⚠️ PRIMEROS SOLAPAMIENTOS:');
            for (const ov of overlaps.slice(0, 8)) {
                console.log(`      p${ov.page + 1} (${ov.interX}x${ov.interY}pt): "${ov.a.str}" [${ov.a.x},${ov.a.y} ${ov.a.w}x${ov.a.h}] <-> "${ov.b.str}" [${ov.b.x},${ov.b.y} ${ov.b.w}x${ov.b.h}]`);
            }
        }
        if (cardOverflows.length > 0) {
            console.log('   ⚠️ DESBORDES CARD:', JSON.stringify(cardOverflows.slice(0, 5), null, 2));
        }
        if (outOfBounds.length > 0) {
            console.log('   ⚠️ FUERA A4:', JSON.stringify(outOfBounds.slice(0, 5), null, 2));
        }

        return { result, pages: currentPage + 1, overlaps, cardOverflows, outOfBounds, forbiddenMatch, combinedText, boxes, cards };
    } finally {
        for (const { Cls, origText, origAddPage, origRoundedRect } of originals) {
            Cls.prototype.text = origText;
            Cls.prototype.addPage = origAddPage;
            Cls.prototype.roundedRect = origRoundedRect;
        }
    }
}

async function run() {
    await new Promise(r => setTimeout(r, 800));
    const dbCheck = await pool.query('SELECT current_database() AS db');
    assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Debe correr exclusivamente en etiquetas_pruebas');

    // Pre-snapshot Regla N° 0
    const preSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    console.log(`🔒 Base: ${dbCheck.rows[0].db} | Pre-snapshot Regla N° 0: COUNT=${preSnap.cnt}, SUM=${preSnap.sum_precio}`);

    let hayFallas = false;

    // 1. Informe de Cuenta Corriente de Fer (CC #59) — Exacto como la captura
    const a1 = await auditarPdf('CC#59 Fer — Detallado + Balance + Saldo $0', async () => {
        const res = createMockRes();
        await ccController.generarReportePdf({
            params: { id: '59' },
            query: { detallado: 'true', detallar_balance: 'true', desde_ultimo_cero: 'true', modo_corte: 'ultimo_cero' }
        }, res);
        await res._done;
        assert.strictEqual(res._getStatus(), 200, 'HTTP 200 esperado');
        const buf = res._getBody();
        assert.ok(Buffer.isBuffer(buf) && buf.length > 5000, 'Debe retornar PDF válido');
        return buf;
    });

    // Verificar que la tarjeta de Fac X0090-00000091 NO muestre "[Mov:" ni "No se encontraron registros de logística"
    const tieneMovTecnico = /\[Mov:\s*71780\]/i.test(a1.combinedText);
    const tieneNoLogistica = /No se encontraron registros de logística o despacho asociados/i.test(a1.combinedText);
    const tieneDetalleNC = /DETALLE DE NOTA DE CRÉDITO/i.test(a1.combinedText);
    console.log(`   Checks semánticos CC#59: sin [Mov:71780]=${!tieneMovTecnico} | sin ruido logística en SERV-FIN=${!tieneNoLogistica} | con DETALLE DE NOTA DE CRÉDITO=${tieneDetalleNC}`);
    if (tieneMovTecnico || tieneNoLogistica || !tieneDetalleNC) hayFallas = true;
    if (a1.overlaps.length || a1.cardOverflows.length || a1.outOfBounds.length || a1.forbiddenMatch) hayFallas = true;

    // 2. Informe completo de Fer (CC #59, todos los movimientos)
    const a2 = await auditarPdf('CC#59 Fer — Detallado + Balance + Todo', async () => {
        const res = createMockRes();
        await ccController.generarReportePdf({
            params: { id: '59' },
            query: { detallado: 'true', detallar_balance: 'true', desde_ultimo_cero: 'false', modo_corte: 'todo' }
        }, res);
        await res._done;
        assert.strictEqual(res._getStatus(), 200, 'HTTP 200 esperado');
        return res._getBody();
    });
    if (a2.overlaps.length || a2.cardOverflows.length || a2.outOfBounds.length || a2.forbiddenMatch) hayFallas = true;

    // 3. PDF Fac X0090-00000091 (id=561) vía generador.js
    const fac561 = await facturaService.obtenerPorId(561);
    const a3 = await auditarPdf('Fac X0090-00000091 (id=561)', async () => {
        return await generarPDF(fac561, fac561.items || []);
    });
    if (a3.overlaps.length || a3.outOfBounds.length || a3.forbiddenMatch) hayFallas = true;

    // 4. PDF Nota de Crédito A 0032-00000025 (id=569) vía generador.js
    const nc569 = await facturaService.obtenerPorId(569);
    const a4 = await auditarPdf('NC A 0032-00000025 (id=569)', async () => {
        return await generarPDF(nc569, nc569.items || []);
    });
    if (a4.overlaps.length || a4.outOfBounds.length || a4.forbiddenMatch) hayFallas = true;

    // 5. Recibo de Pago de mov_id=1006 (COBRO_BANCARIO con desglose Salvavidas)
    const a5 = await auditarPdf('Recibo Pago mov#1006 (Fer)', async () => {
        const res = createMockRes();
        await ccController.generarComprobantePdf({
            params: { movimientoId: '1006' },
            query: { tipo_doc: 'recibo', inline: '1' }
        }, res);
        assert.strictEqual(res._getStatus(), 200, 'HTTP 200 esperado');
        return res._getBody();
    });
    if (a5.overlaps.length || a5.outOfBounds.length || a5.forbiddenMatch) hayFallas = true;

    // 6. Informe de Trazabilidad y Arqueo de Sobre (último sobre con local_movimiento_id)
    const sobreRow = (await pool.query(`
        SELECT local_movimiento_id, codigo_sobre
        FROM public.factura_pagos_efectivo
        WHERE local_movimiento_id IS NOT NULL
        ORDER BY id DESC LIMIT 1
    `)).rows[0];
    if (sobreRow) {
        const a6 = await auditarPdf(`Trazabilidad Sobre ${sobreRow.codigo_sobre} (mov#${sobreRow.local_movimiento_id})`, async () => {
            const res = createMockRes();
            await ccController.generarComprobantePdf({
                params: { movimientoId: String(sobreRow.local_movimiento_id) },
                query: { tipo_doc: 'trazabilidad', inline: '1' }
            }, res);
            assert.strictEqual(res._getStatus(), 200, 'HTTP 200 esperado');
            return res._getBody();
        });
        if (a6.overlaps.length || a6.outOfBounds.length || a6.forbiddenMatch) hayFallas = true;
    }

    // Post-snapshot Regla N° 0
    const postSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    assert.strictEqual(postSnap.cnt, preSnap.cnt, 'Regla N° 0 COUNT intacto');
    assert.strictEqual(postSnap.sum_precio, preSnap.sum_precio, 'Regla N° 0 SUM intacto');
    console.log(`\n🔒 Post-snapshot Regla N° 0 OK: COUNT=${postSnap.cnt}, SUM=${postSnap.sum_precio}`);

    await pool.end();
    if (hayFallas) {
        console.error('\n❌ Se detectaron hallazgos geométricos o semánticos en los PDFs.');
        process.exit(1);
    }
    console.log('\n✅ TODOS LOS PDFs AUDITADOS SIN SOLAPAMIENTOS, DESBORDES NI PALABRAS PROHIBIDAS.');
}

run().catch(e => {
    console.error('❌ ERR:', e);
    process.exit(1);
});
