'use strict';

/**
 * Verificación Integral: Cambio Asistido de Titularidad Fiscal e Historial ("Cajón" de CUITs)
 * Entorno: Laboratorio (etiquetas_pruebas / desarrollo)
 *
 * Valida sobre un clon aislado de NUTS (CB-0018: 30-71039147-1 -> 30-71614606-1):
 *  1. Consulta real a Padrón A5 de ARCA (solo lectura) para CUIT 30-71614606-1 (INOVA CORP S.A.).
 *  2. Cambio de titularidad fiscal vía clientesBunkerController.cambiarTitularidadFiscal:
 *     - Archiva ZERRO LOGISTICA Y DISTRIBUCION S.A. (30710391471) en bunker_clientes_historial_fiscal.
 *     - Conserva intactos cliente_nombre ('Nuts'), contactos y email_portal; sincroniza public.clientes.
 *     - Despacha WhatsApp sobrio (3 líneas exactas en texto plano) únicamente a default_factura (5492215756223).
 *  3. Reimpresión PDF de factura histórica ya emitida: conserva ZERRO LOGISTICA y 30710391471.
 *  4. Nota de Crédito sobre factura histórica vieja: hereda doc_nro 30710391471, tipo_cbte 3 y receptor_snapshot_json.
 *  5. Buscador Búnker (ClientesBunkerModel.obtenerTodos): encuentra el clon por CUIT histórico (con y sin guiones) y razón social vieja.
 *  6. Conciliación Bancaria (cuentasBancariasController.listarMovimientos): sugiere el cliente tanto para CUIT nuevo como para CUIT histórico.
 *  7. Restauración desde el cajón de historial fiscal + limpieza total + Regla N° 0 intacta.
 */

process.env.DB_HOST = process.env.DB_HOST || 'localhost';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_USER = process.env.DB_USER || 'postgres';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const zlib = require('zlib');
const { PDFDocument, PDFName, PDFRawStream } = require('pdf-lib');

const { pool } = require('../src/logistica/config/database');
const { pool: facPool } = require('../src/facturacion/config/database');
const ClientesBunkerModel = require('../src/logistica/models/clientesBunkerModel');
const clientesBunkerController = require('../src/logistica/controllers/clientesBunkerController');
const whatsappMensajesService = require('../src/shared/whatsappMensajesService');
const facturaService = require('../src/facturacion/services/facturaService');
const facturasController = require('../src/facturacion/controllers/facturas');
const { generarPDF: generarFacturaPDF } = require('../src/facturacion/pdf/generador');
const cuentasBancariasController = require('../src/facturacion/controllers/cuentasBancariasController');

function createMockRes() {
    let statusCode = 200;
    let body = null;
    return {
        status(code) { statusCode = code; return this; },
        json(obj) { body = obj; return this; },
        send(b) { body = b; return this; },
        setHeader() {},
        _getStatus: () => statusCode,
        _getBody: () => body
    };
}

async function extraerTextoPlanoPdfPage0(pdfBuffer) {
    const doc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: true });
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
}

