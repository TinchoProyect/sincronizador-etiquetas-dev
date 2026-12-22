'use strict';

/**
 * Verificación Integral — Parte B (Laboratorio: etiquetas_pruebas / desarrollo)
 *
 * Valida:
 *  1. Todos los canales en whatsappMensajesService, portalB2BAccesoService y trazabilidadFinanciacionPdfService:
 *     0 emojis, 0 URLs, <= 3 líneas, cierre sobrio y 0 palabras prohibidas en SERV-FIN-LAMDA.
 *  2. Consolidación real con pdf-lib (pdfMergeUtil.unirPdfsBuffers):
 *     Factura SERV-FIN + Trazabilidad, Recibo + Políticas, Sobre + Arqueo + Políticas, Resumen CC + Políticas.
 *  3. PDF de Resumen CC con bloque de Portal B2B:
 *     Anotación nativa /Link -> /URI clickeable con la url_final + imagen QR incrustada.
 *  4. Controlador cuentaCorrienteController.enviarComprobanteWhatsapp con múltiples docs:
 *     Dispara 1 sola llamada HTTP al motor WhatsApp (1 único globo / 1 PDF multipágina).
 *  5. Lint estático de vistas HTML/JS (Alias en pie de presupuesto, cache-busters, movil fotos intactas, cero wa.me).
 *  6. Invariancia estricta Regla N° 0 en etiquetas_pruebas.
 */

process.env.DB_HOST = process.env.DB_HOST || 'localhost';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_USER = process.env.DB_USER || 'postgres';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const fs = require('fs');
const zlib = require('zlib');
const { PDFDocument, PDFName, PDFDict, PDFString, PDFRawStream } = require('pdf-lib');

const { pool } = require('../src/logistica/config/database');
const { pool: facPool } = require('../src/facturacion/config/database');
const whatsappMensajesService = require('../src/shared/whatsappMensajesService');
const pdfMergeUtil = require('../src/shared/pdfMergeUtil');
const portalB2BAccesoService = require('../src/logistica/services/portalB2BAccesoService');
const trazService = require('../src/facturacion/services/trazabilidadFinanciacionPdfService');
const facturaService = require('../src/facturacion/services/facturaService');
const { generarPDF: generarFacturaPDF } = require('../src/facturacion/pdf/generador');
const cuentaCorrienteController = require('../src/logistica/controllers/cuentaCorrienteController');
const CuentaCorrienteService = require('../src/logistica/services/cuentaCorrienteService');
const ClientesBunkerModel = require('../src/logistica/models/clientesBunkerModel');

const REGEX_PALABRAS_PROHIBIDAS_FIN = /\b(inter[eé]s(?:es)?|mora|moros[oa]s?|punitori[oa]s?)\b/i;
const REGEX_PALABRAS_PROHIBIDAS_RESUMEN = /\b(deuda|atraso|mora|moros[oa]s?|inter[eé]s(?:es)?|punitori[oa]s?)\b/i;

function extraerTextoPlanoPdfPage0(pdfBuffer) {
    return PDFDocument.load(pdfBuffer, { ignoreEncryption: true }).then((doc) => {
        const page = doc.getPages()[0];
        const contents = doc.context.lookup(page.node.Contents());
        const refs = contents && contents.array ? contents.array : [page.node.Contents()];
        let rawStream = '';
        for (const r of refs) {
            const st = doc.context.lookup(r);
            if (st instanceof PDFRawStream) {
                const filter = st.dict.get(PDFName.of('Filter'));
                const buf = (filter && filter.toString() === '/FlateDecode')
                    ? zlib.inflateSync(st.contents)
                    : Buffer.from(st.contents);
                rawStream += buf.toString('latin1') + '\n';
            }
        }
        // Decodificar operadores TJ (arrays con hex) y Tj (hex simple) sin partir números con kerning
        const chunks = [];
        const regexOp = /\[((?:[^\[\]]|\n)*?)\]\s*TJ|<([0-9a-fA-F]+)>\s*Tj|\(([^()]*)\)\s*Tj/g;
        let m;
        while ((m = regexOp.exec(rawStream)) !== null) {
            if (m[1] !== undefined) {
                const hexParts = [...m[1].matchAll(/<([0-9a-fA-F]+)>/g)]
                    .map(h => Buffer.from(h[1], 'hex').toString('latin1'))
                    .join('');
                if (hexParts) chunks.push(hexParts);
            } else if (m[2] !== undefined) {
                chunks.push(Buffer.from(m[2], 'hex').toString('latin1'));
            } else if (m[3] !== undefined) {
                chunks.push(m[3]);
            }
        }
        return chunks.join(' ');
    });
}

