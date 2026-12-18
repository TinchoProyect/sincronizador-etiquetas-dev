#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral End-to-End de Pool Mayorista B2B V2 en Laboratorio (etiquetas_pruebas).
 * Cubre T1..T7 del plan sin tocar Producción ni Supabase Compras remoto.
 */

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { guardarArchivoPool, obtenerArchivoPoolPorUid } = require('../src/logistica/services/poolMediaStorageService');
const { derivarRemanenteAComprasLamda } = require('../src/logistica/services/poolProveedoresBridgeService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');

function assertLabOnly() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' || flagLab !== 'true') {
        throw new Error(`BLOQUEADO: Solo Laboratorio. DB_NAME=${dbName}, LAMDA_MODO_LABORATORIO=${flagLab}`);
    }
}

function buildDemoWavBuffer() {
    const sampleRate = 8000;
    const dataSize = 8000;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVEfmt ', 8);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate, 28);
    buf.writeUInt16LE(1, 32);
    buf.writeUInt16LE(8, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    return buf;
}

async function run() {
    assertLabOnly();
    await asegurarEsquemaPoolMayorista(pool, { force: true });

    const createdCampIds = [];
    const client = await pool.connect();

    try {
        console.log('\n🔬 [TEST-POOL-V2] Iniciando suite integral T1..T7 en etiquetas_pruebas...');

        // T1: Cálculo de 3 escalones (% sobre mercadería neta excl. flete e IVA + piso) + Sanitización
        const calc = PoolV2.calcularEstructuraTresEscalones({
            precioProdAnticipadoNeto: 100000,
            precioProdSenaNeto: 105000,
            precioProdArriboNeto: 110000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 21,
            fleteTotalNeto: 100000,
            cupoTotalCajas: 10,
            comisionPorcentaje: 8,
            comisionMinimaPorCaja: 8500 // activa piso en Escalón 1 (8% de 100k = 8000 < 8500 -> 8500) y % en Escalón 3 (8% de 110k = 8800 > 8500 -> 8800)
        });
        assert.strictEqual(calc.flete_prorrateado_por_caja, 10000, 'T1: flete prorrateado por caja debe ser 10000');
        assert.strictEqual(calc.escalon_anticipado.comision_neta_caja, 8500, 'T1: debe aplicar piso mínimo 8500 en Anticipado');
        assert.strictEqual(calc.escalon_arribo.comision_neta_caja, 8800, 'T1: debe aplicar 8% (8800) cuando supera el piso');
        assert.strictEqual(calc.escalon_anticipado.cliente_neto_caja, 118500, 'T1: neto cliente = prod + flete + comision');
        assert.strictEqual(calc.escalon_anticipado.cliente_final_caja, 143385, 'T1: final cliente con IVA 21%');
        console.log('✅ T1 PASS: Motor de 3 escalones + comisión sin flete/IVA + piso mínimo verificado.');

        // Limpiar campañas previas del test si quedaron
        const testPrev = await client.query(`SELECT id FROM public.pool_campanas WHERE codigo LIKE 'POOL-V2TEST-%'`);
        if (testPrev.rowCount > 0) {
            const ids = testPrev.rows.map(r => Number(r.id));
            await client.query('BEGIN');
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            await client.query(`DELETE FROM public.pool_remanente_derivaciones WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_consulta_respuestas WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_consultas WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [ids]);
            await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [ids]);
            await client.query('COMMIT');
        }

        // Asegurar productor Nivel 1 para T2/T3
        const prodN1 = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-V2TEST-N1',
            razon_social: 'TEST PRODUCTOR NIVEL 1 S.R.L.',
            nombre_marca: 'Test Valle N1',
            cuit: '30719988776',
            cbu: '0110001003000011223344',
            alias_bancario: 'TEST.N1.POOL'
        });
        await PoolV2.actualizarAcuerdoMarcoProductor(client, prodN1.id, {
            nivel_confianza_cobro: 'NIVEL_1_CONTRA_GUIA',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 0
        });

        // T2: Publicación autónoma del productor + 2do pallet
        const borrador = await PoolV2.crearBorradorViajeProductor(client, prodN1.id, {
            producto_nombre: 'Nuez Chandler Test V2',
            peso_neto_caja_kg: 10,
            cupo_maximo_cajas: 10
        });
        createdCampIds.push(borrador.id);
        await client.query(`UPDATE public.pool_campanas SET codigo = $2 WHERE id = $1`, [borrador.id, `POOL-V2TEST-N1-${borrador.id}`]);

        const pubN1 = await PoolV2.publicarViajeAutonomoProductor(client, borrador.id, prodN1.id, {
            nombre_transporte_acordado: 'Expreso Test',
            flete_total_neto: 50000,
            precio_prod_anticipado_neto: 100000,
            alicuota_iva_producto: 21
        });
        assert.strictEqual(pubN1.campana.estado, 'PUBLICADA_PREVENTA', 'T2: debe publicar directamente como PUBLICADA_PREVENTA');

        const amp = await PoolV2.ampliarCupoViajeProductor(client, borrador.id, prodN1.id, {
            cantidadCajasAdicionales: 5,
            descripcionTramo: '2do pallet de prueba'
        });
        assert.strictEqual(Number(amp.campana.cupo_maximo_cajas), 15, 'T2: cupo ampliado de 10 a 15 cajas');

        const san = PoolSvc.sanitizarCampanaParaComprador(amp.campana);
        assert(!('comision_neta_por_caja' in san), 'T1/T2: NO debe exponer comisión interna al comprador');
        assert(!('flete_prorrateado_por_caja' in san), 'T1/T2: NO debe exponer flete interno al comprador');
        assert(!('precio_productor_neto_caja' in san), 'T1/T2: NO debe exponer costo productor al comprador');
        assert.strictEqual(san.escalones.length, 3, 'T2: debe exponer los 3 escalones finales');
        console.log('✅ T2 PASS: Publicación autónoma sin peaje + ampliación 2do pallet + sanitización.');

        // T3: Nivel 1 candado contra guía -> Transporte EN_TRANSITO desbloquea hito y cierra Anticipado
        const resOrdN1 = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: borrador.id,
            tipoComprador: 'PROSPECTO',
            compradorRazonSocial: 'COMERCIO TEST N1 S.A.',
            compradorCuit: '30714455662',
            contactoNombre: 'Ana',
            contactoWhatsapp: '2215551234',
            entregaDireccion: 'Calle 12 N° 800, La Plata',
            cantidadCajas: 4,
            modalidadPago: 'PAGO_ANTICIPADO_TOTAL'
        });
        assert.strictEqual(resOrdN1.orden.estado, 'ESPERANDO_CARGA_TRANSPORTE', 'T3: Nivel 1 debe nacer esperando carga');
        assert.strictEqual(resOrdN1.orden.habilitada_para_pagar, false, 'T3: Nivel 1 no habilita CBU antes de la guía');
        assert.strictEqual(resOrdN1.orden.hitos_pago[0].estado, 'BLOQUEADO_ESPERANDO_GUIA', 'T3: hito bloqueado esperando guía');

        await PoolSvc.registrarAvanceTransporte(client, borrador.id, {
            accion: 'EN_TRANSITO',
            numeroGuia: 'GUIA-N1-9988',
            patente: 'AA123BB'
        }, 'Expreso Test');

        const trackN1 = await PoolSvc.obtenerTrackingOrdenPorId(client, resOrdN1.orden.id);
        assert.strictEqual(trackN1.orden.habilitada_para_pagar, true, 'T3: al confirmar transporte EN_TRANSITO debe habilitarse el pago');
        assert.strictEqual(trackN1.hitos_pago[0].estado, 'EXIGIBLE', 'T3: hito debe pasar a EXIGIBLE al cargar guía');
        assert.strictEqual(trackN1.pago_productor.habilitado, true, 'T3: datos bancarios ahora visibles');

        // Intentar nueva compra con Anticipado una vez EN_TRANSITO -> debe rechazarse
        let bloqueoAntOk = false;
        try {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: borrador.id,
                tipoComprador: 'PROSPECTO',
                compradorRazonSocial: 'OTRO COMERCIO S.A.',
                compradorCuit: '30714455669',
                contactoNombre: 'Luis',
                contactoWhatsapp: '2215559999',
                entregaDireccion: 'Calle 50 N° 400, La Plata',
                cantidadCajas: 2,
                modalidadPago: 'PAGO_ANTICIPADO_TOTAL'
            });
        } catch (err) {
            if (err.code === 'ANTICIPADO_CERRADO') bloqueoAntOk = true;
        }
        assert.strictEqual(bloqueoAntOk, true, 'T3: Pago anticipado total debe cerrarse cuando el camión salió');

        // Pero Reserva con Seña sí entra en tránsito + 1 orden por cliente bloquea duplicado
        const resSenaRuta = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: borrador.id,
            tipoComprador: 'PROSPECTO',
            compradorRazonSocial: 'COMERCIO RUTA S.A.',
            compradorCuit: '30718889991',
            contactoNombre: 'Luis',
            contactoWhatsapp: '2215557777',
            entregaDireccion: 'Calle 13 N° 500, La Plata',
            cantidadCajas: 2,
            modalidadPago: 'RESERVA_CON_SENA'
        });
        assert.strictEqual(resSenaRuta.orden.hitos_pago.length, 2, 'T4: Reserva con Seña crea 2 hitos (SENA + SALDO_ARRIBO)');

        let dupBloqueado = false;
        try {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: borrador.id,
                tipoComprador: 'PROSPECTO',
                compradorRazonSocial: 'COMERCIO RUTA S.A.',
                compradorCuit: '30718889991',
                contactoNombre: 'Luis',
                contactoWhatsapp: '2215557777',
                entregaDireccion: 'Calle 13 N° 500, La Plata',
                cantidadCajas: 1,
                modalidadPago: 'RESERVA_PAGO_AL_ARRIBO'
            });
        } catch (err) {
            if (err.code === 'RESERVA_EXISTENTE') dupBloqueado = true;
        }
        assert.strictEqual(dupBloqueado, true, 'T4: 1 orden por cliente/CUIT por viaje');
        console.log('✅ T3/T4 PASS: Nivel 1 desbloqueo por guía + cierre Anticipado + Seña en ruta + anti-duplicado.');

        // T5: Consultas públicas con adjunto WAV + verificación de archivo en disco para HTTP 206
        const wavArch = await guardarArchivoPool({
            db: client,
            file: { buffer: buildDemoWavBuffer(), originalname: 'respuesta-audio.wav', mimetype: 'audio/wav' },
            categoria: 'CONSULTA_MEDIA_AUDIO',
            campanaId: borrador.id,
            actorTipo: 'PRODUCTOR',
            actorLabel: 'Test Valle N1',
            duracionSegundos: 1
        });
        const q = await PoolV2.crearConsultaPublica(client, {
            campanaId: borrador.id,
            autorTipo: 'PROSPECTO',
            autorAlias: 'Dietética Test',
            preguntaTexto: '¿Aceptan transferencia desde Banco Provincia?'
        });
        const respQ = await PoolV2.responderConsultaPublica(client, {
            consultaId: q.id,
            campanaId: borrador.id,
            autorTipo: 'PRODUCTOR',
            autorLabel: 'Productor Test',
            textoRespuesta: 'Sí, transferencia directa al alias.',
            mediaArchivosIds: [wavArch.id]
        });
        assert.strictEqual(respQ.respuestas[0].media.length, 1, 'T5: consulta con adjunto multimedia');
        const diskMedia = await obtenerArchivoPoolPorUid(client, wavArch.archivo_uid);
        assert.ok(diskMedia && fs.existsSync(diskMedia.absPath), 'T5: archivo audio existe físicamente para streaming 206');

        await PoolV2.moderarConsultaLamda(client, { consultaId: q.id, visiblePublico: false, motivo: 'Prueba moderación' }, { id: 1, usuario: 'Admin' });
        const qVis = await PoolV2.listarConsultasCampana(client, borrador.id, { incluirOcultas: false });
        assert.strictEqual(qVis.length, 0, 'T5: moderación oculta la consulta en la vista pública');
        console.log('✅ T5 PASS: Muro Q&A multimedia + moderación LAMDA + archivo en disco verificado.');

        // T6: Recepción galpón con sobrante + Puente Idempotente SIMULADO_LAB + Liquidación 0% sobrante
        // Recibimos 12 cajas cuando hay 4 + 2 = 6 vendidas -> sobrante = 6 cajas
        const rec = await PoolSvc.registrarRecepcionDeposito(client, borrador.id, {
            cajasRecibidas: 12,
            montoFleteRealFinal: 50000,
            observaciones: 'Recepción test 6 vendidas + 6 sobrantes'
        }, { id: 1, usuario: 'Galpón' });
        assert.strictEqual(rec.cajas_vendidas_pool, 6, 'T6: 6 cajas vendidas en Pool');
        assert.strictEqual(rec.cajas_sobrantes_detectadas, 6, 'T6: 6 cajas sobrantes detectadas');

        const der1 = await derivarRemanenteAComprasLamda(client, { campanaId: borrador.id, actorUsuarioId: 1, actorNombre: 'Tester' });
        assert.strictEqual(der1.simulacion_lab, true, 'T6: puente DEBE correr como SIMULADO_LAB en Laboratorio');
        assert.strictEqual(der1.derivacion.estado_puente, 'SIMULADO_LAB', 'T6: estado_puente = SIMULADO_LAB');

        const der2 = await derivarRemanenteAComprasLamda(client, { campanaId: borrador.id, actorUsuarioId: 1, actorNombre: 'Tester' });
        assert.strictEqual(der2.ya_derivado, true, 'T6: doble llamada idempotente retorna ya_derivado=true');
        assert.strictEqual(der2.derivacion.id, der1.derivacion.id, 'T6: idempotency_key evita duplicados');

        const liq = await PoolSvc.calcularYGuardarLiquidacion(client, borrador.id, {}, { id: 1, usuario: 'Tester' });
        assert.strictEqual(Number(liq.cajas_sobrantes_sin_comision), 6, 'T6: liquidación registra 6 cajas sobrantes con 0% comisión');
        console.log('✅ T6 PASS: Separación vendido vs sobrante + puente SIMULADO_LAB idempotente + liquidación 0% sobrante.');

        // T7: Kill-Switch Pausa / Reanuda
        await PoolV2.pausarOReanudarCampanaLamda(client, borrador.id, { pausar: true, motivo: 'Control operativo de prueba' }, { id: 1, usuario: 'Admin' });
        let pausedBlocked = false;
        try {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: borrador.id,
                tipoComprador: 'PROSPECTO',
                compradorRazonSocial: 'BLOQUEADO PAUSA S.A.',
                compradorCuit: '30719991112',
                contactoNombre: 'Sofía',
                contactoWhatsapp: '2215550000',
                entregaDireccion: 'Calle 7 N° 100, La Plata',
                cantidadCajas: 1,
                modalidadPago: 'RESERVA_CON_SENA'
            });
        } catch (err) {
            if (err.statusCode === 409) pausedBlocked = true;
        }
        assert.strictEqual(pausedBlocked, true, 'T7: Kill-Switch bloquea compras nuevas');
        await PoolV2.pausarOReanudarCampanaLamda(client, borrador.id, { pausar: false }, { id: 1, usuario: 'Admin' });
        console.log('✅ T7 PASS: Kill-Switch Pausa/Reanuda verificado.');

        // Verificar build b2b-portal/dist existe
        const distHtml = path.resolve(__dirname, '../b2b-portal/dist/index.html');
        assert.ok(fs.existsSync(distHtml), 'Build b2b-portal/dist/index.html existe');
        console.log('✅ BUILD PASS: b2b-portal/dist/index.html verificado.');

        // Limpiar datos efímeros de este test V2TEST
        await client.query('BEGIN');
        await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
        await client.query(`DELETE FROM public.pool_remanente_derivaciones WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_consulta_respuestas WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_consultas WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [createdCampIds]);
        await client.query(`DELETE FROM public.pool_productores WHERE id = $1`, [prodN1.id]);
        await client.query('COMMIT');

        console.log('\n🎉 SUITE E2E POOL MAYORISTA V2: 100% VERIFICADA EN LABORATORIO.\n');
    } finally {
        client.release();
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ FALLO EN VERIFICACIÓN POOL V2:', err);
    process.exit(1);
});
