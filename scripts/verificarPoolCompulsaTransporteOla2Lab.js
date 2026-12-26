#!/usr/bin/env node
/**
 * Suite E2E — Ola 2 Logística: Compulsa Multi-Transporte + Desacoplamiento Stock Pulmón
 * Ejecuta strictly sobre etiquetas_pruebas (LAMDA-Laboratorio, :3005).
 *
 * Pruebas:
 *  C1 — Compulsa desacoplada sin campaña (REPOSICION_PULMON_LAMDA, campana_id = NULL) + link público transporte
 *  C2 — Compulsa multi-transporte (3 expresos simultáneos, receptoría, descarga en cabecera intermedia + seguro %)
 *  C3 — Ranking comparativo + Confiabilidad + Adjudicación combinada Tramo 1 + Tramo 2 sin duplicar seguro en Ola 1
 *  C4 — Modo Asumido por Productor (Puesto en Depósito LAMDA La Plata) desde endpoint público Cloud-Safe
 *  C5 — Auditoría estática Cero wa.me / api.whatsapp.com / mailto: en archivos nuevos/modificados
 */
'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { crearTokenAcceso } = require('../src/logistica/services/poolAuthService');
const PoolCompulsa = require('../src/logistica/services/poolCompulsaTransporteService');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');

const BASE = 'http://127.0.0.1:3005';

async function waitForServer(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const r = await fetch(`${BASE}/health`);
            if (r.ok) return true;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 400));
    }
    throw new Error('Servidor :3005 no respondió /health a tiempo');
}

async function fetchJson(url, opts = {}) {
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, data };
}