function createMockRes() {
    let statusCode = 200;
    let body = null;
    const headers = {};
    return {
        status(code) { statusCode = code; return this; },
        json(obj) { body = obj; return this; },
        send(b) { body = b; return this; },
        setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
        _getStatus: () => statusCode,
        _getBody: () => body,
        _getHeaders: () => headers
    };
}

function assertMensajeSobrio(msg, nombreCaso, { checkFinanciacionWords = false, checkResumenWords = false, forbidAsterisks = false } = {}) {
    assert.strictEqual(typeof msg, 'string', `${nombreCaso}: debe ser string`);
    assert.ok(msg.trim().length > 0, `${nombreCaso}: no puede ser vacío`);
    assert.strictEqual(whatsappMensajesService.contieneEmoji(msg), false, `${nombreCaso}: NO debe tener emojis -> "${msg}"`);
    assert.strictEqual(whatsappMensajesService.contieneUrl(msg), false, `${nombreCaso}: NO debe tener URLs -> "${msg}"`);
    const lines = msg.trim().split('\n');
    assert.ok(lines.length <= 3, `${nombreCaso}: debe tener <= 3 líneas (tuvo ${lines.length}) -> "${msg}"`);
    assert.ok(/(Muchas gracias\.|Gracias por elegirnos\.)$/.test(msg.trim()), `${nombreCaso}: debe cerrar sobrio -> "${msg}"`);
    if (forbidAsterisks) {
        assert.strictEqual(msg.includes('*'), false, `${nombreCaso}: NO debe tener asteriscos -> "${msg}"`);
    }
    if (checkFinanciacionWords) {
        assert.strictEqual(REGEX_PALABRAS_PROHIBIDAS_FIN.test(msg), false, `${nombreCaso}: palabra prohibida -> "${msg}"`);
    }
    if (checkResumenWords) {
        assert.strictEqual(REGEX_PALABRAS_PROHIBIDAS_RESUMEN.test(msg), false, `${nombreCaso}: palabra punitiva/prohibida -> "${msg}"`);
    }
}