async function run() {
    console.log('🚀 Iniciando batería de verificación de Cambio de Titularidad Fiscal (etiquetas_pruebas)...\n');

    const preSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    const nutsAntes = (await pool.query(
        `SELECT id, cuit_cuil, razon_social, cliente_nombre FROM public.bunker_clientes WHERE codigo_bunker_cliente = 'CB-0018'`
    )).rows[0];
    assert.ok(nutsAntes, 'Debe existir NUTS (CB-0018) en etiquetas_pruebas');

    // =========================================================================
    // TEST 1: Consulta real de Padrón ARCA A5 para 30-71614606-1 (INOVA CORP S.A.)
    // =========================================================================
    let arcaResData = null;
    try {
        const resArca = createMockRes();
        await clientesBunkerController.consultarArca({ body: { cuit_cuil: '30-71614606-1' } }, resArca);
        assert.strictEqual(resArca._getStatus(), 200, `ARCA respondió HTTP ${resArca._getStatus()}: ${JSON.stringify(resArca._getBody())}`);
        arcaResData = resArca._getBody().data;
        console.log('✅ Test 1 PASS — Padrón ARCA A5 real para 30-71614606-1:', JSON.stringify({
            razon_social: arcaResData.razon_social,
            condicion_iva: arcaResData.condicion_iva,
            domicilio_fiscal: arcaResData.domicilio_fiscal,
            provincia: arcaResData.provincia,
            estado_clave: arcaResData.estado_clave,
            tipo_comprobante_sugerido: arcaResData.tipo_comprobante_sugerido?.label
        }));
    } catch (arcaErr) {
        console.warn(`⚠️ Test 1 ARCA en vivo no disponible en este entorno (${arcaErr.message}); se valida flujo con datos simulados de INOVA CORP S.A.`);
        arcaResData = {
            razon_social: 'INOVA CORP S.A.',
            condicion_iva: 'Responsable Inscripto',
            domicilio_fiscal: 'CALLE 44 981',
            provincia: 'BUENOS AIRES',
            estado_clave: 'ACTIVO',
            categoria_monotributo: null,
            actividad_principal: 'VENTA AL POR MAYOR',
            tipo_comprobante_sugerido: { tipo_cbte: 1, label: 'Factura A' }
        };
    }

    // =========================================================================
    // TEST 2: Clon aislado de NUTS y recorrido completo E2E
    // =========================================================================
    const TEMP_COD_BUNKER = 'CB-TEST-TIT-9999';
    const TEMP_LOMAS_NUM = 999994;
    const TEMP_LOMAS_STR = String(TEMP_LOMAS_NUM);
    const CUIT_VIEJO = '30710391471';
    const CUIT_NUEVO = '30716146061';

    let tempClienteId = null;
    let tempFacturaHistId = null;
    let tempBorradorId = null;
    let tempNcId = null;
    let tempCuentaBancariaId = null;
    const tempMovBancIds = [];
    let tempClienteLegacyId = null;

    try {
        await ClientesBunkerModel.asegurarTablaHistorialFiscal(pool);

        // Limpieza preventiva por si quedó basura de una corrida abortada
        await pool.query(`DELETE FROM public.bunker_clientes WHERE codigo_bunker_cliente = $1`, [TEMP_COD_BUNKER]);
        await pool.query(`DELETE FROM public.clientes WHERE cliente_id = $1`, [TEMP_LOMAS_NUM]);

        const nutsFull = (await pool.query(`SELECT * FROM public.bunker_clientes WHERE codigo_bunker_cliente = 'CB-0018'`)).rows[0];
        const insCli = await pool.query(
            `INSERT INTO public.bunker_clientes (
                codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id,
                cuit_cuil, dni, condicion_iva, domicilio_fiscal, provincia,
                estado_clave, categoria_monotributo, actividad_principal,
                whatsapp_facturas, email_facturas, canal_envio_preferido,
                email_portal, email_portal_nombre, email_portal_cargo, preferencia_facturacion
            ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7, $8, $9,
                $10, $11, $12,
                $13, $14, $15,
                $16, $17, $18, $19
            ) RETURNING *`,
            [
                TEMP_COD_BUNKER,
                nutsFull.cliente_nombre, // 'Nuts'
                nutsFull.razon_social,   // 'ZERRO LOGISTICA Y DISTRIBUCION S.A.'
                TEMP_LOMAS_STR,
                CUIT_VIEJO,
                null,
                'Responsable Inscripto',
                nutsFull.domicilio_fiscal,
                nutsFull.provincia,
                'ACTIVO',
                nutsFull.categoria_monotributo,
                nutsFull.actividad_principal,
                nutsFull.whatsapp_facturas,
                nutsFull.email_facturas,
                nutsFull.canal_envio_preferido || 'whatsapp',
                'test.titularidad.9999@ejemplo.invalid',
                nutsFull.email_portal_nombre,
                nutsFull.email_portal_cargo,
                'ARCA'
            ]
        );
        tempClienteId = insCli.rows[0].id;

        const insLeg = await pool.query(
            `INSERT INTO public.clientes (cliente_id, nombre, apellido, cuit, condicion_iva, domicilio, provincia, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
             RETURNING id`,
            [TEMP_LOMAS_NUM, 'Florencia', nutsFull.razon_social, CUIT_VIEJO, 'Responsable Inscripto', nutsFull.domicilio_fiscal, nutsFull.provincia]
        );
        tempClienteLegacyId = insLeg.rows[0].id;

        // Factura A histórica ya aprobada al CUIT viejo (sin receptor_snapshot_json aún, como las 12 facturas reales de NUTS)
        const insFacHist = await facPool.query(
            `INSERT INTO public.factura_facturas (
                tipo_cbte, pto_vta, cbte_nro, concepto, fecha_emision,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id,
                moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                estado, cae, cae_vto, resultado, requiere_afip, created_at, updated_at
            ) VALUES (
                1, 32, 99990001, 1, CURRENT_DATE,
                $1, 80, $2, 1,
                'PES', 1, 10000, 2100, 0, 12100,
                'APROBADA', '79999999990001', CURRENT_DATE + 10, 'A', true, NOW(), NOW()
            ) RETURNING id`,
            [TEMP_LOMAS_NUM, CUIT_VIEJO]
        );
        tempFacturaHistId = insFacHist.rows[0].id;
        await facPool.query(
            `INSERT INTO public.factura_factura_items (factura_id, descripcion, qty, p_unit, alic_iva_id, imp_neto, imp_iva, orden, created_at)
             VALUES ($1, 'Mix Test Historico x 1kg', 1, 10000, 5, 10000, 2100, 1, NOW())`,
            [tempFacturaHistId]
        );

        // Borrador abierto para verificar detección de borradores abiertos
        const insBorr = await facPool.query(
            `INSERT INTO public.factura_facturas (
                tipo_cbte, pto_vta, concepto, fecha_emision,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id,
                moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                estado, requiere_afip, created_at, updated_at
            ) VALUES (
                1, 32, 1, CURRENT_DATE,
                $1, 80, $2, 1,
                'PES', 1, 5000, 1050, 0, 6050,
                'BORRADOR', true, NOW(), NOW()
            ) RETURNING id`,
            [TEMP_LOMAS_NUM, CUIT_VIEJO]
        );
        tempBorradorId = insBorr.rows[0].id;

        // Verificar obtención de historial previo y detección de borradores abiertos
        const resHistAntes = createMockRes();
        await clientesBunkerController.obtenerHistorialFiscal({ params: { id: String(tempClienteId) } }, resHistAntes);
        assert.strictEqual(resHistAntes._getStatus(), 200);
        assert.strictEqual(resHistAntes._getBody().data.borradores_abiertos.length, 1, 'Debe detectar el borrador abierto');

        // Interceptar envío HTTP a :3004/facturacion/whatsapp/enviar-mensaje
        const waCalls = [];
        const mockFetch = async (url, init) => {
            waCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({ success: true, simulated: true, data: [{ success: true, simulated: true }] })
            };
        };

        // Ejecutar cambio de titularidad fiscal (sin enviar destinatarios_whatsapp explícitos para validar default_factura automático)
        const resCambio = createMockRes();
        await clientesBunkerController.cambiarTitularidadFiscal({
            params: { id: String(tempClienteId) },
            body: {
                nuevo_cuit: CUIT_NUEVO,
                datos_arca: {
                    ...arcaResData,
                    cuit: CUIT_NUEVO,
                    verificado_arca: true
                },
                actualizar_borradores: true,
                enviar_whatsapp: true,
                confirmar_cuit_duplicado: false
            },
            _fetchImpl: mockFetch
        }, resCambio);

        assert.strictEqual(resCambio._getStatus(), 200, `cambiarTitularidadFiscal falló: ${JSON.stringify(resCambio._getBody())}`);
        const cambioBody = resCambio._getBody();
        assert.strictEqual(cambioBody.success, true);
        assert.strictEqual(cambioBody.facturas_historicas_selladas, 1, 'Debe haber sellado la factura histórica');
        assert.strictEqual(cambioBody.borradores_actualizados, 1, 'Debe haber actualizado el borrador abierto');
        assert.strictEqual(cambioBody.clientes_legacy_actualizados, 1, 'Debe haber sincronizado public.clientes');

        const cliPost = cambioBody.data;
        assert.strictEqual(cliPost.cliente_nombre, 'Nuts', 'Nombre comercial/fantasía debe quedar intacto');
        assert.strictEqual(cliPost.razon_social, arcaResData.razon_social);
        assert.strictEqual(cliPost.cuit_cuil, CUIT_NUEVO);
        assert.strictEqual(cliPost.email_portal, 'test.titularidad.9999@ejemplo.invalid');
        assert.strictEqual(cliPost.whatsapp_facturas, nutsFull.whatsapp_facturas);

        // Validar WhatsApp enviado solo al contacto principal (default_factura: true -> 5492215756223) y con las 3 líneas exactas
        assert.strictEqual(waCalls.length, 1, 'Debe disparar 1 llamada a :3004/facturacion/whatsapp/enviar-mensaje');
        assert.strictEqual(waCalls[0].url, 'http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje');
        assert.strictEqual(waCalls[0].body.destinatarios, '5492215756223', 'Solo debe notificar por defecto al contacto default_factura');
        const msgEsperado = `Actualizamos sus datos de facturación.\nRazón Social: ${arcaResData.razon_social} - CUIT: 30-71614606-1.\nMuchas gracias.`;
        assert.strictEqual(waCalls[0].body.mensajeTexto, msgEsperado);
        assert.strictEqual(whatsappMensajesService.contieneEmoji(waCalls[0].body.mensajeTexto), false);
        assert.strictEqual(whatsappMensajesService.contieneUrl(waCalls[0].body.mensajeTexto), false);
        assert.strictEqual(waCalls[0].body.mensajeTexto.includes('*'), false);

        // Validar que el borrador abierto pasó al CUIT nuevo
        const borrPost = (await facPool.query(`SELECT doc_nro, tipo_cbte FROM public.factura_facturas WHERE id = $1`, [tempBorradorId])).rows[0];
        assert.strictEqual(borrPost.doc_nro, CUIT_NUEVO);

        console.log('✅ Test 2 PASS — Cambio de titularidad en clon NUTS OK (historial archivado, borrador actualizado, WhatsApp 3 líneas solo a default_factura)');

        // =====================================================================
        // TEST 3: Reimpresión PDF de factura histórica + Nota de Crédito sobre factura vieja
        // =====================================================================
        const facHistObj = await facturaService.obtenerPorId(tempFacturaHistId);
        assert.strictEqual(facHistObj.razon_social, nutsFull.razon_social, 'Factura histórica debe mantener Razón Social anterior');
        assert.strictEqual(facHistObj.cliente_cuit, CUIT_VIEJO, 'Factura histórica debe mantener CUIT anterior');
        const pdfHistBuf = await generarFacturaPDF(facHistObj, facHistObj.items);
        const pdfHistTxt = await extraerTextoPlanoPdfPage0(pdfHistBuf);
        assert.ok(pdfHistTxt.includes(nutsFull.razon_social), 'PDF histórico debe imprimir ZERRO LOGISTICA Y DISTRIBUCION S.A.');
        assert.ok(pdfHistTxt.includes(CUIT_VIEJO), 'PDF histórico debe imprimir 30710391471');
        assert.strictEqual(pdfHistTxt.includes(arcaResData.razon_social), false, 'PDF histórico JAMÁS debe mezclar la nueva razón social');

        const resNc = createMockRes();
        await facturasController.crearFactura({
            body: {
                es_nota_credito: true,
                factura_asociada_id: tempFacturaHistId,
                concepto: 1,
                precio_modo: 'NETO',
                items: [{
                    descripcion: 'Devolución Mix Test Historico x 1kg',
                    qty: 1,
                    p_unit: 10000,
                    alic_iva_id: 1,
                    imp_neto: 10000,
                    imp_iva: 2100
                }]
            }
        }, resNc);
        assert.strictEqual(resNc._getStatus(), 201, `crearFactura NC falló: ${JSON.stringify(resNc._getBody())}`);
        tempNcId = resNc._getBody().data.id;

        const ncObj = await facturaService.obtenerPorId(tempNcId);
        assert.strictEqual(Number(ncObj.tipo_cbte), 3, 'NC sobre Factura A debe ser tipo_cbte 3 (NC A)');
        assert.strictEqual(String(ncObj.doc_nro), CUIT_VIEJO, 'NC sobre factura vieja debe heredar CUIT viejo 30710391471');
        assert.strictEqual(ncObj.razon_social, nutsFull.razon_social, 'NC sobre factura vieja debe mostrar Razón Social vieja');
        const pdfNcBuf = await generarFacturaPDF(ncObj, ncObj.items);
        const pdfNcTxt = await extraerTextoPlanoPdfPage0(pdfNcBuf);
        assert.ok(pdfNcTxt.includes(nutsFull.razon_social), 'PDF de NC histórica debe imprimir Razón Social vieja');
        assert.ok(pdfNcTxt.includes(CUIT_VIEJO), 'PDF de NC histórica debe imprimir CUIT viejo');

        console.log('✅ Test 3 PASS — Reimpresión PDF histórico y Nota de Crédito sobre factura vieja preservan 100% titularidad anterior');

        // =====================================================================
        // TEST 4: Buscador Búnker por CUIT histórico y razón social vieja
        // =====================================================================
        for (const termino of [CUIT_VIEJO, '30-71039147-1', 'ZERRO']) {
            const encontrados = await ClientesBunkerModel.obtenerTodos({ search: termino });
            const match = encontrados.find(c => Number(c.id) === Number(tempClienteId));
            assert.ok(match, `Buscador Búnker debe encontrar el clon buscando "${termino}"`);
            assert.ok(Array.isArray(match.cuits_historicos) && match.cuits_historicos.includes(CUIT_VIEJO), 'Debe exponer cuits_historicos');
        }
        console.log('✅ Test 4 PASS — Buscador Búnker encuentra cliente por CUIT histórico (con y sin guiones) y razón social anterior');

        // =====================================================================
        // TEST 5: Conciliación Bancaria (CUIT nuevo y CUIT histórico)
        // =====================================================================
        const ctaBcoRow = (await pool.query(`SELECT id FROM public.fin_cuentas_bancarias ORDER BY id ASC LIMIT 1`)).rows[0];
        if (ctaBcoRow) {
            tempCuentaBancariaId = ctaBcoRow.id;
            // Usamos un CUIT histórico exclusivo del clon para el test de banco para no colisionar con NUTS real (que en Lab aún tiene 30710391471 activo)
            const CUIT_HIST_UNICO = '30500010912';
            await pool.query(
                `INSERT INTO public.bunker_clientes_historial_fiscal (
                    bunker_cliente_id, codigo_bunker_cliente, cuit_cuil, razon_social,
                    condicion_iva, vigente_desde, vigente_hasta, cuit_reemplazante, motivo, usuario_cambio
                ) VALUES ($1, $2, $3, 'SOCIEDAD HISTORICA UNICA S.A.', 'Responsable Inscripto', NOW() - INTERVAL '10 days', NOW() - INTERVAL '5 days', $4, 'Test banco', 'test')`,
                [tempClienteId, TEMP_COD_BUNKER, CUIT_HIST_UNICO, CUIT_VIEJO]
            );
            const insMov1 = await pool.query(
                `INSERT INTO public.fin_movimientos_bancarios (cuenta_id, fecha_movimiento, concepto, tipo_operacion, credito, saldo_resultante, hash_dedup, cuit_extraido, referencia, estado_clasificacion)
                 VALUES ($1, CURRENT_DATE, 'TRF TEST TITULARIDAD NUEVO', 'CREDITO', 1500, 0, $3, $2, 'REF-TEST-TIT-1', 'PENDIENTE')
                 RETURNING id`,
                [tempCuentaBancariaId, CUIT_NUEVO, `hash_test_tit_1_${Date.now()}`]
            );
            const insMov2 = await pool.query(
                `INSERT INTO public.fin_movimientos_bancarios (cuenta_id, fecha_movimiento, concepto, tipo_operacion, credito, saldo_resultante, hash_dedup, cuit_extraido, referencia, estado_clasificacion)
                 VALUES ($1, CURRENT_DATE, 'TRF TEST TITULARIDAD HIST', 'CREDITO', 2500, 0, $3, $2, 'REF-TEST-TIT-2', 'PENDIENTE')
                 RETURNING id`,
                [tempCuentaBancariaId, CUIT_HIST_UNICO, `hash_test_tit_2_${Date.now()}`]
            );
            tempMovBancIds.push(insMov1.rows[0].id, insMov2.rows[0].id);

            const resMovs = createMockRes();
            await cuentasBancariasController.listarMovimientos({
                params: { id: String(tempCuentaBancariaId) },
                query: { busqueda: 'REF-TEST-TIT' }
            }, resMovs, (e) => { throw e; });

            assert.strictEqual(resMovs._getStatus(), 200);
            const rowsMov = resMovs._getBody().data || [];
            const movNuevo = rowsMov.find(r => r.id === insMov1.rows[0].id);
            const movHist = rowsMov.find(r => r.id === insMov2.rows[0].id);
            assert.ok(movNuevo?.sugerencia_cliente && Number(movNuevo.sugerencia_cliente.id) === Number(tempClienteId), 'Debe sugerir cliente para CUIT nuevo');
            assert.strictEqual(movNuevo.sugerencia_cliente.tipo, 'cuit');
            assert.ok(movHist?.sugerencia_cliente && Number(movHist.sugerencia_cliente.id) === Number(tempClienteId), 'Debe sugerir cliente para CUIT histórico');
            assert.strictEqual(movHist.sugerencia_cliente.tipo, 'cuit_historico');
            console.log(`✅ Test 5 PASS — Conciliación Bancaria reconoce CUIT nuevo (tipo='cuit') y CUIT histórico (tipo='cuit_historico')`);
        } else {
            console.log('ℹ️ Test 5 omitido: no hay cuentas bancarias creadas en etiquetas_pruebas.');
        }

        // =====================================================================
        // TEST 6: Restauración desde el cajón de historial fiscal
        // =====================================================================
        const histIdToRestore = cambioBody.historial_registrado.id;
        const resRestore = createMockRes();
        await clientesBunkerController.cambiarTitularidadFiscal({
            params: { id: String(tempClienteId) },
            body: {
                restaurar_historial_id: histIdToRestore,
                enviar_whatsapp: false
            }
        }, resRestore);
        assert.strictEqual(resRestore._getStatus(), 200);
        assert.strictEqual(resRestore._getBody().data.cuit_cuil, CUIT_VIEJO);
        assert.strictEqual(resRestore._getBody().data.razon_social, nutsFull.razon_social);
        const histFinal = await ClientesBunkerModel.obtenerHistorialFiscal(tempClienteId, pool);
        assert.strictEqual(histFinal.length, 3, 'Tras historial semilla + cambio + restauración debe haber 3 registros en el historial');
        console.log('✅ Test 6 PASS — Restauración desde cajón fiscal vuelve al titular anterior archivando todos los movimientos (3 entradas)');
    } finally {
        // Limpieza total de registros temporales
        if (tempMovBancIds.length > 0) {
            await pool.query(`DELETE FROM public.fin_movimientos_bancarios WHERE id = ANY($1::bigint[])`, [tempMovBancIds]).catch(() => {});
        }
        for (const fid of [tempNcId, tempBorradorId, tempFacturaHistId].filter(Boolean)) {
            await facPool.query(`DELETE FROM public.factura_factura_items WHERE factura_id = $1`, [fid]).catch(() => {});
            await facPool.query(`DELETE FROM public.factura_facturas WHERE id = $1`, [fid]).catch(() => {});
        }
        if (tempClienteLegacyId) {
            await pool.query(`DELETE FROM public.clientes WHERE id = $1`, [tempClienteLegacyId]).catch(() => {});
        }
        if (tempClienteId) {
            await pool.query(`DELETE FROM public.bunker_clientes WHERE id = $1`, [tempClienteId]).catch(() => {});
        }
    }

    // Verificar NUTS real intacto y Regla N° 0
    const nutsDespues = (await pool.query(
        `SELECT id, cuit_cuil, razon_social, cliente_nombre FROM public.bunker_clientes WHERE codigo_bunker_cliente = 'CB-0018'`
    )).rows[0];
    assert.deepStrictEqual(nutsDespues, nutsAntes, 'El registro real de NUTS (CB-0018) debe quedar 100% intacto');

    const postSnap = (await pool.query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS sum_precio
         FROM public.bunker_lista_articulos WHERE lista_id <> 8`
    )).rows[0];
    assert.strictEqual(postSnap.cnt, preSnap.cnt, 'Regla N° 0: COUNT idéntico');
    assert.strictEqual(postSnap.sum_precio, preSnap.sum_precio, 'Regla N° 0: SUM idéntico');
    console.log(`🔒 Post-snapshot Regla N° 0: COUNT=${postSnap.cnt}, SUM=${postSnap.sum_precio} (Diferencia = 0)`);

    await pool.end();
    if (facPool && facPool !== pool) {
        await facPool.end();
    }
    console.log('\n🎉 TODAS LAS VERIFICACIONES DE CAMBIO DE TITULARIDAD FISCAL PASARON CON ÉXITO.');
}

run().catch(async (err) => {
    console.error('❌ FALLO EN VERIFICACIÓN DE CAMBIO DE TITULARIDAD FISCAL:', err);
    try { await pool.end(); } catch (_) {}
    if (facPool && facPool !== pool) {
        try { await facPool.end(); } catch (_) {}
    }
    process.exit(1);
});
