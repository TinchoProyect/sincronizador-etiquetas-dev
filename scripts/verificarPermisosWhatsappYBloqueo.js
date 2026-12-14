'use strict';

/**
 * Suite de Verificación Automatizada — Permisos de WhatsApp/Email y Candado Central (:3004)
 * Ejecuta exclusivamente sobre Laboratorio (`DB_NAME = etiquetas_pruebas`).
 */

process.env.NODE_ENV = 'development';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';
process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.MODO_LABORATORIO = 'true';
process.env.WHATSAPP_MODO_ESPEJO = 'true';

const assert = require('assert');
const { pool } = require('../src/logistica/config/database');
const whatsappPermisosService = require('../src/shared/whatsappPermisosService');
const whatsappService = require('../src/facturacion/services/whatsappService');
const whatsappController = require('../src/facturacion/controllers/whatsappController');
const clientesBunkerController = require('../src/logistica/controllers/clientesBunkerController');
const { resolverDestinatariosSaldoCliente } = require('../src/logistica/services/portalB2BAccesoService');
const { resolverDestinatariosAlertaEntrega, obtenerClienteUnificado } = require('../src/logistica/services/clienteResolver');

function crearResMock() {
    const out = { statusCode: 200, body: null };
    return {
        out,
        status(code) { out.statusCode = code; return this; },
        json(payload) { out.body = payload; return this; }
    };
}