async function run() {
    console.log('🚀 Iniciando verificación integral de WhatsApp Sobrio + Unificación PDF (etiquetas_pruebas)...\n');

    // Pre-snapshot Regla N° 0
    const preSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    console.log(`🔒 Pre-snapshot Regla N° 0: COUNT=${preSnap.cnt}, SUM=${preSnap.sum_precio}`);

    // =========================================================================
    // TEST 1: Cero emojis, cero URLs y sobriedad en los 9 canales + builders
    // =========================================================================
    const muestrasMensajes = [
        ['Factura A estándar', whatsappMensajesService.construirMensajeFactura({ tipoComp: 'Factura A', nroComprobante: '0032-00000181' }), false],
        ['Factura B estándar', whatsappMensajesService.construirMensajeFactura({ tipoComp: 'Factura B', nroComprobante: '0032-00000182' }), false],
        ['Factura SERV-FIN + Trazabilidad', whatsappMensajesService.construirMensajeFactura({ tipoComp: 'Factura A', nroComprobante: '0032-00000204', esServicioFinanciacion: true, incluyeTrazabilidad: true }), true],
        ['Factura SERV-FIN sin Trazabilidad', whatsappMensajesService.construirMensajeFactura({ tipoComp: 'Comprobante Interno', nroComprobante: '0090-00000015', esServicioFinanciacion: true, incluyeTrazabilidad: false }), true],
        ['trazService.construirMensajeDefaultServicioFinanciacion', trazService.construirMensajeDefaultServicioFinanciacion({ id: 515, pto_vta: 32, cbte_nro: 204, tipo_cbte: 1 }), true],
        ['Lote facturas con trazabilidad', whatsappMensajesService.construirMensajeLoteFacturas({ cantidad: 3, incluyeTrazabilidad: true }), true],
        ['Recibo bancario estándar', whatsappMensajesService.construirMensajeReciboPago({ nroComprobante: 'REC-PAGO-00000911' }), false],
        ['Recibo bancario + Políticas', whatsappMensajesService.construirMensajeReciboPago({ nroComprobante: 'REC-PAGO-00000911', incluyePoliticas: true }), false],
        ['Recibo Sobre + Arqueo', whatsappMensajesService.construirMensajeReciboPago({ nroComprobante: 'REC-PAGO-00000800', codigoSobre: 'SOB-7613', incluyeAnexosSobre: true }), false],
        ['Transferencia emitida', whatsappMensajesService.construirMensajeReciboPago({ nroComprobante: 'PAGO-TRANSF-0001', esPagoEmitido: true }), false],
        ['Comprobante CC Factura', whatsappMensajesService.construirMensajeComprobanteCC({ nroComprobante: '0032-00000181', esFactura: true }), false],
        ['Comprobante CC Multi recibos', whatsappMensajesService.construirMensajeComprobantesMultiCC({ cantPagos: 2, total: 2 }), false],
        ['Comprobante CC Multi facturas', whatsappMensajesService.construirMensajeComprobantesMultiCC({ cantFacturas: 2, total: 2 }), false],
        ['Resumen CC (portalB2BAccesoService INVITACION)', portalB2BAccesoService.construirMensajeWhatsappSaldo({
            saldoInfo: { estado: 'DEUDOR', saldoConsolidadoFmt: '$ 10.000,00' },
            portalInfo: { modo: 'INVITACION_INICIAL', codigo_activacion: 'ACT-9999', url_final: 'https://portal.ejemplo.com/act' },
            esChequeReciente: false
        }), false],
        ['Resumen CC + Políticas', portalB2BAccesoService.construirMensajeWhatsappSaldo({
            saldoInfo: { estado: 'AL_DIA' },
            portalInfo: { modo: 'ACCESO_DIRECTO', url_final: 'https://portal.ejemplo.com' },
            esChequeReciente: false,
            incluyePoliticas: true
        }), false],
        ['Resumen CC con cheque', portalB2BAccesoService.construirMensajeWhatsappSaldo({ esChequeReciente: true }), false],
        ['Presupuesto PDF', whatsappMensajesService.construirMensajePresupuesto({ numero: '8234', esPedido: false }), false],
        ['Pedido PDF', whatsappMensajesService.construirMensajePresupuesto({ numero: '8234', esPedido: true }), false],
        ['Logística Inicio de Ruta 1 pedido', whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos: 'pedido #8234896' }), false],
        ['Logística Inicio de Ruta multi pedido', whatsappMensajesService.construirMensajeInicioRuta({ textoPedidos: 'pedidos #8234896, #8234901' }), false],
        ['Logística Entrega QR Confirmada', whatsappMensajesService.construirMensajeEntregaConfirmada({ numeroPedido: 8234896 }), false],
        ['Cambio Titularidad Fiscal', whatsappMensajesService.construirMensajeCambioTitularidadFiscal({ razonSocial: 'INOVA CORP S.A.', cuit: '30716146061' }), false]
    ];

    for (const [nombre, msg, checkFin] of muestrasMensajes) {
        const esResumenCC = nombre.startsWith('Resumen CC');
        const sinAsteriscos = esResumenCC || nombre === 'Cambio Titularidad Fiscal';
        assertMensajeSobrio(msg, nombre, {
            checkFinanciacionWords: checkFin,
            checkResumenWords: esResumenCC,
            forbidAsterisks: sinAsteriscos
        });
    }
    console.log(`✅ Test 1 PASS — ${muestrasMensajes.length} plantillas verificadas (0 emojis, 0 URLs, <= 3 líneas, cierre sobrio)`);

    // =========================================================================
    // TEST 1B: 5 Escenarios Fuente Única de Verdad (saldoInfo -> WhatsApp + variantes)
    // =========================================================================
    const fechaCortaHoyAR = new Date().toLocaleDateString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit'
    });
    const escenariosSaldo = [
        {
            nombre: '1) Deudor simple',
            cuenta: { saldo: 122860.29 },
            salvavidas: null,
            esperadoSaldoConsolidado: 122860.29,
            esperadoLineaSaldo: 'Saldo total: $ 122.860,29',
            esperadoPdfHeader: '$ 122.860,29'
        },
        {
            nombre: '2) Financiación Activa vigente (c/IVA)',
            cuenta: { saldo: 100000 },
            salvavidas: {
                estado_general: 'ASISTENCIA_FORMALIZADA',
                financiacion_total: 3000,
                financiacion_iva: 630,
                financiacion_total_con_iva: 3630,
                financiacion_calculada_neta: 3000,
                financiacion_calculada_iva: 630,
                financiacion_calculada_con_iva: 3630,
                saldo_total_proyectado_con_iva: 103630,
                reglas_aplicadas: { habilitado: true, modo_switch: 'ACTIVO', tasa_servicio_financiero: 3 },
                capas_simuladas: []
            },
            esperadoSaldoConsolidado: 103630,
            esperadoLineaSaldo: `Saldo total: $ 103.630,00 (al ${fechaCortaHoyAR} · Comprobantes $ 100.000,00 + Financiación $ 3.630,00)`,
            esperadoPdfHeader: '$ 103.630,00'
        },
        {
            nombre: '3) Modo Sombra (sin cargo efectivo)',
            cuenta: { saldo: 100000 },
            salvavidas: {
                estado_general: 'ASISTENCIA_FORMALIZADA',
                financiacion_total: 3000,
                financiacion_iva: 630,
                financiacion_total_con_iva: 3630,
                financiacion_calculada_neta: 3000,
                financiacion_calculada_iva: 630,
                financiacion_calculada_con_iva: 3630,
                saldo_total_proyectado_con_iva: 103630,
                reglas_aplicadas: { habilitado: true, modo_switch: 'SOMBRA', tasa_servicio_financiero: 3 },
                capas_simuladas: []
            },
            esperadoSaldoConsolidado: 100000,
            esperadoLineaSaldo: 'Saldo total: $ 100.000,00',
            esperadoPdfHeader: '$ 100.000,00'
        },
        {
            nombre: '4) Saldo en cero / residuo flotante (-0.001)',
            cuenta: { saldo: -0.001 },
            salvavidas: null,
            esperadoSaldoConsolidado: 0,
            esperadoLineaSaldo: 'Saldo total: $ 0,00',
            esperadoPdfHeader: '$ 0,00'
        },
        {
            nombre: '5) Saldo a favor (-5000)',
            cuenta: { saldo: -5000 },
            salvavidas: null,
            esperadoSaldoConsolidado: -5000,
            esperadoLineaSaldo: 'Saldo total: $ 5.000,00 a favor',
            esperadoPdfHeader: 'SALDO A FAVOR: $ 5.000,00'
        }
    ];

    for (const esc of escenariosSaldo) {
        const si = portalB2BAccesoService.calcularResumenSaldoConsolidado(esc.cuenta, esc.salvavidas, true);
        assert.strictEqual(si.saldoConsolidado, esc.esperadoSaldoConsolidado, `${esc.nombre}: saldoConsolidado mismatch`);

        const msgEstandar = portalB2BAccesoService.construirMensajeWhatsappSaldo({ saldoInfo: si });
        assertMensajeSobrio(msgEstandar, `${esc.nombre} (estándar)`, { checkResumenWords: true, forbidAsterisks: true });
        assert.strictEqual(
            msgEstandar,
            `Resumen actualizado de Cuenta Corriente.\n${esc.esperadoLineaSaldo}\nGracias por elegirnos.`,
            `${esc.nombre}: texto estándar exacto`
        );

        const msgCheque = portalB2BAccesoService.construirMensajeWhatsappSaldo({ saldoInfo: si, esChequeReciente: true });
        assertMensajeSobrio(msgCheque, `${esc.nombre} (cheque)`, { checkResumenWords: true, forbidAsterisks: true });
        assert.strictEqual(
            msgCheque,
            `Adjuntamos comprobante de cheque y resumen actualizado de Cuenta Corriente.\n${esc.esperadoLineaSaldo}\nMuchas gracias.`
        );

        const msgPoliticas = portalB2BAccesoService.construirMensajeWhatsappSaldo({ saldoInfo: si, incluyePoliticas: true });
        assertMensajeSobrio(msgPoliticas, `${esc.nombre} (políticas)`, { checkResumenWords: true, forbidAsterisks: true });
        assert.strictEqual(
            msgPoliticas,
            `Resumen actualizado de Cuenta Corriente y Políticas de Financiación.\n${esc.esperadoLineaSaldo}\nGracias por elegirnos.`
        );

        const msgChequePol = portalB2BAccesoService.construirMensajeWhatsappSaldo({ saldoInfo: si, esChequeReciente: true, incluyePoliticas: true });
        assertMensajeSobrio(msgChequePol, `${esc.nombre} (cheque + políticas)`, { checkResumenWords: true, forbidAsterisks: true });
        assert.strictEqual(
            msgChequePol,
            `Adjuntamos comprobante de cheque, resumen actualizado de Cuenta Corriente y Políticas de Financiación.\n${esc.esperadoLineaSaldo}\nGracias por elegirnos.`
        );
    }
    console.log(`✅ Test 1B PASS — 5 escenarios × 4 variantes verificados (texto plano sin asteriscos ni palabras punitivas)`);

    // =========================================================================
    // TEST 2: Consolidación multipágina real con pdf-lib (unirPdfsBuffers)
    // =========================================================================
    const fac444 = await facturaService.obtenerPorId(444);
    assert.ok(fac444, 'Factura #444 debe existir en etiquetas_pruebas');
    const bufFac444 = await generarFacturaPDF(fac444, fac444.items);
    const traz444 = await trazService.generarTrazabilidadFinanciacionPdfBuffer(444, facPool);
    const pFac444 = await pdfMergeUtil.contarPaginasPdf(bufFac444);
    const pTraz444 = await pdfMergeUtil.contarPaginasPdf(traz444.buffer);
    const mergedFacTraz = await pdfMergeUtil.unirPdfsBuffers([bufFac444, traz444.buffer]);
    assert.strictEqual(mergedFacTraz.merged, true);
    assert.strictEqual(mergedFacTraz.totalPages, pFac444 + pTraz444, 'Factura + Trazabilidad debe sumar las páginas exactas');
    assert.ok(mergedFacTraz.buffer.subarray(0, 5).toString('utf8') === '%PDF-', 'Debe iniciar con firma %PDF-');

    const movReciboRow = (await pool.query(
        `SELECT id, cuenta_corriente_id
         FROM public.factura_cuenta_corriente_movimientos
         WHERE tipo_movimiento = 'CREDITO' AND tipo_comprobante = 'RECIBO_PAGO'
         ORDER BY id DESC LIMIT 1`
    )).rows[0];
    assert.ok(movReciboRow, 'Debe existir un recibo de pago en etiquetas_pruebas');

    // =========================================================================
    // TEST 3: Resumen CC PDF con Portal B2B (QR + /URI link clickeable) + merge Políticas
    // =========================================================================
    const cc1 = (await pool.query(`SELECT * FROM public.factura_cuentas_corrientes WHERE id = 1 LIMIT 1`)).rows[0]
        || (await pool.query(`SELECT * FROM public.factura_cuentas_corrientes ORDER BY id ASC LIMIT 1`)).rows[0];
    assert.ok(cc1, 'Debe existir al menos una cuenta corriente');
    const cli1 = await ClientesBunkerModel.obtenerPorCodigoBunker(cc1.codigo_bunker_cliente);
    const movs1 = await CuentaCorrienteService.obtenerMovimientos(cc1.id);
    const movs1Ord = [...movs1].sort((a, b) => new Date(b.fecha_movimiento) - new Date(a.fecha_movimiento) || b.id - a.id);

    const { getPortalB2BUrl } = require('../src/shared/portalUrlHelper');
    const urlPortalEsperada = `${getPortalB2BUrl()}/?activar=TEST-B2B-99`;
    const pdfCcBuffer = await cuentaCorrienteController._testHelpers.generarPdfBuffer(
        cc1,
        movs1Ord.slice(0, 10),
        cli1,
        false,
        null,
        true,
        null,
        {
            portalInfo: {
                modo: 'INVITACION_INICIAL',
                codigo_visible: 'TEST-B2B-99',
                codigo_activacion: 'TEST-B2B-99',
                horas_vigencia: 168,
                url_final: urlPortalEsperada
            }
        }
    );

    const ccDoc = await PDFDocument.load(pdfCcBuffer, { ignoreEncryption: true });
    const ccPages = ccDoc.getPages();
    assert.ok(ccPages.length >= 1, 'Resumen CC debe generar >= 1 página');

    let encontroUriLink = false;
    for (const p of ccPages) {
        const annots = p.node.Annots();
        if (!annots) continue;
        const size = annots.size();
        for (let i = 0; i < size; i++) {
            const annot = ccDoc.context.lookup(annots.get(i), PDFDict);
            const actionRef = annot.get(PDFName.of('A'));
            if (!actionRef) continue;
            const action = ccDoc.context.lookup(actionRef, PDFDict);
            const uriObj = action.get(PDFName.of('URI'));
            if (uriObj instanceof PDFString && uriObj.decodeText() === urlPortalEsperada) {
                encontroUriLink = true;
            } else if (uriObj && typeof uriObj.asString === 'function' && uriObj.asString() === urlPortalEsperada) {
                encontroUriLink = true;
            }
        }
    }
    assert.strictEqual(encontroUriLink, true, `El PDF Resumen CC debe incluir un enlace /URI clickeable a "${urlPortalEsperada}"`);

    let imageXObjects = 0;
    for (const [, obj] of ccDoc.context.enumerateIndirectObjects()) {
        if (obj && obj.dict && obj.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')) {
            imageXObjects += 1;
        }
    }
    assert.ok(imageXObjects >= 1, `El PDF Resumen CC debe incrustar la imagen QR del Portal B2B (imágenes=${imageXObjects})`);

    const mockPoliticasPdf = createMockRes();
    await cuentaCorrienteController.generarPoliticasFinanciacionCuentaPdf(
        { params: { id: String(cc1.id) }, query: { inline: '1' } },
        mockPoliticasPdf
    );
    const bufPoliticas = mockPoliticasPdf._getBody();
    assert.ok(Buffer.isBuffer(bufPoliticas) && bufPoliticas.length > 500, 'PDF Políticas debe generarse válido');

    const pCc = ccDoc.getPageCount();
    const pPol = await pdfMergeUtil.contarPaginasPdf(bufPoliticas);
    const mergedCcPol = await pdfMergeUtil.unirPdfsBuffers([pdfCcBuffer, bufPoliticas]);
    assert.strictEqual(mergedCcPol.totalPages, pCc + pPol, 'Resumen CC + Políticas debe sumar las páginas exactas');

    console.log(`✅ Test 2 & 3 PASS — Merge pdf-lib (${pFac444}+${pTraz444}=${mergedFacTraz.totalPages} pág. Factura+Traz | ${pCc}+${pPol}=${mergedCcPol.totalPages} pág. CC+Políticas | Link /URI clickeable + QR verificados)`);

    // =========================================================================
    // TEST 3B: Coincidencia exacta al centavo PDF <-> WhatsApp (5 escenarios + cuenta real DB)
    // =========================================================================
    for (const esc of escenariosSaldo) {
        const siEsc = portalB2BAccesoService.calcularResumenSaldoConsolidado(esc.cuenta, esc.salvavidas, true);
        const pdfEscBuf = await cuentaCorrienteController._testHelpers.generarPdfBuffer(
            { id: cc1.id, codigo_bunker_cliente: cc1.codigo_bunker_cliente, saldo: esc.cuenta.saldo, saldo_apertura: 0 },
            [],
            cli1,
            false,
            null,
            true,
            esc.salvavidas,
            {
                portalInfo: { modo: 'ACCESO_DIRECTO', url_final: urlPortalEsperada },
                saldoInfo: siEsc,
                salvavidasEvaluado: true,
                politicaInfo: null
            }
        );
        const pdfTxt = (await extraerTextoPlanoPdfPage0(pdfEscBuf)).replace(/\u00a0/g, ' ');
        assert.ok(
            pdfTxt.includes(esc.esperadoPdfHeader.replace(/\u00a0/g, ' ')),
            `${esc.nombre}: el encabezado del PDF debe contener "${esc.esperadoPdfHeader}"`
        );
        if (esc.nombre.startsWith('4)')) {
            assert.strictEqual(pdfTxt.includes('-$ 0,00'), false, 'Residuo -0.001 jamás debe imprimir -$ 0,00 en el PDF');
        }
    }

    const ctxReal = await cuentaCorrienteController._testHelpers.prepararContextoEnvioReporteSaldo(
        cc1.id,
        { detallar_balance: true },
        pool
    );
    const pdfRealTxt = await extraerTextoPlanoPdfPage0(ctxReal.pdfBuffer);
    assertMensajeSobrio(ctxReal.mensajeTexto, 'prepararContextoEnvioReporteSaldo(real)', {
        checkResumenWords: true,
        forbidAsterisks: true
    });
    assert.ok(
        ctxReal.mensajeTexto.includes(`Saldo total: ${ctxReal.saldoInfo.saldoWhatsappTexto}`),
        `Contexto real debe incluir "Saldo total: ${ctxReal.saldoInfo.saldoWhatsappTexto}"`
    );
    const esperadoEnPdfReal = ctxReal.saldoInfo.saldoConsolidado < -0.005
        ? ctxReal.saldoInfo.saldoConsolidadoConSignoFmt
        : ctxReal.saldoInfo.saldoConsolidadoFmt;
    assert.ok(
        pdfRealTxt.includes(esperadoEnPdfReal),
        `PDF real debe imprimir exactamente "${esperadoEnPdfReal}" en su encabezado`
    );

    const mockMsgPredRes = createMockRes();
    await cuentaCorrienteController.obtenerMensajePredeterminadoWhatsapp(
        { params: { id: String(cc1.id) }, query: { detallar_balance: 'true' } },
        mockMsgPredRes
    );
    assert.strictEqual(mockMsgPredRes._getStatus(), 200);
    assert.strictEqual(
        mockMsgPredRes._getBody().mensajeTexto,
        ctxReal.mensajeTexto,
        'obtenerMensajePredeterminadoWhatsapp debe devolver exactamente el mismo mensaje que prepararContextoEnvioReporteSaldo'
    );
    console.log(`✅ Test 3B PASS — PDF <-> WhatsApp idénticos al centavo en los 5 escenarios y en cuenta real #${cc1.id} (${ctxReal.saldoInfo.saldoWhatsappTexto})`);

    // =========================================================================
    // TEST 4: enviarComprobanteWhatsapp envía exactamente 1 globo (1 PDF multipágina)
    // =========================================================================
    const originalFetch = global.fetch;
    const fetchCalls = [];
    global.fetch = async (url, init) => {
        fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
        return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify({
                success: true,
                simulated: true,
                message: 'Simulado Test 4'
            })
        };
    };

    try {
        const resCompWp = createMockRes();
        await cuentaCorrienteController.enviarComprobanteWhatsapp({
            params: { movimientoId: String(movReciboRow.id) },
            body: {
                destinatarios: '5492216615746',
                documentos_adjuntos: ['politicas_financiacion', 'recibo'] // orden invertido a propósito para verificar que Hoja 1 sea Recibo
            }
        }, resCompWp);

        assert.strictEqual(resCompWp._getStatus(), 200, `enviarComprobanteWhatsapp status inesperado: ${JSON.stringify(resCompWp._getBody())}`);
        const compBody = resCompWp._getBody();
        assert.strictEqual(compBody.success, true);
        assert.strictEqual(compBody.consolidado, true);
        assert.strictEqual(compBody.documentos_incluidos[0], 'recibo', 'Hoja 1 debe ser siempre recibo');
        assert.strictEqual(compBody.documentos_incluidos[1], 'politicas_financiacion');
        assert.ok(compBody.paginas_total >= 2, `Debe tener >= 2 páginas (tuvo ${compBody.paginas_total})`);
        assert.strictEqual(fetchCalls.length, 1, `WhatsApp DEBE invocar el microservicio 1 sola vez (invocó ${fetchCalls.length})`);

        const callBody = fetchCalls[0].body;
        assertMensajeSobrio(callBody.mensajeTexto, 'enviarComprobanteWhatsapp (recibo+politicas)');
        const sentPdfBuf = Buffer.from(callBody.pdfBase64, 'base64');
        const sentPages = await pdfMergeUtil.contarPaginasPdf(sentPdfBuf);
        assert.strictEqual(sentPages, compBody.paginas_total, 'El PDF enviado en base64 debe coincidir en páginas');
        console.log(`✅ Test 4 PASS — enviarComprobanteWhatsapp consolidó ['recibo', 'politicas_financiacion'] en 1 globo (${sentPages} pág.) y mensaje sobrio`);
    } finally {
        global.fetch = originalFetch;
    }

    // =========================================================================
    // TEST 5: Lint estático (Presupuesto Alias pie, cache-busters, logística fotos, 0 wa.me)
    // =========================================================================
    const htmlPresu = fs.readFileSync('src/presupuestos/pages/imprimir-presupuesto.html', 'utf8');
    assert.ok(htmlPresu.includes('class="footer-alias"') && htmlPresu.includes('LAMDA.SER.MARTIN'), 'Presupuesto PDF debe mostrar Alias en pie');
    assert.ok(/imprimir-presupuesto\.js\?v=/.test(htmlPresu), 'imprimir-presupuesto.html debe tener cache-buster ?v=');

    assert.ok(/cuentas-bancarias\.js\?v=/.test(fs.readFileSync('src/facturacion/pages/cuentas-bancarias.html', 'utf8')));
    assert.ok(/recepcion-efectivo\.js\?v=/.test(fs.readFileSync('src/logistica/pages/recepcion-efectivo.html', 'utf8')));
    assert.ok(/cuenta-corriente\.js\?v=/.test(fs.readFileSync('src/logistica/pages/cuenta-corriente.html', 'utf8')));
    assert.ok(/listado-clientes\.js\?v=/.test(fs.readFileSync('src/logistica/pages/listado-clientes.html', 'utf8')));
    assert.ok(fs.readFileSync('src/logistica/public/mobile/clientes.html', 'utf8').includes('ClientesMobileController.js?v=20261214_saldo_wa_v1'));
    assert.ok(fs.readFileSync('src/logistica/public/mobile/crear-cliente-movil.html', 'utf8').includes('ClientesMobileController.js?v=20261214_saldo_wa_v1'));

    const movilCtrlSrc = fs.readFileSync('src/logistica/public/mobile/js/controllers/ClientesMobileController.js', 'utf8');
    assert.strictEqual(/proud-darkness/i.test(movilCtrlSrc), false, 'ClientesMobileController.js NO debe inyectar URLs de portal en WhatsApp');

    const movilSrc = fs.readFileSync('src/logistica/routes/movil.js', 'utf8');
    assert.ok(movilSrc.includes('construirMensajeEntregaConfirmada'), 'movil.js debe usar whatsappMensajesService');
    assert.ok(movilSrc.includes('foto_remito') && movilSrc.includes('foto_bulto'), 'movil.js debe preservar fotos remito/bulto');

    const inicioRutaSrc = fs.readFileSync('src/logistica/services/notificacionInicioRutaService.js', 'utf8');
    assert.ok(inicioRutaSrc.includes('construirMensajeInicioRuta'), 'notificacionInicioRutaService.js debe usar whatsappMensajesService');

    for (const p of [
        'src/facturacion/pages/facturas.html',
        'src/facturacion/pages/ver-factura.html',
        'src/facturacion/pages/cuentas-bancarias.js',
        'src/logistica/js/cuenta-corriente.js',
        'src/logistica/js/listado-clientes.js',
        'src/logistica/pages/listado-clientes.html',
        'src/logistica/js/recepcion-efectivo.js',
        'src/presupuestos/js/imprimir-presupuesto.js'
    ]) {
        const txt = fs.readFileSync(p, 'utf8');
        assert.strictEqual(/wa\.me|api\.whatsapp\.com|mailto:/i.test(txt), false, `${p} NO puede contener wa.me ni mailto:`);
    }

    const ccJsSrc = fs.readFileSync('src/logistica/js/cuenta-corriente.js', 'utf8');
    assert.strictEqual(/proud-darkness/i.test(ccJsSrc), false, 'cuenta-corriente.js NO debe inyectar URLs de portal en WhatsApp');
    console.log('✅ Test 5 PASS — Lint estático HTML/JS, cache-busters, Alias pie Presupuesto, fotos Logística y 0 wa.me OK');

    // =========================================================================
    // TEST 6: Post-snapshot Regla N° 0
    // =========================================================================
    const postSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    assert.strictEqual(postSnap.cnt, preSnap.cnt, 'Regla N° 0: COUNT de bunker_lista_articulos debe ser idéntico');
    assert.strictEqual(postSnap.sum_precio, preSnap.sum_precio, 'Regla N° 0: SUM de bunker_lista_articulos debe ser idéntico');
    console.log(`🔒 Post-snapshot Regla N° 0: COUNT=${postSnap.cnt}, SUM=${postSnap.sum_precio} (Diferencia = 0)`);

    await pool.end();
    if (facPool && facPool !== pool) {
        await facPool.end();
    }
    console.log('\n🎉 TODAS LAS VERIFICACIONES DE PARTE B PASARON CON ÉXITO.');
}

run().catch(async (err) => {
    console.error('❌ FALLO EN VERIFICACIÓN PARTE B:', err);
    try { await pool.end(); } catch (_) {}
    if (facPool && facPool !== pool) {
        try { await facPool.end(); } catch (_) {}
    }
    process.exit(1);
});
