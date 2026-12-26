#!/usr/bin/env node
'use strict';

/**
 * Suite E2E — Ola 3 UX Portal del Productor ("Desde los zapatos de Bruno")
 *  P1 — Productor nuevo en Estado Cero (viajes = [], vidriera cargada)
 *  P2 — Propuesta con 1 único precio neto en mano (150000, IVA 10,5%, 10 cj, 50% seña, ENSAYO_PRIVADO) -> etapa_productor = 1
 *  P3 — Edición de propuesta (EDITAR_PROPUESTA_LOTE) antes de congelar
 *  P4 — Cierre Modo A + publicación ENSAYO_PRIVADO sin foto + conformidad -> Reabrir a edición (trigger permite ENSAYO_PRIVADO, bloquea SOLO_PILOTO)
 *  P5 — Descartar borrador/prueba desaparece del portal del productor y de listarCampanasAdmin
 *  P6 — Reset Estado Cero Lab preserva vidriera y token del portal + chequeo estático cero wa.me / mailto:
 */

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const { crearTokenAcceso } = require('../src/logistica/services/poolAuthService');

async function limpiarTest(client, prodIds) {
    if (!prodIds.length) return;
    await client.query('BEGIN');
    await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
    const cR = await client.query(`SELECT id FROM public.pool_campanas WHERE productor_id = ANY($1::bigint[])`, [prodIds]);
    const cIds = cR.rows.map(r => Number(r.id));
    if (cIds.length) {
        await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`UPDATE public.pool_campanas SET cotizacion_flete_aprobada_id = NULL WHERE id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [cIds]);
        await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [cIds]);
    }
    await client.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = ANY($1::bigint[])`, [prodIds]);
    await client.query(`DELETE FROM public.pool_archivos WHERE productor_id = ANY($1::bigint[])`, [prodIds]);
    await client.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [prodIds]);
    await client.query('COMMIT');
}