async function run() {
    console.log('🧪 [TEST-WA-PERMISOS] Iniciando batería de verificación en etiquetas_pruebas...');
    let clientePruebaId = null;

    try {
        // =========================================================================
        // TEST 1: DDL + Seed idempotente de Rodolfo (5492214597877 / Pipa CB-0032)
        // =========================================================================
        console.log('\n--- TEST 1: DDL + Seed inicial de Rodolfo (CB-0032) ---');
        await whatsappPermisosService.asegurarTablaBloqueosAutomaticos(pool);

        const resTbl = await pool.query(`
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'whatsapp_bloqueos_automaticos'
        `);
        assert.strictEqual(resTbl.rows.length, 1, 'Debe existir public.whatsapp_bloqueos_automaticos');

        const resBloqRod = await pool.query(
            `SELECT * FROM public.whatsapp_bloqueos_automaticos WHERE telefono_canonico = '5492214597877'`
        );
        assert.strictEqual(resBloqRod.rows.length, 1, 'Rodolfo debe estar seeded en whatsapp_bloqueos_automaticos');
        assert.strictEqual(resBloqRod.rows[0].activo, true, 'Bloqueo de Rodolfo debe iniciar activo = true');
        assert.strictEqual(resBloqRod.rows[0].permitir_crm_manual, true, 'Debe permitir CRM manual 1-a-1');

        const resPipa = await pool.query(
            `SELECT id, codigo_bunker_cliente, whatsapp_facturas, destinatarios_saldo_config
             FROM public.bunker_clientes WHERE codigo_bunker_cliente = 'CB-0032' LIMIT 1`
        );
        assert.strictEqual(resPipa.rows.length, 1, 'Debe existir CB-0032 Pipa');
        const destPipaSaldos = resolverDestinatariosSaldoCliente(resPipa.rows[0]);
        assert(!destPipaSaldos.whatsapp.includes('5492214597877'), 'Rodolfo NO debe salir en saldos de Pipa');
        assert(destPipaSaldos.whatsapp.includes('5492215712222'), 'Pipa Empresa debe seguir activo en saldos');

        const unifPipa = await obtenerClienteUnificado(pool, 'CB-0032');
        const alertasPipa = resolverDestinatariosAlertaEntrega(unifPipa).map(d => d.numero);
        assert(!alertasPipa.some(n => n.endsWith('4597877')), 'Rodolfo NO debe salir en alertas de entrega');
        console.log('✅ TEST 1 OK');

        // =========================================================================
        // TEST 2: 5 categorías + desacoplamiento Recibos vs Saldos CC
        // =========================================================================
        console.log('\n--- TEST 2: 5 categorías y desacoplamiento Recibos vs Saldos CC ---');
        const codTest = `TESTPERM_${Date.now().toString().slice(-6)}`;
        const wpTestArr = [
            {
                id: 'ct_test_1',
                numero: '5492215550101',
                nombre: 'Contacto Uno',
                cargo: 'Compras',
                enviar_alerta: false,
                default_factura: false,
                default_nc: false,
                default_recibo: false,
                default_efectivo: false,
                default_resumen: false,
                default_presupuesto: true,
                default_informe_precios: true,
                default_difusion: true,
                default: false,
                silenciado_global: false
            },
            {
                id: 'ct_test_2',
                numero: '5492215550102',
                nombre: 'Contacto Dos',
                cargo: 'Administración',
                enviar_alerta: true,
                default_factura: true,
                default_nc: true,
                default_recibo: false,
                default_efectivo: false,
                default_resumen: true,
                default_presupuesto: false,
                default_informe_precios: false,
                default_difusion: false,
                default: false,
                silenciado_global: false
            }
        ];
        const emTestArr = [
            {
                id: 'em_test_1',
                email: 'pagos_test_perm@ejemplo.com',
                nombre: 'Pagos Email',
                cargo: 'Tesorería',
                enviar_alerta: false,
                default_factura: true,
                default_resumen: false,
                silenciado_global: false
            }
        ];

        const insCli = await pool.query(
            `INSERT INTO public.bunker_clientes (codigo_bunker_cliente, cliente_nombre, razon_social, whatsapp_facturas, email_facturas)
             VALUES ($1, 'Comercio Prueba Permisos', 'Comercio Prueba Permisos SRL', $2, $3)
             RETURNING *`,
            [codTest, JSON.stringify(wpTestArr), JSON.stringify(emTestArr)]
        );
        clientePruebaId = insCli.rows[0].id;

        // Encender SOLO 'recibos' en Contacto Uno -> NO debe tocar 'saldos' ni 'facturas'
        const resRec = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'whatsapp',
                contact_id: 'ct_test_1',
                identificador: '5492215550101',
                permisos: { recibos: true }
            }
        }, resRec);
        assert.strictEqual(resRec.out.statusCode, 200);
        assert.strictEqual(resRec.out.body.item.permisos.recibos, true);
        assert.strictEqual(resRec.out.body.item.permisos.saldos, false, 'Prender Recibos NO debe activar Saldos CC');
        assert.strictEqual(resRec.out.body.item.permisos.comercial, true, 'Debe preservar Precios/Comercial');
        assert.strictEqual(resRec.out.body.item.permisos.facturas, false);
        assert.strictEqual(resRec.out.body.item.permisos.logistica, false);

        // Verificar que destinatarios_saldo_config refleje solo Contacto Dos si encendemos saldos en Dos
        const resSal2 = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'whatsapp',
                contact_id: 'ct_test_2',
                identificador: '5492215550102',
                permisos: { saldos: true }
            }
        }, resSal2);
        assert.strictEqual(resSal2.out.statusCode, 200);
        assert(resSal2.out.body.cliente.destinatarios_saldo_config.whatsapp.includes('5492215550102'));
        assert(!resSal2.out.body.cliente.destinatarios_saldo_config.whatsapp.includes('5492215550101'));
        console.log('✅ TEST 2 OK');

        // =========================================================================
        // TEST 3: Activar silenciado_global en Contacto Dos
        // =========================================================================
        console.log('\n--- TEST 3: Silenciado global apaga los 5 permisos y bloquea ---');
        const resSil = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'whatsapp',
                contact_id: 'ct_test_2',
                identificador: '5492215550102',
                permisos: { silenciado_global: true },
                motivo_bloqueo: 'Prueba línea personal'
            }
        }, resSil);
        assert.strictEqual(resSil.out.statusCode, 200);
        assert.strictEqual(resSil.out.body.item.permisos.silenciado_global, true);
        assert.strictEqual(resSil.out.body.item.permisos.facturas, false);
        assert.strictEqual(resSil.out.body.item.permisos.recibos, false);
        assert.strictEqual(resSil.out.body.item.permisos.saldos, false);
        assert.strictEqual(resSil.out.body.item.permisos.comercial, false);
        assert.strictEqual(resSil.out.body.item.permisos.logistica, false);

        const cliSil = resSil.out.body.cliente;
        const salPostSil = resolverDestinatariosSaldoCliente(cliSil);
        assert(!salPostSil.whatsapp.includes('5492215550102'), 'Contacto silenciado debe salir de destinatarios_saldo_config');
        const unifTest = await obtenerClienteUnificado(pool, codTest);
        const alertasTest = resolverDestinatariosAlertaEntrega(unifTest).map(d => d.numero);
        assert(!alertasTest.includes('5492215550102'), 'Contacto silenciado debe quedar fuera de logística');

        const resDir = crearResMock();
        await clientesBunkerController.obtenerDirectorioPermisosNotificaciones({}, resDir);
        assert.strictEqual(resDir.out.statusCode, 200);
        const filaDir2 = resDir.out.body.whatsapp.find(x => x.identificador === '5492215550102');
        assert(filaDir2 && filaDir2.permisos.silenciado_global === true, 'Directorio debe reflejar silenciado_global');
        console.log('✅ TEST 3 OK');

        // =========================================================================
        // TEST 4: Guardia central :3004 (bloqueo automático vs permiso manual CRM)
        // =========================================================================
        console.log('\n--- TEST 4: Guardia dura en whatsappService (:3004) y controlador ---');
        for (const varianteTel of ['5492214597877', '2214597877', '0221154597877']) {
            const rPdf = await whatsappService.enviarDocumentoPdf(Buffer.from('%PDF-1.4\n'), varianteTel, 'test.pdf', 'Prueba');
            assert.strictEqual(rPdf[0].success, false, `enviarDocumentoPdf debe bloquear ${varianteTel}`);
            assert.strictEqual(rPdf[0].blockedByOptOut, true);
            assert.strictEqual(rPdf[0].code, 'WHATSAPP_SILENCIADO_GLOBAL');

            const rFact = await whatsappService.enviarFacturaPdf(999999, Buffer.from('%PDF-1.4\n'), varianteTel, '0032-00000001');
            assert.strictEqual(rFact[0].success, false);
            assert.strictEqual(rFact[0].blockedByOptOut, true);

            const rMsg = await whatsappService.enviarMensajeTexto(varianteTel, 'Aviso automático');
            assert.strictEqual(rMsg[0].success, false);
            assert.strictEqual(rMsg[0].blockedByOptOut, true);

            const rImg = await whatsappService.enviarImagenBase64(varianteTel, 'AAAA', 'image/jpeg', 'remito.jpg', 'Remito');
            assert.strictEqual(rImg[0].success, false);
            assert.strictEqual(rImg[0].blockedByOptOut, true);
        }

        // Envío combinado: Pipa pasa (simulado espejo), Rodolfo queda bloqueado
        const rMix = await whatsappService.enviarDocumentoPdf(Buffer.from('%PDF-1.4\n'), '5492215712222, 5492214597877', 'lote.pdf', 'Resumen');
        const okPipa = rMix.find(x => String(x.original || x.numero).includes('2215712222'));
        const blkRod = rMix.find(x => String(x.original || x.numero).includes('2214597877'));
        assert(okPipa && okPipa.success === true, 'Destinatario activo en lote combinado debe pasar');
        assert(blkRod && blkRod.success === false && blkRod.blockedByOptOut === true, 'Rodolfo en lote combinado debe bloquearse');

        // Controlador HTTP sin flag CRM -> HTTP 403 WHATSAPP_SILENCIADO_GLOBAL
        const resCtrlAuto = crearResMock();
        await whatsappController.enviarMensaje({
            body: { destinatarios: '5492214597877', mensajeTexto: 'Intento automático' }
        }, resCtrlAuto);
        assert.strictEqual(resCtrlAuto.out.statusCode, 403);
        assert.strictEqual(resCtrlAuto.out.body.code, 'WHATSAPP_SILENCIADO_GLOBAL');

        // Envío manual 1-a-1 desde Consola CRM -> PERMITIDO (con WHATSAPP_MODO_ESPEJO=true devuelve simulated:true sin mandar WA real)
        const rCrm = await whatsappService.enviarMensajeTexto('5492214597877', 'Respuesta manual CRM', {
            permitirManualCrm: true,
            origenEnvio: 'crm_chat_manual'
        });
        assert.strictEqual(rCrm[0].success, true, 'Respuesta manual 1-a-1 desde CRM debe permitirse');
        assert(!rCrm[0].blockedByOptOut, 'No debe bloquearse cuando viene con permitirManualCrm');
        console.log('✅ TEST 4 OK');

        // =========================================================================
        // TEST 5: Pestaña Emails (actualización y exclusión en saldos)
        // =========================================================================
        console.log('\n--- TEST 5: Permisos y silenciado de Emails ---');
        const resEm1 = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'email',
                contact_id: 'em_test_1',
                identificador: 'pagos_test_perm@ejemplo.com',
                permisos: { saldos: true, recibos: true }
            }
        }, resEm1);
        assert.strictEqual(resEm1.out.statusCode, 200);
        assert(resEm1.out.body.cliente.destinatarios_saldo_config.email.includes('pagos_test_perm@ejemplo.com'));

        const resEmSil = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'email',
                contact_id: 'em_test_1',
                identificador: 'pagos_test_perm@ejemplo.com',
                permisos: { silenciado_global: true }
            }
        }, resEmSil);
        assert.strictEqual(resEmSil.out.statusCode, 200);
        assert(!resEmSil.out.body.cliente.destinatarios_saldo_config.email.includes('pagos_test_perm@ejemplo.com'));
        const destEmPost = resolverDestinatariosSaldoCliente(resEmSil.out.body.cliente);
        assert.strictEqual(destEmPost.email.length, 0);
        console.log('✅ TEST 5 OK');

        // =========================================================================
        // TEST 6: Desbloqueo manual + idempotencia (asegurarTabla no revierte)
        // =========================================================================
        console.log('\n--- TEST 6: Desbloqueo e idempotencia ---');
        const resUnblk = crearResMock();
        await clientesBunkerController.actualizarPermisosContacto({
            params: { id: String(clientePruebaId) },
            body: {
                canal: 'whatsapp',
                contact_id: 'ct_test_2',
                identificador: '5492215550102',
                permisos: { silenciado_global: false, facturas: true }
            }
        }, resUnblk);
        assert.strictEqual(resUnblk.out.statusCode, 200);
        assert.strictEqual(resUnblk.out.body.item.permisos.silenciado_global, false);
        assert.strictEqual(resUnblk.out.body.item.permisos.facturas, true);

        const filtroDesbloq = await whatsappPermisosService.filtrarDestinatariosWhatsapp(['5492215550102'], {}, pool);
        assert.strictEqual(filtroDesbloq.permitidos.length, 1);
        assert.strictEqual(filtroDesbloq.bloqueados.length, 0);

        // Re-ejecutar seed/ensure no debe reactivar bloqueo desactivado
        await whatsappPermisosService.asegurarTablaBloqueosAutomaticos(pool);
        const filtroRe = await whatsappPermisosService.filtrarDestinatariosWhatsapp(['5492215550102'], {}, pool);
        assert.strictEqual(filtroRe.permitidos.length, 1);
        console.log('✅ TEST 6 OK');

        console.log('\n🎉 TODOS LOS TESTS DE PERMISOS WHATSAPP Y BLOQUEO PASARON (6/6).');
    } finally {
        if (clientePruebaId) {
            await pool.query(`DELETE FROM public.whatsapp_bloqueos_automaticos WHERE bunker_cliente_id = $1 OR telefono_canonico IN ('5492215550101','5492215550102')`, [clientePruebaId]).catch(() => {});
            await pool.query(`DELETE FROM public.bunker_clientes WHERE id = $1`, [clientePruebaId]).catch(() => {});
        }
        await pool.end();
    }
}

run().catch(err => {
    console.error('❌ FALLÓ LA SUITE DE VERIFICACIÓN:', err);
    process.exit(1);
});
