#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral End-to-End de Pool Mayorista B2B — Ola 1 (MVP de Ensayo Real)
 * Exclusivo para Laboratorio (etiquetas_pruebas). Cubre O1..O5 y limpia sus datos.
 *
 *   O1: 3 Anillos PILOTO_CONTROLADO y visibilidad (ENSAYO_PRIVADO / SOLO_PILOTO / GENERAL)
 *   O2: Logística Multi-Tramo + Modo A y Modo B con IVA diferenciado (10,5% vs 21%)
 *   O3: Preventa primeras cajas + Escala volumen + modificarReservaOrden recalculando hitos
 *   O4: Garantía simétrica punta a punta (AL_COMPLETAR_CUPO -> absorción -> pre-audit ->
 *       conformidad 1 clic -> Luz Verde -> tránsito -> arribo QC -> SALDO_ARRIBO -> entrega)
 *   O5: Vidriera Institucional persistente + media + contactos omnicanal
 */

require('dotenv').config();
const assert = require('assert');
const sharp = require('sharp');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const PoolModo = require('../src/logistica/services/poolModoService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');

function assertLabOnly() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' || flagLab !== 'true') {
        throw new Error(`BLOQUEADO: Solo Laboratorio. DB_NAME=${dbName}, LAMDA_MODO_LABORATORIO=${flagLab}`);
    }
}

