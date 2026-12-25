#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral E2E: Pase Directo Nominal / Calle, Reconciliación por CUIT,
 * Candado Alta Diferida (Modo B + Reparto Final) y Formalización en 1 Clic.
 * Exclusivo para Laboratorio (etiquetas_pruebas). Cubre P1..P5 y limpia sus datos.
 */

require('dotenv').config();
const assert = require('assert');
const sharp = require('sharp');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const { crearTokenAcceso, validarTokenAcceso } = require('../src/logistica/services/poolAuthService');
const PoolModo = require('../src/logistica/services/poolModoService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const PoolPubCtrl = require('../src/logistica/controllers/poolPublicoController');

function assertLabOnly() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' || flagLab !== 'true') {
        throw new Error(`BLOQUEADO: Solo Laboratorio. DB_NAME=${dbName}, LAMDA_MODO_LABORATORIO=${flagLab}`);
    }
}

function makeMockReqRes({ params = {}, query = {}, body = {}, headers = {} } = {}) {
    let statusCode = 200;
    let payload = null;
    const req = { params, query, body, headers: { 'user-agent': 'E2E-PaseTest', ...headers }, ip: '127.0.0.1' };
    const res = {
        status(code) { statusCode = code; return this; },
        json(data) { payload = data; return this; },
        get statusCode() { return statusCode; },
        get payload() { return payload; }
    };
    return { req, res };
}

function generarCuitValido(prefijo = '30', cuerpo8 = '79988776') {
    const base10 = `${prefijo}${cuerpo8}`;
    const w = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    const sum = base10.split('').reduce((acc, ch, i) => acc + Number(ch) * w[i], 0);
    const mod = 11 - (sum % 11);
    const dv = mod === 11 ? 0 : (mod === 10 ? 9 : mod);
    return `${base10}${dv}`;
}