(async () => {
    const cleanup = {
        compulsaIds: [],
        campanaIds: [],
        productorIds: [],
        transportistaIds: []
    };

    try {
        const dbCheck = await pool.query(`SELECT current_database() AS db`);
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Este script solo puede ejecutarse sobre etiquetas_pruebas');

        await asegurarEsquemaPoolMayorista(pool, { force: true });
        await waitForServer();

        // Asegurar entorno limpio temporal de productor y 3 transportistas
        const uniq = Date.now().toString().slice(-6);
        const prodRes = await pool.query(
            `INSERT INTO public.pool_productores (codigo, razon_social, nombre_marca, cuit, provincia, localidad, direccion_planta, alias_bancario, es_prueba_automatizada)
             VALUES ($1, 'Test Ola2 SA', 'Test Ola2 Pecán', $2, 'Entre Ríos', 'Gualeguaychú', 'Parque Ind. Gualeguaychú', 'TEST.OLA2.MP', TRUE)
             RETURNING *`,
            [`P-OLA2-${uniq}`, `3077${uniq}9`]
        );
        const prod = prodRes.rows[0];
        cleanup.productorIds.push(prod.id);

        const mkTransp = async (nombre, cab, lp, calif) => {
            const r = await pool.query(
                `INSERT INTO public.pool_transportistas (razon_social, nombre_comercial, opera_cabecera_intermedia, llega_puerta_la_plata, calificacion_base_operativa)
                 VALUES ($1, $1, $2, $3, $4) RETURNING *`,
                [nombre, cab, lp, calif]
            );
            cleanup.transportistaIds.push(r.rows[0].id);
            return r.rows[0];
        };

        const trA = await mkTransp(`Expreso Caro Directo ${uniq}`, false, true, 4.4);
        const trB = await mkTransp(`Transporte Cabecera ${uniq}`, true, false, 4.8);
        const trC = await mkTransp(`Flete Local Soldati LP ${uniq}`, true, true, 4.9);

        // -------------------------------------------------------------------
        // C1: Compulsa desacoplada sin campaña (REPOSICION_PULMON_LAMDA)
        // -------------------------------------------------------------------
        const compPulmon = await PoolCompulsa.crearOAbrirCompulsaFlete(pool, {
            productor_id: prod.id,
            campana_id: null,
            proposito_traslado: 'REPOSICION_PULMON_LAMDA',
            producto_descripcion: 'Pallet Nuez Pecán Pulmón (54 cajas)',
            cajas_estimadas: 54,
            peso_bruto_caja_kg: 10.6,
            valor_declarado_mercaderia: 5400000
        }, { tipo: 'LAMDA_ADMIN', id: 1, nombre: 'Test Ola2' });
        cleanup.compulsaIds.push(compPulmon.id);
        assert.strictEqual(compPulmon.campana_id, null, 'C1: campana_id debe ser NULL en compulsa de pulmón');
        assert.strictEqual(compPulmon.proposito_traslado, 'REPOSICION_PULMON_LAMDA');

        const invPulmon = await PoolCompulsa.invitarTransportistasCompulsa(pool, compPulmon.id, {
            transportistas: [{ transportista_id: trA.id }],
            tramoCotizado: 'RUTA_COMPLETA',
            baseUrlOverride: BASE
        }, { tipo: 'LAMDA_ADMIN', id: 1, nombre: 'Test Ola2' });
        const tokPulmon = invPulmon.invitaciones[0].acceso_transporte.token;

        const getTr = await fetchJson(`${BASE}/api/public/pool/transporte/${tokPulmon}`);
        assert.strictEqual(getTr.status, 200, `C1 GET transporte falló: ${JSON.stringify(getTr.data)}`);
        assert.strictEqual(getTr.data.data.despacho_tecnico.proposito_traslado, 'REPOSICION_PULMON_LAMDA');

        const postTr = await fetchJson(`${BASE}/api/public/pool/transporte/${tokPulmon}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tarifa_base_neta: 180000,
                alicuota_iva: 21,
                modalidad_origen: 'RETIRO_EN_PLANTA',
                modalidad_destino: 'PUERTA_DEPOSITO_LAMDA_LP',
                seguro_modo: 'INCLUIDO_EN_TARIFA',
                plazo_transito_dias: 3,
                frecuencia_salidas_texto: 'Mar y Jue'
            })
        });
        assert.strictEqual(postTr.status, 200, `C1 POST cotizar falló: ${JSON.stringify(postTr.data)}`);
        assert.strictEqual(Number(postTr.data.data.monto_neto), 180000);

        const evtPulmon = await pool.query(
            `SELECT * FROM public.pool_eventos_auditoria WHERE compulsa_id = $1 AND campana_id IS NULL`,
            [compPulmon.id]
        );
        assert.ok(evtPulmon.rowCount >= 2, 'C1: debe auditar eventos con campana_id IS NULL');
        console.log('✅ C1 PASS — Compulsa desacoplada REPOSICION_PULMON_LAMDA (campana_id=NULL) + portal transporte OK');

        // -------------------------------------------------------------------
        // C2: Compulsa multi-transporte + variables anti-sorpresa sobre campaña
        // -------------------------------------------------------------------
        const campRes = await pool.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                tipo_envase, peso_neto_caja_kg, peso_bruto_caja_kg, cupo_minimo_cajas, cupo_maximo_cajas,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete, comision_tipo, comision_valor
             ) VALUES ($1,$2,$3,'BORRADOR','Test Ola2 Pecán','Nuez Pecán Mariposa','Caja 10 kg',10,10.6,10,15,150000,10.5,'PRODUCTOR','PORCENTAJE',8)
             RETURNING *`,
            [`POOL-O2-${uniq}`, `pool-o2-${uniq}`, prod.id]
        );
        const camp = campRes.rows[0];
        cleanup.campanaIds.push(camp.id);

        const compCamp = await PoolCompulsa.crearOAbrirCompulsaFlete(pool, {
            campana_id: camp.id,
            valor_declarado_mercaderia: 1500000,
            esquema_ruta: 'DIRECTO_O_COMBINADO'
        }, { tipo: 'LAMDA_ADMIN', id: 1, nombre: 'Test Ola2' });
        cleanup.compulsaIds.push(compCamp.id);

        const invMulti = await PoolCompulsa.invitarTransportistasCompulsa(pool, compCamp.id, {
            transportistas: [
                { transportista_id: trA.id },
                { transportista_id: trB.id },
                { transportista_id: trC.id }
            ],
            tramoCotizado: 'RUTA_COMPLETA',
            baseUrlOverride: BASE
        }, { tipo: 'LAMDA_ADMIN', id: 1, nombre: 'Test Ola2' });
        assert.strictEqual(invMulti.invitaciones.length, 3, 'C2: deben generarse 3 invitaciones simultáneas');

        const tokA = invMulti.invitaciones[0].acceso_transporte.token;
        const tokB = invMulti.invitaciones[1].acceso_transporte.token;
        const tokC = invMulti.invitaciones[2].acceso_transporte.token;

        // A: Directo caro con receptoría origen
        const oA = await fetchJson(`${BASE}/api/public/pool/transporte/${tokA}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tarifa_base_neta: 145000,
                alicuota_iva: 21,
                modalidad_origen: 'ENTREGA_EN_RECEPTORIA_ORIGEN',
                receptoria_origen_direccion: 'Urquiza 123, Gualeguaychú',
                modalidad_destino: 'PUERTA_DEPOSITO_LAMDA_LP',
                seguro_modo: 'INCLUIDO_EN_TARIFA',
                plazo_transito_dias: 3
            })
        });
        assert.strictEqual(oA.status, 200);
        assert.strictEqual(oA.data.data.tramo_cotizado, 'RUTA_COMPLETA');

        // B: Retiro planta, descarga cabecera intermedia Soldati + seguro 1% sobre 1.500.000 = 15.000 neto
        const oB = await fetchJson(`${BASE}/api/public/pool/transporte/${tokB}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tarifa_base_neta: 55000,
                alicuota_iva: 21,
                modalidad_origen: 'RETIRO_EN_PLANTA',
                modalidad_destino: 'DESCARGA_CABECERA_INTERMEDIA',
                cabecera_intermedia_texto: 'Villa Soldati, CABA',
                seguro_modo: 'ADICIONAL_VALOR_DECLARADO',
                seguro_porcentaje: 1,
                plazo_transito_dias: 2
            })
        });
        assert.strictEqual(oB.status, 200);
        assert.strictEqual(oB.data.data.tramo_cotizado, 'TRAMO_1_ORIGEN_CABECERA', 'C2: debe auto-clasificarse como TRAMO_1');
        assert.strictEqual(Number(oB.data.data.seguro_monto_neto), 15000, 'C2: seguro 1% de 1.500.000 = 15.000');
        assert.strictEqual(Number(oB.data.data.monto_neto), 70000, 'C2: monto_neto = 55.000 + 15.000 = 70.000');

        // C: Tramo 2 Soldati -> Depósito LAMDA La Plata
        const oC = await fetchJson(`${BASE}/api/public/pool/transporte/${tokC}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tramo_cotizado: 'TRAMO_2_CABECERA_DESTINO',
                tarifa_base_neta: 25000,
                alicuota_iva: 21,
                modalidad_origen: 'RETIRO_EN_PLANTA',
                modalidad_destino: 'PUERTA_DEPOSITO_LAMDA_LP',
                seguro_modo: 'INCLUIDO_EN_TARIFA',
                plazo_transito_dias: 1
            })
        });
        assert.strictEqual(oC.status, 200);
        console.log('✅ C2 PASS — Compulsa multi-transporte, auto-clasificación Tramo 1 y seguro adicional exacto OK');

        // -------------------------------------------------------------------
        // C3: Comparativa + Confiabilidad + Adjudicación Combinada sin duplicar seguro
        // -------------------------------------------------------------------
        const detComp = await PoolCompulsa.obtenerDetalleCompulsaComparativa(pool, compCamp.id);
        assert.strictEqual(detComp.opciones_comparadas.length, 2, 'C3: debe comparar 1 directa vs 1 combinada');
        assert.strictEqual(detComp.mejor_opcion.tipo, 'COMBINADA_2_TRAMOS', 'C3: la combinada (95k neto) debe ganar a la directa (145k neto)');
        assert.strictEqual(detComp.mejor_opcion.neto_total, 95000, 'C3: neto combinado = 70.000 + 25.000 = 95.000');
        assert.strictEqual(detComp.mejor_opcion.seguro_neto, 15000);
        assert.ok(detComp.mejor_opcion.score_confiabilidad >= 90, 'C3: debe incluir índice de confiabilidad');

        const adj = await PoolCompulsa.adjudicarCompulsaFlete(pool, compCamp.id, {
            tipo_adjudicacion: 'COMBINADA_2_TRAMOS',
            cotizacion_tramo1_id: detComp.mejor_opcion.cotizacion_tramo1_id,
            cotizacion_tramo2_id: detComp.mejor_opcion.cotizacion_tramo2_id
        }, { tipo: 'LAMDA_ADMIN', id: 1, nombre: 'Test Ola2' });

        assert.strictEqual(adj.tramos_sincronizados.length, 2, 'C3: deben sincronizarse 2 tramos en pool_flete_tramos');
        const resTram = PoolOla1.resumirTramosFlete(adj.tramos_sincronizados);
        assert.strictEqual(resTram.neto_total, 95000, `C3: resumirTramosFlete NO debe duplicar el seguro (dio ${resTram.neto_total})`);
        assert.strictEqual(resTram.seguro_neto_total, 15000);

        const campPost = (await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1`, [camp.id])).rows[0];
        assert.strictEqual(Number(campPost.flete_multitramo_neto_total), 95000);
        assert.strictEqual(Number(campPost.flete_prorrateado_por_caja), 9500);

        const cotsEst = await pool.query(`SELECT id, estado FROM public.pool_flete_cotizaciones WHERE compulsa_id = $1`, [compCamp.id]);
        const aprobadas = cotsEst.rows.filter(r => r.estado === 'APROBADA').length;
        const rechazadas = cotsEst.rows.filter(r => r.estado === 'RECHAZADA').length;
        assert.strictEqual(aprobadas, 2, 'C3: deben quedar 2 cotizaciones APROBADAS en combinada');
        assert.strictEqual(rechazadas, 1, 'C3: la cara directa debe quedar RECHAZADA');

        // Verificar simulación Modo A y Modo B Ola 1 con el flete adjudicado
        const simA = PoolOla1.calcularEstructuraEconomicaOla1({
            modoFacturacionPool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            precioProdAnticipadoNeto: 150000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 10.5,
            tramosFlete: adj.tramos_sincronizados,
            cupoMinimoCajas: 10,
            comisionPorcentaje: 8
        });
        const simB = PoolOla1.calcularEstructuraEconomicaOla1({
            modoFacturacionPool: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA',
            precioProdAnticipadoNeto: 150000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 10.5,
            tramosFlete: adj.tramos_sincronizados,
            cupoMinimoCajas: 10,
            comisionPorcentaje: 8
        });
        assert.strictEqual(simA.flete_resumen.neto_total, 95000, 'C3: simA debe reflejar flete neto 95000 sin duplicar seguro');
        assert.strictEqual(simB.flete_resumen.neto_total, 95000, 'C3: simB debe reflejar flete neto 95000 sin duplicar seguro');
        assert.ok(simA.escalon_anticipado.cliente_final_caja > 0 && simB.escalon_anticipado.cliente_final_caja > 0);
        console.log('✅ C3 PASS — Ranking Directo vs Empalme + Adjudicación 2 tramos sin duplicar seguro + Ola 1 OK');

        // -------------------------------------------------------------------
        // C4: Modo Asumido por Productor (Puesto en LAMDA) vía Cloud-Safe PUT /ficha
        // -------------------------------------------------------------------
        const camp2Res = await pool.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                tipo_envase, peso_neto_caja_kg, peso_bruto_caja_kg, cupo_minimo_cajas, cupo_maximo_cajas,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete, comision_tipo, comision_valor
             ) VALUES ($1,$2,$3,'BORRADOR','Test Ola2 Propio','Nuez Pecán Propio','Caja 10 kg',10,10.6,10,10,160000,10.5,'PRODUCTOR','PORCENTAJE',8)
             RETURNING *`,
            [`POOL-O2P-${uniq}`, `pool-o2p-${uniq}`, prod.id]
        );
        const camp2 = camp2Res.rows[0];
        cleanup.campanaIds.push(camp2.id);

        const tokProd = await crearTokenAcceso(pool, {
            rol: 'PRODUCTOR_PORTAL',
            productorId: prod.id,
            campanaId: camp2.id,
            baseUrlOverride: BASE,
            destinatarioLabel: prod.nombre_marca
        });

        const putProp = await fetchJson(`${BASE}/api/public/pool/productor/${tokProd.token}/ficha`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                accion: 'ADJUDICAR_COMPULSA_FLETE',
                campana_id: camp2.id,
                tipo_adjudicacion: 'ASUMIDA_POR_PRODUCTOR',
                flete_incluido_neto: 0,
                nombre_transporte: 'Camioneta propia productor'
            })
        });
        assert.strictEqual(putProp.status, 200, `C4 falló: ${JSON.stringify(putProp.data)}`);
        const camp2Post = (await pool.query(`SELECT modo_contratacion_logistica FROM public.pool_campanas WHERE id = $1`, [camp2.id])).rows[0];
        assert.strictEqual(camp2Post.modo_contratacion_logistica, 'ASUME_PRODUCTOR_PUESTO_LAMDA');
        if (putProp.data.data?.compulsa?.id) cleanup.compulsaIds.push(putProp.data.data.compulsa.id);
        console.log('✅ C4 PASS — Productor declara entrega propia puesto en LAMDA (Cloud-Safe) OK');

        // -------------------------------------------------------------------
        // C5: Auditoría estática Cero wa.me / api.whatsapp.com / mailto:
        // -------------------------------------------------------------------
        const filesCheck = [
            'src/logistica/services/poolCompulsaTransporteService.js',
            'src/logistica/js/pool-mayorista.js',
            'src/logistica/pages/pool-mayorista.html',
            'b2b-portal/src/pages/PoolTransportePublico.jsx',
            'b2b-portal/src/pages/PoolProductorPublico.jsx'
        ];
        const forbiddenRe = /(?:wa\.me\/|api\.whatsapp\.com|mailto:)/i;
        for (const rel of filesCheck) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
            assert.strictEqual(forbiddenRe.test(content), false, `C5: Se encontró enlace prohibido en ${rel}`);
        }
        console.log('✅ C5 PASS — Cero wa.me / api.whatsapp.com / mailto: en archivos Ola 2 OK');

        console.log('\n🎉 SUITE OLA 2 COMPULSA TRANSPORTE: C1..C5 PASS (5/5)');
    } finally {
        const clientClean = await pool.connect().catch(() => null);
        if (clientClean) {
            try {
                await clientClean.query('BEGIN');
                await clientClean.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
                if (cleanup.campanaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`UPDATE public.pool_campanas SET cotizacion_flete_aprobada_id = NULL, compulsa_flete_activa_id = NULL WHERE id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                }
                if (cleanup.compulsaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_eventos_auditoria WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`UPDATE public.pool_flete_compulsas SET cotizacion_tramo1_id = NULL, cotizacion_tramo2_id = NULL WHERE id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_flete_cotizaciones WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_flete_compulsas WHERE id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                }
                if (cleanup.campanaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                }
                if (cleanup.productorIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = ANY($1::bigint[])`, [cleanup.productorIds]);
                    await clientClean.query(`DELETE FROM public.pool_flete_compulsas WHERE productor_id = ANY($1::bigint[])`, [cleanup.productorIds]);
                    await clientClean.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [cleanup.productorIds]);
                }
                if (cleanup.transportistaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_transportistas WHERE id = ANY($1::bigint[])`, [cleanup.transportistaIds]);
                }
                await clientClean.query('COMMIT');
            } catch (cleanErr) {
                await clientClean.query('ROLLBACK').catch(() => {});
                console.warn('⚠️ Cleanup parcial Ola2:', cleanErr.message);
            } finally {
                clientClean.release();
            }
        }
        await pool.end();
    }
})().catch((err) => {
    console.error('❌ FALLO SUITE OLA 2:', err);
    process.exit(1);
});