async function limpiarCampanasOla1Test(client, ids = [], prodIds = [], pilotoCliIds = []) {
    await client.query('BEGIN');
    await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
    const qOld = await client.query(
        `SELECT id FROM public.pool_campanas WHERE codigo LIKE 'POOL-OLA1TEST-%' OR id = ANY($1::bigint[])`,
        [ids]
    );
    const allIds = Array.from(new Set([...ids, ...qOld.rows.map(r => Number(r.id))]));
    if (allIds.length > 0) {
        await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_remanente_derivaciones WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_consulta_respuestas WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_consultas WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [allIds]);
        await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [allIds]);
    }
    if (prodIds.length > 0) {
        await client.query(`DELETE FROM public.pool_archivos WHERE productor_id = ANY($1::bigint[])`, [prodIds]);
        await client.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = ANY($1::bigint[])`, [prodIds]);
        await client.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [prodIds]);
    }
    if (pilotoCliIds.length > 0) {
        await client.query(`DELETE FROM public.pool_clientes_piloto WHERE bunker_cliente_id = ANY($1::bigint[])`, [pilotoCliIds]);
    }
    await client.query('COMMIT');
}

async function run() {
    assertLabOnly();
    await asegurarEsquemaPoolMayorista(pool, { force: true });

    const client = await pool.connect();
    const cfgInicial = await PoolModo.obtenerConfiguracionModoPool(client);
    const createdCampIds = [];
    const createdProdIds = [];
    const touchedPilotoCliIds = [];

    try {
        console.log('\n🔬 [TEST-POOL-OLA1] Iniciando suite integral O1..O5 en etiquetas_pruebas...');
        await limpiarCampanasOla1Test(client);

        // Obtener 2 clientes reales de bunker_clientes
        const cliRows = await client.query(
            `SELECT id, codigo_bunker_cliente, razon_social, cliente_nombre, cuit_cuil
             FROM public.bunker_clientes
             WHERE UPPER(COALESCE(codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
             ORDER BY id ASC
             LIMIT 2`
        );
        assert.ok(cliRows.rows.length >= 2, 'Se requieren al menos 2 clientes B2B con CUIT válido en etiquetas_pruebas');
        const cliPiloto = cliRows.rows[0];
        const cliNoPiloto = cliRows.rows[1];

        // Guardar estado piloto previo de ambos clientes para restaurar al salir
        const prevPilRes = await client.query(
            `SELECT bunker_cliente_id, habilitado FROM public.pool_clientes_piloto WHERE bunker_cliente_id = ANY($1::bigint[])`,
            [[cliPiloto.id, cliNoPiloto.id]]
        );
        const prevPilMap = new Map(prevPilRes.rows.map(r => [Number(r.bunker_cliente_id), Boolean(r.habilitado)]));

        // Crear productor de ensayo aislado
        const prod = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-OLA1TEST',
            razon_social: 'OLA1 TEST S.A.S.',
            nombre_marca: 'Helnut Ola1 Test',
            cuit: '30718877665',
            condicion_iva: 'Responsable Inscripto',
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            banco_nombre: 'Banco Test',
            cbu: '3860001003000088776655',
            alias_bancario: 'OLA1.TEST.POOL',
            titular_cuenta: 'OLA1 TEST S.A.S.'
        });
        createdProdIds.push(prod.id);
        await PoolV2.actualizarAcuerdoMarcoProductor(client, prod.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 0,
            porcentaje_sena_default: 50
        });

        // ------------------------------------------------------------------
        // O1: 3 Anillos PILOTO_CONTROLADO y visibilidad
        // ------------------------------------------------------------------
        await PoolModo.actualizarModoOperacionPool(client, {
            modoOperacion: 'PILOTO_CONTROLADO',
            usuarioNombre: 'Suite Ola1'
        });
        await PoolModo.toggleClientePilotoPool(client, {
            bunkerClienteId: cliPiloto.id,
            habilitado: true,
            origen: 'MANUAL',
            nota: 'O1 test'
        });
        await PoolModo.toggleClientePilotoPool(client, {
            bunkerClienteId: cliNoPiloto.id,
            habilitado: false,
            origen: 'MANUAL',
            nota: 'O1 test'
        });
        if (!prevPilMap.has(Number(cliPiloto.id))) touchedPilotoCliIds.push(Number(cliPiloto.id));
        if (!prevPilMap.has(Number(cliNoPiloto.id))) touchedPilotoCliIds.push(Number(cliNoPiloto.id));

        const accPiloto = await PoolModo.resolverAccesoModuloParaClienteB2B(client, cliPiloto.id);
        const accNoPiloto = await PoolModo.resolverAccesoModuloParaClienteB2B(client, cliNoPiloto.id);
        assert.strictEqual(accPiloto.modo_sistema_real, 'PILOTO_CONTROLADO', 'O1: modo real debe ser PILOTO_CONTROLADO');
        assert.strictEqual(accPiloto.modo_efectivo_cliente, 'ACTIVO', 'O1: cliente piloto ve ACTIVO');
        assert.strictEqual(accNoPiloto.modo_efectivo_cliente, 'PROXIMAMENTE', 'O1: cliente no-piloto ve PROXIMAMENTE');
        assert.strictEqual(accNoPiloto.es_proximamente, true, 'O1: flag es_proximamente true para no-piloto');
        console.log('✅ O1 PASS: 3 Anillos PILOTO_CONTROLADO + resolución por cliente B2B.');

        // ------------------------------------------------------------------
        // O2: Multi-Tramo + Modo A y Modo B con IVA diferenciado 10,5% vs 21%
        // ------------------------------------------------------------------
        const camp = await PoolV2.crearBorradorViajeProductor(client, prod.id, {
            titulo_comercial: 'Nuez Pecán Piloto Ola 1 Test',
            producto_nombre: 'Nuez Pecán Mariposa Ola 1',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            porcentaje_sena: 50,
            alicuota_iva_producto: 10.5,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO'
        });
        createdCampIds.push(camp.id);
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [
            camp.id,
            `POOL-OLA1TEST-${camp.id}`,
            `pool-ola1test-${camp.id}`
        ]);

        // Subir 1 foto real de lote (requerido para publicar)
        const imgBuf = await sharp({
            create: { width: 320, height: 240, channels: 3, background: { r: 120, g: 60, b: 20 } }
        }).webp().toBuffer();
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: imgBuf,
            nombreOriginal: 'lote-ola1-test.webp',
            categoria: 'FOTO_LOTE',
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorLabel: 'Suite Ola1'
        });

        const trRes = await PoolOla1.guardarTramosFleteCampana(client, camp.id, [
            {
                orden_tramo: 1,
                nombre_tramo: 'Gualeguaychú → Villa Soldati (CABA)',
                modalidad_operativa: 'EXPRESO_TERCERO',
                nombre_transporte: 'Transporte Mostto',
                origen_texto: 'Gualeguaychú, Entre Ríos',
                destino_texto: 'Villa Soldati, CABA',
                contratante_pagador: 'PRODUCTOR',
                monto_neto: 55000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 5000
            },
            {
                orden_tramo: 2,
                nombre_tramo: 'Villa Soldati → Depósito LAMDA La Plata',
                modalidad_operativa: 'COMISIONISTA',
                nombre_transporte: 'Flete Local CABA-LP',
                origen_texto: 'Villa Soldati, CABA',
                destino_texto: 'Depósito LAMDA La Plata',
                contratante_pagador: 'LAMDA_CON_RECUPERO',
                monto_neto: 30000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 0
            }
        ], { id: 1, usuario: 'Suite Ola1' });

        assert.strictEqual(trRes.resumen.neto_total, 90000, 'O2: flete multi-tramo neto total = 90000');
        assert.strictEqual(trRes.resumen.iva_total, 18900, 'O2: flete multi-tramo IVA 21% = 18900');
        assert.strictEqual(trRes.resumen.final_total, 108900, 'O2: flete multi-tramo final = 108900');

        const calcA = PoolOla1.calcularEstructuraEconomicaOla1({
            precioProdAnticipadoNeto: 150000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 10.5,
            tramosFlete: trRes.tramos,
            cupoBaseProrrateoCajas: 10,
            comisionPorcentaje: 8,
            modoFacturacion: 'MODO_A_FACTURA_UNICA_PRODUCTOR'
        });
        assert.strictEqual(calcA.escalon_anticipado.cliente_final_caja, 191160, 'O2: 150000*1.105 + 9000*1.21 + 12000*1.21 = 191160');
        assert.ok(calcA.diferencial_fiscal_iva_caja > 0, 'O2: diferencial fiscal IVA 10.5% vs 21% debe ser > 0');

        const calcB = PoolOla1.calcularEstructuraEconomicaOla1({
            precioProdAnticipadoNeto: 150000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 10.5,
            tramosFlete: trRes.tramos,
            cupoBaseProrrateoCajas: 10,
            comisionPorcentaje: 8,
            modoFacturacion: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        });
        const eBAnt = calcB.escalon_anticipado;
        assert.strictEqual(eBAnt.cliente_final_caja, 191160, 'O2: total consolidado idéntico en Modo B');
        assert.strictEqual(
            Math.round((eBAnt.factura_productor_final_caja + eBAnt.factura_lamda_comprador_final_caja) * 100),
            Math.round(eBAnt.cliente_final_caja * 100),
            'O2: Modo B suma exacta al centavo'
        );

        // Guardar economía Modo B + preventa primeras 3 cajas (-4%) + escala 3+ (-3%) + SOLO_PILOTO
        await PoolOla1.guardarConfiguracionEconomicaOla1(client, camp.id, {
            visibilidad_campana: 'SOLO_PILOTO',
            modo_facturacion_pool: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            precio_prod_anticipado_neto: 150000,
            alicuota_iva_producto: 10.5,
            comision_porcentaje: 8,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            preventa_primeras_cajas_cupo: 3,
            preventa_primeras_cajas_descuento_pct: 4,
            escala_volumen_json: [{ min_cajas: 3, descuento_pct: 3 }]
        }, { id: 1, usuario: 'Suite Ola1' });

        await PoolSvc.publicarYCongelarCampana(client, camp.id, { id: 1, usuario: 'Suite Ola1' });
        console.log('✅ O2 PASS: Multi-tramo (2 tramos) + Modo A/B + IVA 10,5%/21% exacto al centavo.');

        // ------------------------------------------------------------------
        // O3: Preventa primeras cajas + escala volumen + modificarReservaOrden
        // ------------------------------------------------------------------
        const resOrd1 = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: camp.id,
            tipoComprador: 'CLIENTE_B2B',
            bunkerClienteId: cliPiloto.id,
            compradorRazonSocial: cliPiloto.razon_social || cliPiloto.cliente_nombre,
            compradorCuit: cliPiloto.cuit_cuil,
            contactoNombre: 'Piloto Test',
            contactoWhatsapp: '2216615746',
            entregaDireccion: 'Calle 48 N° 730, La Plata',
            cantidadCajas: 2,
            modalidadPago: 'RESERVA_CON_SENA'
        });
        assert.strictEqual(resOrd1.orden.estado, 'ESPERANDO_HABILITACION_PAGO', 'O3: nace esperando cupo mínimo');
        assert.strictEqual(resOrd1.orden.habilitada_para_pagar, false, 'O3: pago bloqueado antes del cupo');
        assert.ok(Number(resOrd1.orden.ahorro_beneficios_total) > 0, 'O3: aplica descuento preventa en 2 cajas');
        assert.strictEqual(resOrd1.orden.cajas_con_beneficio_preventa, 2, 'O3: 2 cajas con preventa');
        assert.strictEqual(resOrd1.orden.hitos_pago[0].estado, 'BLOQUEADO_ESPERANDO_CUPO', 'O3: hito SENA en BLOQUEADO_ESPERANDO_CUPO');

        const trackAntes = await PoolSvc.obtenerTrackingOrdenPorId(client, resOrd1.orden.id);
        assert.strictEqual(trackAntes.pago_productor.habilitado, false, 'O3: CBU oculto antes de completar cupo');

        // Modificar reserva de 2 -> 4 cajas (debe recalcular preventa 3 cj + volumen 3% + hitos)
        const modRes = await PoolSvc.modificarReservaOrden(client, resOrd1.orden.id, {
            cantidadCajas: 4,
            actorTipo: 'CLIENTE_B2B',
            actorNombre: 'Piloto Test'
        });
        assert.strictEqual(modRes.orden.cantidad_cajas, 4, 'O3: cantidad actualizada a 4');
        assert.strictEqual(modRes.orden.cajas_con_beneficio_preventa, 3, 'O3: tope preventa en 3 cajas');
        assert.strictEqual(Number(modRes.orden.descuento_volumen_pct), 3, 'O3: escala volumen 3% activada con 4 cajas');
        assert.ok(Number(modRes.orden.ahorro_beneficios_total) > Number(resOrd1.orden.ahorro_beneficios_total), 'O3: ahorro recalculado al alza');

        const hitosMod = (await client.query(`SELECT * FROM public.pool_orden_pagos WHERE orden_id = $1 ORDER BY numero_hito ASC`, [resOrd1.orden.id])).rows;
        const sumaHitos = Math.round((Number(hitosMod[0].monto_final) + Number(hitosMod[1].monto_final)) * 100);
        assert.strictEqual(sumaHitos, Math.round(Number(modRes.orden.total_final) * 100), 'O3: SENA + SALDO_ARRIBO suman total_final exacto');
        console.log('✅ O3 PASS: Preventa + escala volumen + modificarReservaOrden recalcula hitos al centavo.');

        // ------------------------------------------------------------------
        // O4: Garantía simétrica punta a punta
        // ------------------------------------------------------------------
        let rechazoLuzVerde = false;
        try {
            await PoolOla1.autorizarDespachoGarantizadoLamda(client, camp.id, {}, { id: 1, usuario: 'Suite Ola1' });
        } catch (err) {
            if (err.statusCode === 409) rechazoLuzVerde = true;
        }
        assert.strictEqual(rechazoLuzVerde, true, 'O4: no se puede emitir Luz Verde con señas pendientes');

        const actRes = await PoolOla1.activarVentanaSenasConAbsorcionLamda(client, camp.id, {
            absorberCajasFaltantes: true,
            nota: 'Absorción de prueba O4'
        }, { id: 1, usuario: 'Suite Ola1' });
        assert.strictEqual(actRes.campana.estado, 'CUPO_CONFIRMADO_INTEGRANDO_SENAS', 'O4: pasa a CUPO_CONFIRMADO_INTEGRANDO_SENAS');
        assert.strictEqual(Number(actRes.cajas_absorbidas_lamda), 6, 'O4: absorción LAMDA de 6 cajas faltantes');

        const trackDesbloq = await PoolSvc.obtenerTrackingOrdenPorId(client, resOrd1.orden.id);
        assert.strictEqual(trackDesbloq.hitos_pago[0].estado, 'EXIGIBLE', 'O4: hito SENA pasa a EXIGIBLE');
        assert.strictEqual(trackDesbloq.pago_productor.habilitado, true, 'O4: CBU ahora visible en tracking');

        // Subir comprobante seña -> pre-auditar LAMDA -> aprobar planilla en 1 clic -> Luz Verde
        const compArch = await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: imgBuf,
            nombreOriginal: 'comp-sena-ola1.webp',
            categoria: 'COMPROBANTE_PAGO',
            campanaId: camp.id,
            actorTipo: 'CLIENTE_B2B',
            actorLabel: 'Piloto Test'
        });
        await PoolV2.registrarComprobanteHitoPago(client, {
            ordenId: resOrd1.orden.id,
            hitoId: trackDesbloq.hitos_pago[0].id,
            archivoId: compArch.id,
            referencia: 'TRF-OLA1-001',
            actorTipo: 'CLIENTE_B2B',
            actorNombre: 'Piloto Test'
        });

        const hPre = await PoolOla1.preauditarHitoPagoLamda(client, {
            hitoId: trackDesbloq.hitos_pago[0].id,
            nota: 'CUIT y monto verificados'
        }, { id: 1, usuario: 'Suite Ola1' });
        assert.strictEqual(hPre.estado, 'PREAUDITADO_LAMDA', 'O4: hito marcado PREAUDITADO_LAMDA');

        const apPlanilla = await PoolOla1.aprobarPlanillaPreauditadaProductor(client, {
            campanaId: camp.id,
            productorId: prod.id,
            facturasPorOrden: { [String(resOrd1.orden.id)]: 'FC-A-0009-00001234' }
        }, 'Helnut Ola1 Test');
        assert.strictEqual(apPlanilla.hitos_acreditados, 1, 'O4: 1 hito acreditado en planilla 1 clic');

        const ordFact = (await client.query(`SELECT factura_productor_nro FROM public.pool_ordenes WHERE id = $1`, [resOrd1.orden.id])).rows[0];
        assert.strictEqual(ordFact.factura_productor_nro, 'FC-A-0009-00001234', 'O4: factura imputada en la orden');

        const campLuzVerde = await PoolOla1.autorizarDespachoGarantizadoLamda(client, camp.id, { nota: '100% cubierto' }, { id: 1, usuario: 'Suite Ola1' });
        assert.strictEqual(campLuzVerde.estado, 'DESPACHO_GARANTIZADO_AUTORIZADO', 'O4: Luz Verde emitida');

        // Tránsito -> Arribo Depósito (desbloquea SALDO_ARRIBO) -> QC -> Acreditar saldo -> Entrega
        await PoolSvc.registrarAvanceTransporte(client, camp.id, {
            accion: 'EN_TRANSITO',
            numeroGuia: 'MOSTTO-OLA1-555',
            patente: 'AG123CD'
        }, 'Transporte Mostto');

        await PoolSvc.registrarRecepcionDeposito(client, camp.id, {
            cajasRecibidas: 10,
            montoFleteRealFinal: 90000,
            observaciones: 'Arribo test O4: 4 vendidas + 6 absorción LAMDA'
        }, { id: 1, usuario: 'Depósito Test' });

        const trackArribo = await PoolSvc.obtenerTrackingOrdenPorId(client, resOrd1.orden.id);
        const hSaldo = trackArribo.hitos_pago.find(h => h.tipo_hito === 'SALDO_ARRIBO');
        assert.strictEqual(hSaldo.estado, 'EXIGIBLE', 'O4: SALDO_ARRIBO pasa a EXIGIBLE al arribar a depósito');

        await PoolSvc.registrarQcParcialOrden(client, resOrd1.orden.id, [
            { numero_caja_en_orden: 1, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 2, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 3, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 4, estado_qc: 'APROBADA' }
        ], { id: 1, usuario: 'QC Test' });

        await PoolV2.validarHitoPagoProductor(client, {
            campanaId: camp.id,
            hitoId: hSaldo.id,
            accion: 'LIBERAR_PAGO'
        }, 'Helnut Ola1 Test');

        const ordLib = (await client.query(`SELECT liberado_para_despacho FROM public.pool_ordenes WHERE id = $1`, [resOrd1.orden.id])).rows[0];
        assert.strictEqual(ordLib.liberado_para_despacho, true, 'O4: saldo acreditado libera despacho final');

        const entRes = await PoolSvc.confirmarEntregaLocalMvp(client, resOrd1.orden.id, {
            cajasAEntregar: 4,
            receptorNombre: 'Comprador Piloto'
        }, { id: 1, usuario: 'Chofer Test' });
        assert.strictEqual((entRes.orden || entRes).estado, 'ENTREGADA', 'O4: orden ENTREGADA');
        console.log('✅ O4 PASS: Garantía simétrica completa (cupo -> absorción -> pre-audit -> planilla 1 clic -> Luz Verde -> entrega).');

        // ------------------------------------------------------------------
        // O5: Vidriera Institucional persistente + contactos omnicanal
        // ------------------------------------------------------------------
        await PoolOla1.actualizarVidrieraProductor(client, prod.id, {
            descripcion_institucional: 'Planta peladora de nuez pecán en Gualeguaychú.',
            planta_proceso_resumen: 'Secado controlado y envasado al vacío.',
            rne_numero: '08-009999',
            rnpa_resumen: '08-044444',
            certificaciones_badges: ['Sin TACC', 'RNE Vigente'],
            anos_trayectoria: 12
        });
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: imgBuf,
            nombreOriginal: 'planta-ola1-test.webp',
            categoria: 'FOTO_PLANTA_PRODUCTOR',
            productorId: prod.id,
            campanaId: null,
            actorTipo: 'PRODUCTOR',
            actorLabel: 'Helnut Ola1 Test'
        });

        const portalProd = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(portalProd.vidriera.rne_numero, '08-009999', 'O5: vidriera persistida en portal productor');
        assert.ok(portalProd.vidriera.fotos_planta.length >= 1, 'O5: foto de planta presente en vidriera');

        const det360 = await PoolSvc.obtenerCampanaDetalle360(client, camp.id);
        assert.strictEqual(det360.vidriera_productor.rne_numero, '08-009999', 'O5: vidriera expuesta en detalle 360');
        assert.ok(Array.isArray(det360.vidriera_productor.certificaciones_badges) && det360.vidriera_productor.certificaciones_badges.includes('Sin TACC'), 'O5: badges presentes');

        const contactos = await PoolOla1.obtenerContactosOmnicanalCliente(client, cliPiloto.id);
        assert.ok(contactos.cliente && contactos.cliente.id === Number(cliPiloto.id), 'O5: contactos omnicanal resuelve cliente sin error SQL');
        console.log('✅ O5 PASS: Vidriera Institucional persistente + media + contactos omnicanal.');

        // Restaurar estados piloto previos y modo previo
        for (const [cid, hab] of prevPilMap.entries()) {
            await PoolModo.toggleClientePilotoPool(client, { bunkerClienteId: cid, habilitado: hab, origen: 'MANUAL', nota: 'Restore O1' });
        }
        await PoolModo.actualizarModoOperacionPool(client, {
            modoOperacion: cfgInicial.modo_operacion,
            usuarioNombre: 'Suite Ola1 Restore'
        });

        await limpiarCampanasOla1Test(client, createdCampIds, createdProdIds, touchedPilotoCliIds);
        console.log('\n🎉 SUITE E2E POOL MAYORISTA OLA 1: 100% VERIFICADA EN LABORATORIO (O1..O5 PASS).\n');
    } finally {
        try {
            await PoolModo.actualizarModoOperacionPool(client, {
                modoOperacion: cfgInicial.modo_operacion,
                usuarioNombre: 'Suite Ola1 Finally'
            });
        } catch (_) {}
        client.release();
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ FALLO EN VERIFICACIÓN POOL OLA 1:', err);
    process.exit(1);
});