async function run() {
    assertLabOnly();
    await asegurarEsquemaPoolMayorista(pool, { force: true });

    const client = await pool.connect();
    const cfgInicial = await PoolModo.obtenerConfiguracionModoPool(client);
    const createdCampIds = [];
    const createdProdIds = [];
    const createdClienteIds = [];
    const createdProspectoIds = [];
    const createdFacturaIds = [];
    const createdLomasIds = [];
    const prevPilMap = new Map();

    try {
        console.log('\n🔬 [TEST-POOL-PASE] Iniciando suite E2E P1..P5 en etiquetas_pruebas...');

        // Buscar 2 clientes reales de bunker_clientes con CUIT válido
        const cliRows = await client.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
             ORDER BY id ASC
             LIMIT 2`
        );
        assert.ok(cliRows.rows.length >= 2, 'Se requieren al menos 2 clientes B2B reales con CUIT válido.');
        const cliNominal = cliRows.rows[0];
        const cliCruce = cliRows.rows[1];

        for (const cid of [cliNominal.id, cliCruce.id]) {
            const p = await client.query(`SELECT habilitado, origen, nota FROM public.pool_clientes_piloto WHERE bunker_cliente_id = $1`, [cid]);
            prevPilMap.set(Number(cid), p.rows[0] || null);
        }

        // Asegurar que cliNominal NO esté en piloto inicialmente para probar auto-habilitación
        await client.query(`DELETE FROM public.pool_clientes_piloto WHERE bunker_cliente_id = $1`, [cliNominal.id]);

        const cuitProd = generarCuitValido('30', '71995544');
        const prod = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-PASETEST',
            razon_social: 'PASE TEST S.A.S.',
            nombre_marca: 'Pase Test',
            cuit: cuitProd,
            condicion_iva: 'Responsable Inscripto',
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            banco_nombre: 'Banco Test',
            cbu: '3860001003000099554400',
            alias_bancario: 'PASE.TEST.POOL',
            titular_cuenta: 'PASE TEST S.A.S.'
        });
        createdProdIds.push(prod.id);
        await PoolV2.actualizarAcuerdoMarcoProductor(client, prod.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            porcentaje_sena_default: 50
        });

        await PoolModo.actualizarModoOperacionPool(client, { modoOperacion: 'PILOTO_CONTROLADO', usuarioNombre: 'Suite Pase' });

        const camp = await PoolV2.crearBorradorViajeProductor(client, prod.id, {
            titulo_comercial: 'Nuez Pecán Pase Calle Test',
            producto_nombre: 'Nuez Pecán Pase Calle',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 20,
            porcentaje_sena: 50,
            alicuota_iva_producto: 10.5,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO'
        });
        createdCampIds.push(camp.id);
        const campSlug = `pool-pasetest-${camp.id}`;
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [
            camp.id, `POOL-PASETEST-${camp.id}`, campSlug
        ]);

        const imgBuf = await sharp({
            create: { width: 200, height: 150, channels: 3, background: { r: 90, g: 60, b: 30 } }
        }).webp().toBuffer();
        await guardarPngOWeBpBufferEnPool({
            db: client, buffer: imgBuf, nombreOriginal: 'lote-pase-test.webp',
            categoria: 'FOTO_LOTE', campanaId: camp.id, actorTipo: 'LAMDA_ADMIN', actorLabel: 'Suite Pase'
        });

        await PoolOla1.guardarTramosFleteCampana(client, camp.id, [{
            orden_tramo: 1, nombre_tramo: 'Origen -> La Plata', modalidad_operativa: 'EXPRESO_TERCERO',
            nombre_transporte: 'Expreso Test', origen_texto: 'Gualeguaychú', destino_texto: 'La Plata',
            contratante_pagador: 'LAMDA_CON_RECUPERO', monto_neto: 50000, alicuota_iva: 21, seguro_valor_declarado_neto: 0
        }], { id: 1, usuario: 'Suite Pase' });

        await PoolOla1.guardarConfiguracionEconomicaOla1(client, camp.id, {
            visibilidad_campana: 'SOLO_PILOTO',
            modo_facturacion_pool: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            precio_prod_anticipado_neto: 150000,
            alicuota_iva_producto: 10.5,
            comision_porcentaje: 8
        }, { id: 1, usuario: 'Suite Pase' });
        await PoolSvc.publicarYCongelarCampana(client, camp.id, { id: 1, usuario: 'Suite Pase' });

        // ------------------------------------------------------------------
        // P1: Candado PILOTO_CONTROLADO / SOLO_PILOTO ante falta o invalidez de ?inv=
        // ------------------------------------------------------------------
        const tokCalle = await crearTokenAcceso(client, {
            rol: 'PROSPECTO_INVITACION',
            campanaId: camp.id,
            slug: campSlug,
            destinatarioLabel: 'Mostrador Test'
        });

        const tNoInv = makeMockReqRes({ params: { slug: campSlug }, query: {} });
        await PoolPubCtrl.obtenerCampanaProspectoPublico(tNoInv.req, tNoInv.res);
        assert.strictEqual(tNoInv.res.statusCode, 403, 'P1: sin ?inv= debe responder 403 en SOLO_PILOTO');
        assert.strictEqual(tNoInv.res.payload?.code, 'POOL_MODO_PROXIMAMENTE', 'P1: código esperado sin ?inv=');

        const tBadInv = makeMockReqRes({ params: { slug: campSlug }, query: { inv: 'token_falso_invalido_1234567890' } });
        await PoolPubCtrl.obtenerCampanaProspectoPublico(tBadInv.req, tBadInv.res);
        assert.strictEqual(tBadInv.res.statusCode, 403, 'P1: ?inv= inválido debe responder 403 (bug corregido)');

        const tOkInv = makeMockReqRes({ params: { slug: campSlug }, query: { inv: tokCalle.token } });
        await PoolPubCtrl.obtenerCampanaProspectoPublico(tOkInv.req, tOkInv.res);
        assert.strictEqual(tOkInv.res.statusCode, 200, 'P1: ?inv= válido responde 200');
        assert.strictEqual(tOkInv.res.payload?.data?.requiere_otp_whatsapp, false, 'P1: con ?inv= válido no pide OTP');
        console.log('✅ P1 PASS: Candado PILOTO_CONTROLADO bloquea sin ?inv= o con ?inv= falso y libera con token válido.');

        // ------------------------------------------------------------------
        // P2: Pase Nominal Cliente Histórico (sin login, sin OTP, 0 prospectos nuevos, auto-piloto)
        // ------------------------------------------------------------------
        const prosCountBeforeP2 = (await client.query(`SELECT COUNT(*)::int AS c FROM public.bunker_prospectos`)).rows[0].c;
        const tokNominal = await crearTokenAcceso(client, {
            rol: 'PROSPECTO_INVITACION',
            campanaId: camp.id,
            bunkerClienteId: cliNominal.id,
            slug: campSlug,
            destinatarioLabel: cliNominal.cliente_nombre
        });
        const tNomGet = makeMockReqRes({ params: { slug: campSlug }, query: { inv: tokNominal.token } });
        await PoolPubCtrl.obtenerCampanaProspectoPublico(tNomGet.req, tNomGet.res);
        assert.strictEqual(tNomGet.res.statusCode, 200, 'P2: GET nominal responde 200');
        assert.strictEqual(tNomGet.res.payload?.data?.invitacion?.es_pase_nominal_cliente, true, 'P2: flag nominal true');
        assert.strictEqual(Number(tNomGet.res.payload?.data?.invitacion?.bunker_cliente_id), Number(cliNominal.id), 'P2: precarga bunker_cliente_id');

        const tNomRes = makeMockReqRes({
            params: { slug: campSlug },
            body: {
                inv_token: tokNominal.token,
                cantidad_cajas: 2,
                modalidad_pago: 'RESERVA_CON_SENA',
                entrega_direccion: tNomGet.res.payload?.data?.invitacion?.entrega_direccion || 'Calle 48 N 730'
            }
        });
        await PoolPubCtrl.reservarComoProspecto(tNomRes.req, tNomRes.res);
        assert.strictEqual(tNomRes.res.statusCode, 201, `P2: reserva nominal 1 toque debe ser 201 (${JSON.stringify(tNomRes.res.payload)})`);
        const ordNom = tNomRes.res.payload.data.orden;
        assert.strictEqual(ordNom.tipo_comprador, 'CLIENTE_B2B', 'P2: orden nominal grabada como CLIENTE_B2B');
        assert.strictEqual(Number(ordNom.bunker_cliente_id), Number(cliNominal.id), 'P2: orden vinculada a bunker_cliente_id real');
        const prosCountAfterP2 = (await client.query(`SELECT COUNT(*)::int AS c FROM public.bunker_prospectos`)).rows[0].c;
        assert.strictEqual(prosCountAfterP2, prosCountBeforeP2, 'P2: 0 filas duplicadas en bunker_prospectos');
        const pilNom = await PoolModo.esClientePilotoHabilitado(client, cliNominal.id);
        assert.strictEqual(pilNom, true, 'P2: auto-habilitado en pool_clientes_piloto');
        console.log('✅ P2 PASS: Pase Nominal reserva directo como CLIENTE_B2B sin duplicar prospecto y auto-habilita piloto.');

        // ------------------------------------------------------------------
        // P3: Pase de Calle + reconciliación silenciosa por CUIT existente
        // ------------------------------------------------------------------
        const cuitCruceClean = String(cliCruce.cuit_cuil).replace(/\D/g, '');
        const tCruceRes = makeMockReqRes({
            params: { slug: campSlug },
            body: {
                inv_token: tokCalle.token,
                comprador_cuit: cuitCruceClean,
                comprador_razon_social: cliCruce.razon_social || cliCruce.cliente_nombre,
                contacto_nombre: 'Titular Cruce',
                contacto_whatsapp: '2215551122',
                entrega_direccion: 'Calle 12 N 450, La Plata',
                cantidad_cajas: 2,
                modalidad_pago: 'RESERVA_CON_SENA'
            }
        });
        await PoolPubCtrl.reservarComoProspecto(tCruceRes.req, tCruceRes.res);
        assert.strictEqual(tCruceRes.res.statusCode, 201, `P3: reserva calle c/ CUIT existente 201 (${JSON.stringify(tCruceRes.res.payload)})`);
        const ordCruce = tCruceRes.res.payload.data.orden;
        assert.strictEqual(ordCruce.tipo_comprador, 'CLIENTE_B2B', 'P3: reconciliado silenciosamente a CLIENTE_B2B');
        assert.strictEqual(Number(ordCruce.bunker_cliente_id), Number(cliCruce.id), 'P3: bunker_cliente_id real');
        const prosCountAfterP3 = (await client.query(`SELECT COUNT(*)::int AS c FROM public.bunker_prospectos`)).rows[0].c;
        assert.strictEqual(prosCountAfterP3, prosCountBeforeP2, 'P3: 0 duplicados en bunker_prospectos');
        console.log('✅ P3 PASS: Pase de Calle reconcilia silenciosamente por CUIT hacia bunker_clientes existente.');

        // ------------------------------------------------------------------
        // P4: Comercio Nuevo -> columnas fiscales + candado Alta Diferida (Modo B + Reparto)
        // ------------------------------------------------------------------
        const cuitNuevo = generarCuitValido('30', '78844221');
        // Asegurar que no exista previamente
        assert.strictEqual(
            (await client.query(`SELECT id FROM public.bunker_clientes WHERE regexp_replace(COALESCE(cuit_cuil,''),'[^0-9]','','g') = $1`, [cuitNuevo])).rowCount,
            0, 'P4: CUIT nuevo de prueba no debe existir previamente'
        );

        const tNewRes = makeMockReqRes({
            params: { slug: campSlug },
            body: {
                inv_token: tokCalle.token,
                comprador_cuit: cuitNuevo,
                comprador_razon_social: 'DIETETICA NUEVA CALLE S.R.L.',
                comprador_nombre_fantasia: 'Dietética Nueva Calle',
                comprador_condicion_iva: 'Responsable Inscripto',
                contacto_nombre: 'Carla Calle',
                contacto_whatsapp: '2215559988',
                entrega_direccion: 'Av 13 N 1234, La Plata',
                cantidad_cajas: 2,
                modalidad_pago: 'RESERVA_CON_SENA'
            }
        });
        await PoolPubCtrl.reservarComoProspecto(tNewRes.req, tNewRes.res);
        assert.strictEqual(tNewRes.res.statusCode, 201, `P4: reserva comercio nuevo 201 (${JSON.stringify(tNewRes.res.payload)})`);
        const ordNuevo = tNewRes.res.payload.data.orden;
        assert.strictEqual(ordNuevo.bunker_cliente_id, null, 'P4: comercio nuevo nace con bunker_cliente_id NULL');
        assert.ok(ordNuevo.prospecto_id, 'P4: prospecto_id creado');
        createdProspectoIds.push(Number(ordNuevo.prospecto_id));

        const prRow = (await client.query(`SELECT cuit_cuil, razon_social, condicion_iva FROM public.bunker_prospectos WHERE id = $1`, [ordNuevo.prospecto_id])).rows[0];
        assert.strictEqual(prRow.cuit_cuil, cuitNuevo, 'P4: cuit_cuil persistido en columna formal');
        assert.strictEqual(prRow.razon_social, 'DIETETICA NUEVA CALLE S.R.L.', 'P4: razon_social persistida en columna formal');
        assert.strictEqual(prRow.condicion_iva, 'Responsable Inscripto', 'P4: condicion_iva persistida en columna formal');

        // Candado 1: Factura Modo B bloqueada sin Alta Búnker
        let blockModoB = false;
        try {
            await PoolOla1.generarBorradorFacturaModoBComprador(client, ordNuevo.id, { id: 1, usuario: 'Suite Pase' });
        } catch (err) {
            if (err.statusCode === 409 && err.code === 'ALTA_BUNKER_PENDIENTE') blockModoB = true;
        }
        assert.strictEqual(blockModoB, true, 'P4: Factura Modo B bloqueada con 409 ALTA_BUNKER_PENDIENTE');

        // Liberar pago + recibir + QC para probar candado 2 (Reparto Final)
        await PoolSvc.liberarOrdenAsistidoPorLamda(client, ordNuevo.id, { motivo: 'Pago verificado test P4' }, { id: 1, usuario: 'Suite Pase' });
        await PoolSvc.registrarRecepcionDeposito(client, camp.id, { cajasRecibidas: 6, montoFleteRealFinal: 50000 }, { id: 1, usuario: 'Galpón Test' });
        await PoolSvc.registrarQcParcialOrden(client, ordNuevo.id, [
            { numero_caja_en_orden: 1, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 2, estado_qc: 'APROBADA' }
        ], { id: 1, usuario: 'QC Test' });

        let blockEntrega = false;
        try {
            await PoolSvc.confirmarEntregaLocalMvp(client, ordNuevo.id, { cajasAEntregar: 2, receptorNombre: 'Carla' }, { id: 1, usuario: 'Chofer Test' });
        } catch (err) {
            if (err.statusCode === 409 && err.code === 'ALTA_BUNKER_PENDIENTE') blockEntrega = true;
        }
        assert.strictEqual(blockEntrega, true, 'P4: Entrega final bloqueada con 409 ALTA_BUNKER_PENDIENTE');
        console.log('✅ P4 PASS: Comercio nuevo guarda columnas fiscales formales y candados bloquean Modo B + Reparto.');

        // ------------------------------------------------------------------
        // P5: Formalización en 1 Clic + Desbloqueo de Modo B y Reparto Final
        // ------------------------------------------------------------------
        const formRes = await PoolOla1.formalizarCompradorOrdenEnBunker(client, ordNuevo.id, {
            listaPrecioId: 5,
            usuario: { id: 1, usuario: 'Suite Pase' }
        });
        assert.strictEqual(formRes.accion, 'CREADO_NUEVO', 'P5: creó nuevo cliente Búnker');
        assert.ok(formRes.cliente?.id, 'P5: cliente.id válido');
        createdClienteIds.push(Number(formRes.cliente.id));
        if (formRes.cliente.lomas_soft_id) createdLomasIds.push(Number(formRes.cliente.lomas_soft_id));

        const ordUpd = (await client.query(`SELECT bunker_cliente_id, tipo_comprador FROM public.pool_ordenes WHERE id = $1`, [ordNuevo.id])).rows[0];
        assert.strictEqual(Number(ordUpd.bunker_cliente_id), Number(formRes.cliente.id), 'P5: orden retro-vinculada');
        assert.strictEqual(ordUpd.tipo_comprador, 'CLIENTE_B2B', 'P5: tipo_comprador promovido a CLIENTE_B2B');

        const fModoB = await PoolOla1.generarBorradorFacturaModoBComprador(client, ordNuevo.id, { id: 1, usuario: 'Suite Pase' });
        assert.ok(fModoB?.factura?.id, 'P5: borrador factura Modo B emitido');
        createdFacturaIds.push(Number(fModoB.factura.id));

        const entOk = await PoolSvc.confirmarEntregaLocalMvp(client, ordNuevo.id, { cajasAEntregar: 2, receptorNombre: 'Carla' }, { id: 1, usuario: 'Chofer Test' });
        assert.strictEqual((entOk.orden || entOk).estado, 'ENTREGADA', 'P5: entrega final desbloqueada y completada');
        console.log('✅ P5 PASS: Formalización en 1 clic retro-vincula orden, desbloquea Factura Modo B (HOMO) y Reparto Final.');

        console.log('\n🎉 SUITE E2E PASE CALLE & ALTA DIFERIDA: 100% VERIFICADA EN LABORATORIO.\n');
    } finally {
        try {
            await client.query('BEGIN');
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            if (createdCampIds.length > 0) {
                await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_vistas_campana WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
                await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [createdCampIds]);
            }
            if (createdFacturaIds.length > 0) {
                await client.query(`DELETE FROM public.factura_factura_items WHERE factura_id = ANY($1::bigint[])`, [createdFacturaIds]);
                await client.query(`DELETE FROM public.factura_facturas WHERE id = ANY($1::bigint[])`, [createdFacturaIds]);
            }
            if (createdProdIds.length > 0) {
                await client.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [createdProdIds]);
            }
            if (createdProspectoIds.length > 0) {
                await client.query(`DELETE FROM public.bunker_prospectos WHERE id = ANY($1::integer[])`, [createdProspectoIds]);
            }
            if (createdClienteIds.length > 0) {
                await client.query(`DELETE FROM public.pool_clientes_piloto WHERE bunker_cliente_id = ANY($1::integer[])`, [createdClienteIds]);
                await client.query(`DELETE FROM public.clientes_domicilios WHERE bunker_cliente_id = ANY($1::integer[])`, [createdClienteIds]);
                await client.query(`DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = ANY($1::integer[])`, [createdClienteIds]);
                await client.query(`DELETE FROM public.bunker_clientes WHERE id = ANY($1::integer[])`, [createdClienteIds]);
            }
            if (createdLomasIds.length > 0) {
                await client.query(`DELETE FROM public.clientes WHERE cliente_id = ANY($1::integer[])`, [createdLomasIds]);
            }
            // Restaurar estado piloto previo
            for (const [cid, prev] of prevPilMap.entries()) {
                if (prev) {
                    await client.query(
                        `INSERT INTO public.pool_clientes_piloto (bunker_cliente_id, codigo_bunker_cliente, habilitado, origen, nota)
                         SELECT id, codigo_bunker_cliente, $2, $3, $4 FROM public.bunker_clientes WHERE id = $1
                         ON CONFLICT (bunker_cliente_id) DO UPDATE SET habilitado = EXCLUDED.habilitado, origen = EXCLUDED.origen, nota = EXCLUDED.nota`,
                        [cid, prev.habilitado, prev.origen, prev.nota]
                    );
                } else {
                    await client.query(`DELETE FROM public.pool_clientes_piloto WHERE bunker_cliente_id = $1`, [cid]);
                }
            }
            await client.query(
                `UPDATE public.pool_configuracion SET modo_operacion = $1, updated_at = NOW() WHERE id = 1`,
                [cfgInicial.modo_operacion]
            );
            await client.query('COMMIT');
        } catch (cleanupErr) {
            await client.query('ROLLBACK').catch(() => {});
            console.warn('⚠️ Error limpiando datos de test Pase Calle:', cleanupErr.message);
        }
        client.release();
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ FALLO EN VERIFICACIÓN PASE CALLE:', err);
    process.exit(1);
});
