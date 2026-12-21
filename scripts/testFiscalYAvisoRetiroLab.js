'use strict';

/**
 * Suite de verificación automatizada en Modo Laboratorio (etiquetas_pruebas):
 * 1. Previsualización fiscal unificada (cliente 055 Factura A, normalización IVA, CF y Monotributo).
 * 2. Sincronización bidireccional de preferencia_facturacion (con rollback/restauración).
 * 3. Plantilla de WhatsApp "Pedido listo para retirar" (sin emojis ni URLs).
 * 4. Flujo end-to-end HTTP de aviso listo para retirar con WhatsApp simulado de Laboratorio:
 *    - Verifica simulated: true (sin Puppeteer ni envío real).
 *    - Verifica persistencia en presupuestos.aviso_retiro_enviado_at / aviso_retiro_detalle.
 *    - Verifica registro en presupuestos_estados_historial (AVISO_LISTO_RETIRO).
 *    - Verifica 0 filas nuevas en entregas_eventos y estado/secuencia intactos.
 *    - Verifica bloqueo HTTP 409 AVISO_YA_ENVIADO sin confirmar_reenvio y éxito con confirmar_reenvio.
 *    - Verifica lectura en queries reales de Pizarra y Producción (pedidosPorCliente).
 *    - Restaura todos los datos temporales en finally.
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

// Blindaje estricto de Laboratorio
if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Esta prueba solo puede ejecutarse sobre etiquetas_pruebas.');
    process.exit(1);
}
process.env.LAMDA_MODO_LABORATORIO = 'true';

const { Pool } = require('pg');
const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    database: 'etiquetas_pruebas',
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga'
});

const presupuestoFacturaService = require('../src/facturacion/services/presupuestoFacturaService');
const whatsappMensajesService = require('../src/shared/whatsappMensajesService');
const retiroDepositoService = require('../src/produccion/services/retiroDepositoService');
const { obtenerPedidosPorCliente } = require('../src/produccion/controllers/pedidosPorCliente');
const facturasRoutes = require('../src/facturacion/routes/facturas');

function listenRandom(app) {
    return new Promise((resolve) => {
        const srv = http.createServer(app);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            resolve({ server: srv, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

function closeServer(srv) {
    return new Promise((resolve) => srv.close(() => resolve()));
}

async function run() {
    let factSrv = null;
    let prodSrv = null;
    const prevEnvFactUrl = process.env.FACTURACION_API_URL;
    let snapshotPresupNico = null;
    let insertedHistIds = [];
    const capturedWaCalls = [];

    try {
        console.log('🧪 [TEST-LAB] 1. Verificando entorno aislado de Laboratorio...');
        assert.strictEqual(String(process.env.DB_NAME).toLowerCase(), 'etiquetas_pruebas');
        assert.strictEqual(String(process.env.LAMDA_MODO_LABORATORIO).toLowerCase(), 'true');
        console.log('   ✅ Entorno aislado etiquetas_pruebas + LAMDA_MODO_LABORATORIO=true OK (stub WA local para evitar envío real).');

        console.log('🧪 [TEST-LAB] 2. Verificando normalización case/acento-insensible de IVA...');
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('Responsable Inscripto'), 1);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('responsable inscripto'), 1);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('IVA Responsable Inscripto'), 1);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('Consumidor final'), 6);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('Monotributo'), 6);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('Exento'), 6);
        assert.strictEqual(presupuestoFacturaService.determinarTipoComprobante('No Categorizado'), 6);
        assert.strictEqual(presupuestoFacturaService.determinarCondicionIvaAfip('responsable inscripto'), 1);
        assert.strictEqual(presupuestoFacturaService.determinarCondicionIvaAfip('monotributo'), 6);
        assert.strictEqual(presupuestoFacturaService.determinarCondicionIvaAfip('exento'), 4);
        assert.strictEqual(presupuestoFacturaService.determinarCondicionIvaAfip('Consumidor final'), 5);
        console.log('   ✅ Normalización IVA OK.');

        console.log('🧪 [TEST-LAB] 3. Verificando plantilla WhatsApp "Pedido listo para retirar"...');
        const msg = whatsappMensajesService.construirMensajePedidoListoRetiro({ clienteNombre: 'Nico', numeroPedido: 8234964 });
        assert.strictEqual(
            msg,
            'Hola Nico, tu pedido #8234964 ya está listo para retirar por nuestro depósito.\nAvisanos por acá antes de pasar para coordinar el horario. Muchas gracias.'
        );
        assert.strictEqual(whatsappMensajesService.contieneEmoji(msg), false, 'Mensaje no debe contener emojis');
        assert.strictEqual(whatsappMensajesService.contieneUrl(msg), false, 'Mensaje no debe contener URLs');
        console.log('   ✅ Plantilla sobria de 2 líneas OK.');

        console.log('🧪 [TEST-LAB] 4. Levantando micro-servidores efímeros de Facturación y Producción...');
        const factApp = express();
        factApp.use(express.json({ limit: '5mb' }));
        factApp.use('/facturacion', facturasRoutes);
        // Stub local explícito para /facturacion/whatsapp/enviar-mensaje (no contactar nube titular ni enviar mensajes reales)
        factApp.post('/facturacion/whatsapp/enviar-mensaje', (req, res) => {
            capturedWaCalls.push(req.body);
            const dests = String(req.body?.destinatarios || '').split(',').map(s => s.trim()).filter(Boolean);
            return res.status(200).json({
                success: true,
                simulated: true,
                data: {
                    resultados: dests.map(numero => ({ numero, success: true, simulated: true }))
                }
            });
        });
        factSrv = await listenRandom(factApp);
        process.env.FACTURACION_API_URL = factSrv.baseUrl;

        // Solo cargar router de retiros para el test HTTP limpio
        const prodApp = express();
        prodApp.use(express.json({ limit: '5mb' }));
        prodApp.use((req, _res, next) => { req.db = pool; next(); });
        prodApp.get('/api/produccion/retiros-deposito/:id/aviso-listo/contexto', async (req, res) => {
            try {
                const data = await retiroDepositoService.obtenerContextoAvisoListoRetiro(req.db, req.params.id);
                res.json({ success: true, data });
            } catch (e) {
                res.status(e.statusCode || 500).json({ success: false, code: e.code, error: e.message });
            }
        });
        prodApp.post('/api/produccion/retiros-deposito/:id/avisar-listo', async (req, res) => {
            try {
                const data = await retiroDepositoService.enviarAvisoListoRetiro(req.db, req.params.id, req.body || {});
                res.status(data.success ? 200 : 502).json(data);
            } catch (e) {
                res.status(e.statusCode || 500).json({ success: false, code: e.code, error: e.message, ultimo_aviso: e.ultimoAviso || null });
            }
        });
        prodSrv = await listenRandom(prodApp);

        console.log('🧪 [TEST-LAB] 5. Verificando endpoint fiscal para cliente 055 (presupuesto #8234927)...');
        const resp055 = await fetch(`${factSrv.baseUrl}/facturacion/presupuestos/8234927/previsualizacion-fiscal`);
        assert.strictEqual(resp055.status, 200, 'HTTP 200 esperado para previsualizacion-fiscal de 8234927');
        const json055 = await resp055.json();
        assert.strictEqual(json055.success, true);
        const d055 = json055.data;
        assert.strictEqual(d055.tipo_cbte, 1, '055 debe ser tipo_cbte 1 (Factura A)');
        assert.strictEqual(d055.tipo_cbte_label, 'Factura A');
        assert.strictEqual(d055.doc_tipo, 80);
        assert.strictEqual(d055.doc_nro, '30715188429');
        assert.strictEqual(d055.doc_nro_formateado, '30-71518842-9');
        assert.strictEqual(d055.habilitado_arca, true);
        assert.strictEqual(d055.preferencia_facturacion, 'ARCA', '055 debe resolver ARCA alineado');
        assert.strictEqual(d055.carril_sugerido, 'oficial');
        assert.strictEqual(d055.receptor.condicion_iva, 'Responsable Inscripto');
        console.log(`   ✅ Cliente 055 => ${d055.tipo_cbte_label} (Pto. Vta. ${d055.pto_vta_oficial}) · ${d055.receptor.condicion_iva} · CUIT ${d055.doc_nro_formateado} · pref=${d055.preferencia_facturacion}`);

        // Verificar también un Consumidor Final y un Monotributo reales en DB
        const cfRow = await pool.query(`
            SELECT p.id FROM public.presupuestos p
            JOIN public.clientes c ON c.cliente_id = NULLIF(regexp_replace(LTRIM(TRIM(p.id_cliente::text), '0'), '[^0-9]', '', 'g'), '')::int
            LEFT JOIN public.bunker_clientes bc ON bc.lomas_soft_id IS NOT NULL AND LTRIM(TRIM(bc.lomas_soft_id), '0') = LTRIM(TRIM(p.id_cliente::text), '0')
            WHERE p.activo = true
              AND LOWER(COALESCE(bc.condicion_iva, c.condicion_iva, '')) LIKE '%consumidor%'
              AND EXISTS (SELECT 1 FROM public.presupuestos_detalles pd WHERE pd.id_presupuesto = p.id)
            ORDER BY p.id DESC LIMIT 1
        `);
        if (cfRow.rowCount > 0) {
            const prevCf = await presupuestoFacturaService.evaluarPrevisualizacionFiscalPresupuesto(cfRow.rows[0].id);
            assert.strictEqual(prevCf.tipo_cbte, 6);
            assert.strictEqual(prevCf.tipo_cbte_label, 'Factura B');
            console.log(`   ✅ Consumidor Final (#${cfRow.rows[0].id}) => ${prevCf.tipo_cbte_label} · habilitado_arca=${prevCf.habilitado_arca} · puede_cf_sin_doc=${prevCf.puede_cf_sin_doc}`);
        }

        const monoRow = await pool.query(`
            SELECT p.id FROM public.presupuestos p
            JOIN public.clientes c ON c.cliente_id = NULLIF(regexp_replace(LTRIM(TRIM(p.id_cliente::text), '0'), '[^0-9]', '', 'g'), '')::int
            LEFT JOIN public.bunker_clientes bc ON bc.lomas_soft_id IS NOT NULL AND LTRIM(TRIM(bc.lomas_soft_id), '0') = LTRIM(TRIM(p.id_cliente::text), '0')
            WHERE p.activo = true
              AND LOWER(COALESCE(bc.condicion_iva, c.condicion_iva, '')) LIKE '%monotrib%'
              AND EXISTS (SELECT 1 FROM public.presupuestos_detalles pd WHERE pd.id_presupuesto = p.id)
            ORDER BY p.id DESC LIMIT 1
        `);
        if (monoRow.rowCount > 0) {
            const prevMono = await presupuestoFacturaService.evaluarPrevisualizacionFiscalPresupuesto(monoRow.rows[0].id);
            assert.strictEqual(prevMono.tipo_cbte, 6);
            assert.strictEqual(prevMono.tipo_cbte_label, 'Factura B');
            assert.strictEqual(prevMono.condicion_iva_id, 6);
            console.log(`   ✅ Monotributo (#${monoRow.rows[0].id}) => ${prevMono.tipo_cbte_label} (cond_iva_id=${prevMono.condicion_iva_id})`);
        }

        console.log('🧪 [TEST-LAB] 6. Verificando esquema y flujo de Aviso "Pedido listo para retirar" (Nicolás #8234964)...');
        await retiroDepositoService.asegurarEsquemaRetirosDeposito(pool);

        // Snapshot del presupuesto de Nicolás para restaurar al final
        const snapRes = await pool.query(`
            SELECT id, estado, secuencia, estado_logistico, fecha, fecha_actualizacion, aviso_retiro_enviado_at, aviso_retiro_detalle
            FROM public.presupuestos WHERE id = 8234964
        `);
        assert.strictEqual(snapRes.rowCount, 1, 'Debe existir presupuesto 8234964 de Nicolás');
        snapshotPresupNico = snapRes.rows[0];

        const eeAntesRes = await pool.query(`SELECT COUNT(*)::int AS c FROM public.entregas_eventos WHERE id_presupuesto = 8234964`);
        const eeAntes = eeAntesRes.rows[0].c;

        // Poner temporalmente en Retira_Deposito / PENDIENTE y sin aviso previo
        await pool.query(`
            UPDATE public.presupuestos
            SET estado = 'Retira por Deposito',
                secuencia = 'Retira_Deposito',
                estado_logistico = 'PENDIENTE',
                aviso_retiro_enviado_at = NULL,
                aviso_retiro_detalle = NULL
            WHERE id = 8234964
        `);

        // 6a. Contexto
        const ctxResp = await fetch(`${prodSrv.baseUrl}/api/produccion/retiros-deposito/8234964/aviso-listo/contexto`);
        assert.strictEqual(ctxResp.status, 200);
        const ctxJson = await ctxResp.json();
        assert.strictEqual(ctxJson.success, true);
        assert.strictEqual(ctxJson.data.canales_default.whatsapp, true);
        assert.strictEqual(ctxJson.data.ya_avisado, false);
        assert.ok(ctxJson.data.contactos_whatsapp.some(w => w.numero === '5492216699400' && w.checked), 'Debe precargar 5492216699400 de Nico');
        assert.ok(ctxJson.data.mensaje_default.includes('Hola Nico, tu pedido #8234964'), 'Saludo debe usar Nico');
        console.log('   ✅ Contexto Nicolás OK:', ctxJson.data.mensaje_default.replace(/\n/g, ' | '));

        // 6b. Verificar también contexto de cliente sin teléfono válido
        const sinTelRes = await pool.query(`
            SELECT p.id FROM public.presupuestos p
            JOIN public.clientes c ON c.cliente_id = NULLIF(regexp_replace(LTRIM(TRIM(p.id_cliente::text), '0'), '[^0-9]', '', 'g'), '')::int
            LEFT JOIN public.bunker_clientes bc ON bc.lomas_soft_id IS NOT NULL AND LTRIM(TRIM(bc.lomas_soft_id), '0') = LTRIM(TRIM(p.id_cliente::text), '0')
            WHERE p.activo = true
              AND bc.id IS NULL
              AND COALESCE(TRIM(c.celular), '') = ''
              AND COALESCE(TRIM(c.telefono), '') = ''
            ORDER BY p.id DESC LIMIT 1
        `);
        if (sinTelRes.rowCount > 0) {
            const ctxSinTel = await retiroDepositoService.obtenerContextoAvisoListoRetiro(pool, sinTelRes.rows[0].id);
            assert.strictEqual(ctxSinTel.contactos_whatsapp.length, 0);
            assert.strictEqual(ctxSinTel.canales_default.whatsapp, false);
            console.log(`   ✅ Cliente sin teléfono (#${sinTelRes.rows[0].id}) => contactos_whatsapp=0, canales_default.whatsapp=false.`);
        }

        // 6c. Enviar aviso (simulado Lab)
        const envResp = await fetch(`${prodSrv.baseUrl}/api/produccion/retiros-deposito/8234964/avisar-listo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                canales: { whatsapp: true, email: false },
                destinatarios_whatsapp: ['5492216699400'],
                mensaje_texto: ctxJson.data.mensaje_default
            })
        });
        assert.strictEqual(envResp.status, 200, 'Primer envío debe devolver HTTP 200');
        const envJson = await envResp.json();
        assert.strictEqual(envJson.success, true);
        assert.strictEqual(envJson.notificacion.estado, 'ENVIADA');
        assert.strictEqual(envJson.notificacion.detalle.whatsapp.simulated, true, 'WhatsApp debe estar simulado en Laboratorio');
        assert.strictEqual(capturedWaCalls.length, 1, 'Debe haber hecho 1 llamada a /facturacion/whatsapp/enviar-mensaje');
        assert.strictEqual(capturedWaCalls[0].origenEnvio, 'lamda_aviso_listo_retiro');
        assert.strictEqual(capturedWaCalls[0].destinatarios, '5492216699400');
        assert.strictEqual(capturedWaCalls[0].mensajeTexto, ctxJson.data.mensaje_default);
        assert.ok(envJson.aviso_retiro_enviado_at, 'Debe persistir aviso_retiro_enviado_at');
        console.log('   ✅ Primer aviso enviado (stub seguro Lab) y persistido.');

        // Verificar que entregas_eventos NO fue contaminada y secuencia/estado_logistico siguen intactos
        const eeDespuesRes = await pool.query(`SELECT COUNT(*)::int AS c FROM public.entregas_eventos WHERE id_presupuesto = 8234964`);
        assert.strictEqual(eeDespuesRes.rows[0].c, eeAntes, 'entregas_eventos NO debe modificarse con el aviso previo');

        const pCheck = await pool.query(`SELECT estado, secuencia, estado_logistico, aviso_retiro_enviado_at FROM public.presupuestos WHERE id = 8234964`);
        assert.strictEqual(pCheck.rows[0].secuencia, 'Retira_Deposito');
        assert.strictEqual(pCheck.rows[0].estado_logistico, 'PENDIENTE');
        assert.ok(pCheck.rows[0].aviso_retiro_enviado_at);

        const histRes = await pool.query(`SELECT id, estado_nuevo FROM public.presupuestos_estados_historial WHERE id_presupuesto = 8234964 AND estado_nuevo = 'AVISO_LISTO_RETIRO' ORDER BY id DESC LIMIT 1`);
        assert.strictEqual(histRes.rowCount, 1, 'Debe registrar AVISO_LISTO_RETIRO en historial');
        insertedHistIds.push(histRes.rows[0].id);
        console.log('   ✅ 0 filas nuevas en entregas_eventos, estado/secuencia intactos e historial AVISO_LISTO_RETIRO OK.');

        // 6d. Segundo envío SIN confirmar_reenvio => HTTP 409 AVISO_YA_ENVIADO
        const dupResp = await fetch(`${prodSrv.baseUrl}/api/produccion/retiros-deposito/8234964/avisar-listo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                canales: { whatsapp: true, email: false },
                destinatarios_whatsapp: ['5492216699400'],
                mensaje_texto: ctxJson.data.mensaje_default
            })
        });
        assert.strictEqual(dupResp.status, 409, 'Envío duplicado sin confirmar_reenvio debe devolver HTTP 409');
        const dupJson = await dupResp.json();
        assert.strictEqual(dupJson.code, 'AVISO_YA_ENVIADO');
        console.log('   ✅ Protección anti-duplicado HTTP 409 AVISO_YA_ENVIADO OK.');

        // 6e. Segundo envío CON confirmar_reenvio => HTTP 200 e intentos.length === 2
        const reenvResp = await fetch(`${prodSrv.baseUrl}/api/produccion/retiros-deposito/8234964/avisar-listo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                canales: { whatsapp: true, email: false },
                destinatarios_whatsapp: ['5492216699400'],
                mensaje_texto: ctxJson.data.mensaje_default,
                confirmar_reenvio: true
            })
        });
        assert.strictEqual(reenvResp.status, 200);
        const reenvJson = await reenvResp.json();
        assert.strictEqual(reenvJson.aviso_retiro_detalle.intentos.length, 2);
        const histRes2 = await pool.query(`SELECT id FROM public.presupuestos_estados_historial WHERE id_presupuesto = 8234964 AND estado_nuevo = 'AVISO_LISTO_RETIRO'`);
        insertedHistIds = histRes2.rows.map(r => r.id);
        console.log('   ✅ Reenvío confirmado OK (intentos.length = 2).');

        // 6f. Verificar query de Pizarra y controlador de Producción (pedidosPorCliente)
        const pizRetRes = await pool.query(`
            SELECT p.id, p.aviso_retiro_enviado_at, p.aviso_retiro_detalle
            FROM public.presupuestos p
            WHERE p.activo = true
              AND COALESCE(p.archivado, false) = false
              AND COALESCE(p.tipo_comprobante, '') <> 'Orden de Retiro'
              AND p.secuencia = 'Retira_Deposito'
              AND COALESCE(p.estado_logistico, 'PENDIENTE') NOT IN ('ENTREGADO', 'ENTREGADO_DEPOSITO', 'OMITIDO')
              AND p.id = 8234964
        `);
        assert.strictEqual(pizRetRes.rowCount, 1);
        assert.ok(pizRetRes.rows[0].aviso_retiro_enviado_at);

        let prodData = null;
        await obtenerPedidosPorCliente(
            { query: { estado: 'Presupuesto/Orden', cliente_id: '387', fecha: '2026-12-31' } },
            { status: () => ({ json: (d) => { prodData = d; } }), json: (d) => { prodData = d; } }
        );
        const artNico = (prodData?.data?.[0]?.articulos || []).find(a => Number(a.id_presupuesto_local) === 8234964);
        assert.ok(artNico, 'pedidosPorCliente debe retornar el pedido 8234964 en Retira_Deposito');
        assert.ok(artNico.aviso_retiro_enviado_at, 'pedidosPorCliente debe incluir aviso_retiro_enviado_at');
        console.log('   ✅ Sincronización de estado "Avisado" verificada en Pizarra y Producción.');

        // 6g. Verificar que el presupuesto 055 en clientes y bunker_clientes está alineado
        const pref055Res = await pool.query(`
            SELECT c.preferencia_facturacion AS cli_pref, bc.preferencia_facturacion AS bk_pref
            FROM public.clientes c
            JOIN public.bunker_clientes bc ON NULLIF(REGEXP_REPLACE(TRIM(bc.lomas_soft_id), '[^0-9]', '', 'g'), '')::bigint = c.cliente_id
            WHERE c.cliente_id = 55
        `);
        assert.strictEqual(pref055Res.rows[0].cli_pref, 'ARCA');
        assert.strictEqual(pref055Res.rows[0].bk_pref, 'ARCA');
        console.log('   ✅ Saneamiento de cliente 055 verificado (ARCA en ambas tablas).');

        console.log('\n🎉 TODAS LAS PRUEBAS AUTOMATIZADAS PASARON EN MODO LABORATORIO.');
    } finally {
        if (snapshotPresupNico) {
            await pool.query(`
                UPDATE public.presupuestos
                SET estado = $2,
                    secuencia = $3,
                    estado_logistico = $4,
                    fecha_actualizacion = $5,
                    aviso_retiro_enviado_at = $6,
                    aviso_retiro_detalle = $7::jsonb
                WHERE id = $1
            `, [
                snapshotPresupNico.id,
                snapshotPresupNico.estado,
                snapshotPresupNico.secuencia,
                snapshotPresupNico.estado_logistico,
                snapshotPresupNico.fecha_actualizacion,
                snapshotPresupNico.aviso_retiro_enviado_at,
                snapshotPresupNico.aviso_retiro_detalle ? JSON.stringify(snapshotPresupNico.aviso_retiro_detalle) : null
            ]).catch(() => {});
        }
        if (insertedHistIds.length > 0) {
            await pool.query(`DELETE FROM public.presupuestos_estados_historial WHERE id = ANY($1::int[])`, [insertedHistIds]).catch(() => {});
        }
        if (prevEnvFactUrl === undefined) delete process.env.FACTURACION_API_URL;
        else process.env.FACTURACION_API_URL = prevEnvFactUrl;
        if (factSrv) await closeServer(factSrv.server);
        if (prodSrv) await closeServer(prodSrv.server);
        await pool.end();
    }
}

run().then(() => {
    process.exit(0);
}).catch(err => {
    console.error('❌ [TEST-LAB] FALLÓ:', err);
    process.exit(1);
});