async function run() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    if (dbCheck.rows[0]?.db !== 'etiquetas_pruebas') {
        throw new Error(`Solo ejecutable en etiquetas_pruebas. Actual: ${dbCheck.rows[0]?.db}`);
    }
    const client = await pool.connect();
    const createdProdIds = [];

    try {
        await asegurarEsquemaPoolMayorista(client, { force: true });

        // P1: Productor nuevo en Estado Cero con Vidriera cargada
        const uniq = Date.now().toString().slice(-6);
        const prod = await PoolSvc.crearProductor(client, {
            codigo: `PROD-O3-${uniq}`,
            razon_social: `TEST BRUNO OLA3 ${uniq} S.A.S.`,
            nombre_marca: `Bruno Test ${uniq}`,
            cuit: `3071${uniq}9`.slice(0, 11),
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            cbu: '3860001003000099988877',
            alias_bancario: 'BRUNO.TEST.OLA3'
        });
        createdProdIds.push(Number(prod.id));

        await PoolV2.actualizarAcuerdoMarcoProductor(client, prod.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            porcentaje_sena_default: 50
        });
        await PoolOla1.actualizarVidrieraProductor(client, prod.id, {
            descripcion_institucional: 'Planta peladora test Ola 3.',
            rne_numero: '08-999999',
            certificaciones_badges: ['Sin TACC', 'RNE Vigente']
        });
        const tok = await crearTokenAcceso(client, {
            rol: 'PRODUCTOR_PORTAL',
            productorId: prod.id,
            destinatarioLabel: prod.nombre_marca,
            expiresDays: 30
        });

        const portal0 = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(portal0.viajes.length, 0, 'P1: productor debe iniciar con 0 viajes');
        assert.strictEqual(portal0.vidriera.rne_numero, '08-999999', 'P1: vidriera debe estar precargada');
        console.log('✅ P1 PASS — Estado Cero limpio con Vidriera precargada OK');

        // P2: Crear propuesta con 1 único precio neto en mano (150000, IVA 10.5%, 10 cajas, 50% seña, ENSAYO_PRIVADO)
        const prop = await PoolV2.crearBorradorViajeProductor(client, prod.id, {
            producto_nombre: 'Nuez Pecán Pelada Mariposa Ola 3',
            calibre_categoria: 'Primera',
            tipo_envase: 'Caja 10 kg',
            peso_neto_caja_kg: 10,
            cupo_maximo_cajas: 10,
            cupo_minimo_cajas: 10,
            precio_productor_neto_caja: 150000,
            alicuota_iva_producto: 10.5,
            porcentaje_sena: 50,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            modo_contratacion_logistica: 'ASUME_PRODUCTOR_PUESTO_LAMDA',
            notas_transporte_productor: 'Entrega propia La Plata',
            visibilidad_campana: 'ENSAYO_PRIVADO'
        });
        assert.strictEqual(Number(prop.precio_productor_neto_caja), 150000, 'P2: precio único guardado');
        assert.strictEqual(Number(prop.precio_prod_anticipado_neto), 150000, 'P2: anticipado igualado al precio único');
        assert.strictEqual(Number(prop.precio_prod_sena_neto), 150000, 'P2: seña igualada al precio único');
        assert.strictEqual(Number(prop.precio_prod_arribo_neto), 150000, 'P2: arribo igualado al precio único');
        assert.strictEqual(prop.visibilidad_campana, 'ENSAYO_PRIVADO', 'P2: visibilidad ENSAYO_PRIVADO');

        const portal1 = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(portal1.viajes.length, 1);
        assert.strictEqual(portal1.viajes[0].etapa_productor, 1, 'P2: etapa_productor = 1');
        console.log('✅ P2 PASS — Propuesta con 1 único precio neto en mano (etapa 1, ENSAYO_PRIVADO) OK');

        // P3: Editar propuesta antes de congelar
        const editada = await PoolV2.editarPropuestaLoteProductor(client, {
            campanaId: prop.id,
            productorId: prod.id,
            data: {
                cupo_maximo_cajas: 12,
                cupo_minimo_cajas: 10,
                precio_productor_neto_caja: 155000,
                alicuota_iva_producto: 10.5
            }
        }, prod.nombre_marca);
        assert.strictEqual(Number(editada.cupo_maximo_cajas), 12, 'P3: cupo max editado');
        assert.strictEqual(Number(editada.cupo_minimo_cajas), 10, 'P3: cupo min editado');
        assert.strictEqual(Number(editada.precio_productor_neto_caja), 155000, 'P3: neto editado');
        console.log('✅ P3 PASS — Edición de propuesta antes de congelar OK');

        // P4: Cierre económico Modo A + Publicar ENSAYO_PRIVADO sin foto + Conformidad + Reabrir a edición + bloqueo fuera de ENSAYO_PRIVADO
        await PoolOla1.guardarConfiguracionEconomicaOla1(client, prop.id, {
            visibilidad_campana: 'ENSAYO_PRIVADO',
            modo_facturacion_pool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            precio_prod_anticipado_neto: 155000,
            alicuota_iva_producto: 10.5,
            comision_porcentaje: 8,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 12
        }, { id: 1, usuario: 'Suite Ola3' });

        const pub = await PoolSvc.publicarYCongelarCampana(client, prop.id, { id: 1, usuario: 'Suite Ola3' });
        assert.ok(pub.snapshot_congelado_at, 'P4: se publicó en ENSAYO_PRIVADO sin foto');

        const pAntesConf = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(pAntesConf.viajes[0].etapa_productor, 1, 'P4: congelado en ENSAYO_PRIVADO sin conformidad sigue en etapa 1');

        await PoolOla1.darConformidadLoteProductor(client, { campanaId: prop.id, productorId: prod.id }, prod.nombre_marca);
        const pDespConf = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(pDespConf.viajes[0].etapa_productor, 2, 'P4: tras conformidad pasa a etapa 2');

        // Verificar que trigger/servicio bloquea reabrir si fuera SOLO_PILOTO
        await client.query(`UPDATE public.pool_campanas SET visibilidad_campana = 'SOLO_PILOTO' WHERE id = $1`, [prop.id]);
        let bloqueoReabrirOk = false;
        try {
            await PoolV2.reabrirCampanaEnsayoPrivado(client, prop.id, { id: 1, usuario: 'Suite Ola3' });
        } catch (err) {
            if (err.statusCode === 409) bloqueoReabrirOk = true;
        }
        assert.strictEqual(bloqueoReabrirOk, true, 'P4: NO debe reabrir SOLO_PILOTO');

        // Restaurar a ENSAYO_PRIVADO y reabrir
        await client.query(`UPDATE public.pool_campanas SET visibilidad_campana = 'ENSAYO_PRIVADO' WHERE id = $1`, [prop.id]);
        const reab = await PoolV2.reabrirCampanaEnsayoPrivado(client, prop.id, { id: 1, usuario: 'Suite Ola3' });
        assert.strictEqual(reab.snapshot_congelado_at, null, 'P4: ENSAYO_PRIVADO reabierto (snapshot NULL)');
        assert.strictEqual(reab.estado, 'EN_REVISION_LAMDA', 'P4: vuelve a EN_REVISION_LAMDA');

        // Verificar que cambiar visibilidad de ENSAYO_PRIVADO a SOLO_PILOTO sin foto es rechazado
        let bloqueoFotoOk = false;
        try {
            await PoolV2.cambiarVisibilidadCampanaCongelada(client, prop.id, 'SOLO_PILOTO', { id: 1, usuario: 'Suite Ola3' });
        } catch (err) {
            if (err.statusCode === 400) bloqueoFotoOk = true;
        }
        assert.strictEqual(bloqueoFotoOk, true, 'P4: exige 1 foto real antes de pasar a SOLO_PILOTO');
        console.log('✅ P4 PASS — Modo A + ENSAYO_PRIVADO sin foto + Conformidad + Reabrir (con candado) OK');

        // P5: Descartar borrador/prueba oculta del portal y de listarCampanasAdmin
        await PoolV2.descartarBorradorOEnsayo(client, {
            campanaId: prop.id,
            productorId: prod.id,
            motivo: 'Fin prueba P5'
        }, { tipo: 'PRODUCTOR', id: prod.id, nombre: prod.nombre_marca });

        const pTrasDesc = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(pTrasDesc.viajes.length, 0, 'P5: lote descartado desaparece del portal del productor');
        const listaAdmin = await PoolSvc.listarCampanasAdmin(client);
        assert.strictEqual(listaAdmin.some(c => Number(c.id) === Number(prop.id)), false, 'P5: lote descartado oculto por defecto en Torre');
        console.log('✅ P5 PASS — Descarte limpio oculta de portal y Torre OK');

        // P6: Reset Estado Cero Lab preserva vidriera y token del portal + chequeo estático cero wa.me/mailto
        const prop2 = await PoolV2.crearBorradorViajeProductor(client, prod.id, {
            producto_nombre: 'Lote Efímero Reset',
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 120000
        });
        assert.ok(prop2.id);
        const rz = await PoolV2.resetearProductorAEstadoCeroLab(client, prod.id, { id: 1, usuario: 'Suite Ola3' });
        assert.ok(rz.campanas_eliminadas >= 2, 'P6: limpia todas las campañas del productor en Lab');

        const pTrasReset = await PoolV2.obtenerPortalProductorV2(client, prod.id);
        assert.strictEqual(pTrasReset.viajes.length, 0, 'P6: vuelve a Estado Cero');
        assert.strictEqual(pTrasReset.vidriera.rne_numero, '08-999999', 'P6: vidriera preservada');
        const tokChk = await client.query(`SELECT id FROM public.pool_tokens_acceso WHERE id = $1 AND revocado_at IS NULL`, [tok.id]);
        assert.strictEqual(tokChk.rowCount, 1, 'P6: token del portal preservado');

        const forbiddenRe = /(?:wa\.me\/|api\.whatsapp\.com|mailto:)/i;
        for (const rel of [
            'b2b-portal/src/pages/PoolProductorPublico.jsx',
            'b2b-portal/src/components/PoolMapaPalletSelector.jsx',
            'src/logistica/js/pool-mayorista.js'
        ]) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
            assert.strictEqual(forbiddenRe.test(content), false, `P6: enlace prohibido en ${rel}`);
        }
        console.log('✅ P6 PASS — Reset Estado Cero Lab preserva vidriera/token + cero wa.me/mailto OK');

        console.log('\n🎉 SUITE OLA 3 UX PRODUCTOR: P1..P6 PASS (6/6)');
    } finally {
        await limpiarTest(client, createdProdIds).catch(() => {});
        client.release();
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ FALLÓ verificarPoolProductorUxEnsayoOla3Lab:', err);
    process.exit(1);
});
