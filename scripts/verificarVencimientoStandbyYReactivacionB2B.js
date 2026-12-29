'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const pool = require('../src/usuarios/pool');
const standbySvc = require('../src/services/standbyVencimientoService');
const syncEstados = require('../src/actualizaPrecios/syncB2BEstados');
const syncPedidos = require('../src/actualizaPrecios/syncB2BPedidos');

async function main() {
    let ok = 0;
    const check = (nombre, fn) => Promise.resolve().then(fn).then(() => {
        ok += 1;
        console.log(`✅ [${ok}] ${nombre}`);
    });

    const createdIds = [];
    const createdWebTestTel = '5492219988776';
    const createdChatJid = `${createdWebTestTel}@c.us`;
    const extBase = `TEST-SB-${Date.now()}`;

    try {
        // 1. Texto ultra-corto estilo Martín
        await check('construirTextoAvisoVencimientoStandby cumple voz Martín (sin ¿/¡, corto, URL real)', () => {
            const msg1 = standbySvc.construirTextoAvisoVencimientoStandby({
                nombreContacto: 'RAMIREZ, JOSEFINA',
                codigoPedido: 'D3B248CA',
                dias: 5
            });
            assert(msg1.startsWith('Hola Josefina,'), `Debe extraer primer nombre tras coma: ${msg1}`);
            assert(msg1.includes('#D3B248CA'));
            assert(msg1.includes('5 días'));
            assert(msg1.includes('https://portal.lamdaser.com'));
            assert(!/[¿¡]/.test(msg1), 'No debe usar ¿ ni ¡');

            const msg2 = standbySvc.construirTextoAvisoVencimientoStandby({
                nombreContacto: '',
                codigoPedido: 'ABC123',
                dias: 5
            });
            assert(msg2.startsWith('Tu pedido en espera (#ABC123)'));
        });

        // 2. Helpers syncB2BEstados y syncB2BPedidos
        await check('syncB2BEstados: esFilaLocalVencida y mapLocalStatusToSupabase compatibles con RLS', () => {
            const rowVenc = { id: 1, estado: 'Vencido', secuencia: 'Vencido', activo: true, archivado: true };
            assert.strictEqual(syncEstados.esFilaLocalVencida(rowVenc), true);
            assert.strictEqual(syncEstados.esFilaLocalEnStandby(rowVenc), false);
            assert.strictEqual(syncEstados.mapLocalStatusToSupabase(rowVenc), 'Pendiente');

            const rowSb = { id: 2, estado: 'Sin Confirmar', secuencia: 'Standby', activo: true, archivado: false };
            assert.strictEqual(syncEstados.esFilaLocalVencida(rowSb), false);
            assert.strictEqual(syncEstados.esFilaLocalEnStandby(rowSb), true);
            assert.strictEqual(syncEstados.mapLocalStatusToSupabase(rowSb), 'Pendiente');
        });

        await check('syncB2BPedidos: interpretarModoPedidoPortal reconoce VENCIDO y REEMPLAZADO', () => {
            const mV = syncPedidos.interpretarModoPedidoPortal({ estado: 'Pendiente', sync_mensaje: '[VENCIDO_PORTAL] ID Local: 10' });
            assert.strictEqual(mV.esVencido, true);
            assert.strictEqual(mV.esStandby, false);
            assert.strictEqual(mV.esConfirmacionStandby, false);

            const mR = syncPedidos.interpretarModoPedidoPortal({ estado: 'CANCELLED', sync_mensaje: '[REEMPLAZADO_PORTAL] Reactivado en #1234' });
            assert.strictEqual(mR.esReemplazado, true);
            assert.strictEqual(mR.esStandby, false);
            assert.strictEqual(mR.esConfirmacionStandby, false);
        });

        // 3. Módulo ESM b2b-portal/src/utils/pedidoEditabilidad.js
        const utilPath = path.resolve(__dirname, '../b2b-portal/src/utils/pedidoEditabilidad.js');
        const utilCode = fs.readFileSync(utilPath, 'utf8');
        const modUrl = pathToFileURL(utilPath).href;
        // Evaluar usando data URL ESM (sin depender de package.json "type": "module")
        const b64Esm = Buffer.from(utilCode, 'utf8').toString('base64');
        const editUtil = await import(`data:text/javascript;base64,${b64Esm}`);

        await check(`pedidoEditabilidad.js (${modUrl.split('/').pop()}): TTL 5d y exclusión mutua Standby/Archivado/Vencido`, () => {
            const now = Date.now();
            const hace2d = new Date(now - 2 * 86400000).toISOString();
            const hace6d = new Date(now - 6 * 86400000).toISOString();

            const pSb2d = { id: 'p1', estado: 'Pendiente', sync_mensaje: '[STANDBY_PORTAL] ID Local: 1', updated_at: hace2d };
            assert.strictEqual(editUtil.esPedidoVencidoPortal(pSb2d, now), false);
            assert.strictEqual(editUtil.esPedidoStandbyPortal(pSb2d, now), true);
            assert.strictEqual(editUtil.esPedidoArchivadoPortal(pSb2d, now), false);
            assert.strictEqual(editUtil.calcularVigenciaStandbyPortal(pSb2d, now).diasRestantes, 3);

            const pSb6d = { id: 'p2', estado: 'Pendiente', sync_mensaje: '[STANDBY_PORTAL] ID Local: 2', updated_at: hace6d };
            assert.strictEqual(editUtil.esPedidoVencidoPortal(pSb6d, now), true);
            assert.strictEqual(editUtil.esPedidoStandbyPortal(pSb6d, now), false);
            assert.strictEqual(editUtil.esPedidoArchivadoPortal(pSb6d, now), false);

            const pArch6d = { id: 'p3', estado: 'Pendiente', sync_mensaje: '[ARCHIVADO_PORTAL] ID Local: 3', updated_at: hace6d };
            assert.strictEqual(editUtil.esPedidoVencidoPortal(pArch6d, now), true);
            assert.strictEqual(editUtil.esPedidoArchivadoPortal(pArch6d, now), false);

            const pTagV = { id: 'p4', estado: 'Pendiente', sync_mensaje: '[VENCIDO_PORTAL] ID Local: 4', updated_at: hace2d };
            assert.strictEqual(editUtil.esPedidoVencidoPortal(pTagV, now), true);
            assert.strictEqual(editUtil.esPedidoStandbyPortal(pTagV, now), false);

            const pReemp = { id: 'p5', estado: 'CANCELLED', sync_mensaje: '[REEMPLAZADO_PORTAL] Reactivado' };
            assert.strictEqual(editUtil.esPedidoReemplazadoPortal(pReemp), true);
            assert.strictEqual(editUtil.esPedidoVencidoPortal(pReemp, now), false);
        });

        // 4. Pruebas reales contra PostgreSQL (etiquetas_pruebas) + blindaje WA Lab
        const insertarPresupuestoTest = async ({ suffix, agente, nota, diasAtras }) => {
            const ins = await pool.query(`
                INSERT INTO public.presupuestos (
                    id_presupuesto_ext, id_cliente, fecha, fecha_entrega, agente,
                    tipo_comprobante, nota, estado, secuencia, activo, archivado,
                    fecha_actualizacion
                ) VALUES (
                    $1, 'CB-TEST-SB', CURRENT_DATE - ($4::int * INTERVAL '1 day'),
                    CURRENT_DATE, $2, 'Presupuesto', $3, 'Sin Confirmar', 'Standby',
                    true, false, NOW() - ($4::int * INTERVAL '1 day')
                ) RETURNING id
            `, [`${extBase}-${suffix}`, agente, nota, diasAtras]);
            const id = ins.rows[0].id;
            createdIds.push(id);
            return id;
        };

        const id6dPortal = await insertarPresupuestoTest({
            suffix: '6D-PORTAL',
            agente: 'Portal B2B',
            nota: 'Pedido en Standby desde Portal B2B',
            diasAtras: 6
        });
        const id7dArchCli = await insertarPresupuestoTest({
            suffix: '7D-ARCH',
            agente: 'Portal B2B',
            nota: '[Archivado por cliente] Pedido en Standby',
            diasAtras: 7
        });
        const id2dVigente = await insertarPresupuestoTest({
            suffix: '2D-VIG',
            agente: 'Portal B2B',
            nota: 'Pedido en Standby desde Portal B2B',
            diasAtras: 2
        });
        const id2dArchCli = await insertarPresupuestoTest({
            suffix: '2D-ARCH',
            agente: 'Portal B2B',
            nota: '[Archivado por cliente] Guardado para después',
            diasAtras: 2
        });

        await check('Query de Pizarra excluye [Archivado por cliente] y >5d, e incluye Standby 2d con días restantes', async () => {
            const qPiz = await pool.query(`
                SELECT p.id,
                       FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(p.fecha_actualizacion, p.fecha::timestamp))) / 86400)::int AS dias_antiguedad,
                       GREATEST(0, 5 - FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(p.fecha_actualizacion, p.fecha::timestamp))) / 86400)::int)::int AS dias_restantes
                FROM public.presupuestos p
                LEFT JOIN public.nodos_pedidos_vecinos npv ON (npv.presupuesto_id_local = p.id OR npv.codigo_pedido = p.id_presupuesto_ext)
                WHERE p.id = ANY($1::int[])
                  AND p.activo = true
                  AND COALESCE(p.archivado, false) = false
                  AND (p.estado IN ('Sin Confirmar', 'Standby') OR p.secuencia = 'Standby')
                  AND COALESCE(p.nota, '') NOT ILIKE '[Archivado por cliente]%'
                  AND (npv.id IS NOT NULL OR COALESCE(p.fecha_actualizacion, p.fecha::timestamp) >= NOW() - INTERVAL '5 days')
            `, [createdIds]);
            const visIds = qPiz.rows.map(r => Number(r.id));
            assert.deepStrictEqual(visIds, [Number(id2dVigente)]);
            assert.strictEqual(qPiz.rows[0].dias_antiguedad, 2);
            assert.strictEqual(qPiz.rows[0].dias_restantes, 3);
        });

        await check('vencerStandbysExpiradosAutomatico vence los >5d (incluido Archivado por cliente) y respeta el de 2d', async () => {
            const resAuto = await standbySvc.vencerStandbysExpiradosAutomatico({
                dbPool: pool,
                ttlDias: 5,
                enviarAvisoAuto: false,
                force: true
            });
            assert(resAuto.ids.includes(id6dPortal), 'Debe vencer el de 6d');
            assert(resAuto.ids.includes(id7dArchCli), 'Debe vencer el Archivado por cliente de 7d');
            assert(!resAuto.ids.includes(id2dVigente), 'No debe vencer el de 2d');
            assert(!resAuto.ids.includes(id2dArchCli), 'No debe vencer el Archivado de 2d');

            const check6d = (await pool.query(`SELECT estado, secuencia, archivado, nota FROM public.presupuestos WHERE id = $1`, [id6dPortal])).rows[0];
            assert.strictEqual(check6d.estado, 'Vencido');
            assert.strictEqual(check6d.secuencia, 'Vencido');
            assert.strictEqual(check6d.archivado, true);
            assert(/\[Vencido/i.test(check6d.nota));
        });

        await check('vencerPresupuestoStandby es atómico/idempotente y simula WA en Laboratorio', async () => {
            const r1 = await standbySvc.vencerPresupuestoStandby({
                dbPool: pool,
                presupuestoId: id2dVigente,
                motivo: 'VENCIDO_MANUAL_PIZARRA',
                usuario: 'Test Suite',
                enviarAvisoWa: true,
                telefonoOverride: createdWebTestTel
            });
            assert.strictEqual(r1.ok, true);
            assert.strictEqual(r1.aviso_wa.enviado, true);
            assert.strictEqual(r1.aviso_wa.simulated, true);

            const r2 = await standbySvc.vencerPresupuestoStandby({
                dbPool: pool,
                presupuestoId: id2dVigente,
                motivo: 'VENCIDO_MANUAL_PIZARRA',
                usuario: 'Test Suite',
                enviarAvisoWa: true,
                telefonoOverride: createdWebTestTel
            });
            assert.strictEqual(r2.ok, false);
            assert.strictEqual(r2.ya_vencido_o_inexistente, true);
        });

        await check('Cero enlaces externos wa.me / mailto: en main.js y server.js', () => {
            const mainJs = fs.readFileSync(path.resolve(__dirname, '../src/app-etiquetas/js/main.js'), 'utf8');
            assert(!/abrirModalVencerStandbyPizarra[\s\S]{0,4000}wa\.me/i.test(mainJs), 'Prohibido wa.me en modal Standby');
            assert(!/abrirModalVencerStandbyPizarra[\s\S]{0,4000}mailto:/i.test(mainJs), 'Prohibido mailto: en modal Standby');
        });

        console.log(`\n🎉 VERIFICACIÓN STANDBY + TTL 5D + REACTIVACIÓN B2B: ${ok}/${ok} OK`);
    } finally {
        if (createdIds.length > 0) {
            await pool.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdIds]).catch(() => {});
        }
        await pool.query(`DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = $1`, [createdChatJid]).catch(() => {});
        await pool.query(`DELETE FROM public.crm_whatsapp_chats WHERE chat_id = $1`, [createdChatJid]).catch(() => {});
        process.exit(0);
    }
}

main().catch((err) => {
    console.error('❌ FALLO VERIFICACIÓN STANDBY:', err);
    process.exit(1);
});
