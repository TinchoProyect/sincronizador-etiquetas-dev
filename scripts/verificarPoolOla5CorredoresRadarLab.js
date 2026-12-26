#!/usr/bin/env node
'use strict';

/**
 * Suite E2E Ola 5 — Directorio Inteligente por Corredor + Radar de Fuentes Públicas
 * Verifica R1..R5 sobre etiquetas_pruebas y :3005, con limpieza total en finally.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/logistica/config/database');
const PoolRadar = require('../src/logistica/services/poolRadarTransportesService');

const BASE_URL = process.env.POOL_TEST_BASE_URL || 'http://127.0.0.1:3005';
const HELNUTS_TOKEN = 'demo_helnuts_portal_v2_2026';

function assert(cond, msg) {
    if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

async function reqJson(urlPath, opts = {}) {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
        ...opts,
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json };
}

async function main() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    assert(dbCheck.rows[0]?.db === 'etiquetas_pruebas', `DB inesperada: ${dbCheck.rows[0]?.db}`);

    const createdCampIds = [];
    const createdCompIds = [];
    const createdTranspIds = [];
    let bogdanOrig = null;
    let lmOrig = null;
    let mosttoOrig = null;

    try {
        // Guardar estado original de Bogdan, Expreso LM y MOSTTO para restaurar limpio
        const tInit = await pool.query(`SELECT * FROM public.pool_transportistas WHERE nombre_normalizado IN ('bogdan','lm','mostto')`);
        bogdanOrig = tInit.rows.find(r => r.nombre_normalizado === 'bogdan');
        lmOrig = tInit.rows.find(r => r.nombre_normalizado === 'lm');
        mosttoOrig = tInit.rows.find(r => r.nombre_normalizado === 'mostto');
        assert(bogdanOrig && lmOrig && mosttoOrig, 'Faltan transportistas curados de Gualeguaychú (Migración 51).');

        // ------------------------------------------------------------------
        // R1: Corredor Gualeguaychú curado en Portal Productor (sin .demo.ar ni Cuyo Sur)
        // ------------------------------------------------------------------
        const pRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}`);
        assert(pRes.ok && pRes.json?.success, `GET portal productor falló: HTTP ${pRes.status}`);
        const d = pRes.json.data;
        const corr = d.transportistas_corredor || [];
        const otros = d.transportistas_otros || [];
        const corrNorms = corr.map(t => t.nombre_normalizado);
        const otrosNorms = otros.map(t => t.nombre_normalizado);

        assert(corrNorms.includes('mostto'), 'R1: falta MOSTTO en corredor Gualeguaychú');
        assert(corrNorms.includes('bogdan'), 'R1: falta Bogdan en corredor Gualeguaychú');
        assert(corrNorms.includes('cruzdelsur'), 'R1: falta Cruz del Sur en corredor Gualeguaychú');
        assert(corrNorms.includes('lm'), 'R1: falta Expreso LM en corredor Gualeguaychú');
        assert(!corrNorms.includes('cuyosur'), 'R1: Expreso Cuyo Sur NO debe aparecer en corredor Gualeguaychú');
        assert(otrosNorms.includes('cuyosur'), 'R1: Expreso Cuyo Sur debe quedar en transportistas_otros');
        for (const t of corr) {
            assert(!String(t.email || '').includes('.demo.ar'), `R1: email .demo.ar residual en ${t.nombre_comercial}`);
            assert(String(t.telefono_whatsapp || '') !== '5493446000002', `R1: teléfono ficticio residual en ${t.nombre_comercial}`);
        }
        assert(String(corr.find(t => t.nombre_normalizado === 'bogdan')?.direccion_cabecera_intermedia || '').includes('Soldati'), 'R1: Bogdan debe informar CTC Villa Soldati');
        console.log('✅ R1 PASS — Corredor Gualeguaychú curado (4 expresos reales, sin .demo.ar, Cuyo Sur plegado en otros).');

        // ------------------------------------------------------------------
        // R2: Anti-duplicados ("Mostto" / "Transporte Mostto" → reutiliza MOSTTO existente)
        // ------------------------------------------------------------------
        const countBefore = await pool.query(`SELECT COUNT(*)::int AS c FROM public.pool_transportistas`);
        const matchMostto = await PoolRadar.buscarTransporteExistentePorNombre(pool, 'Mostto');
        assert(matchMostto && Number(matchMostto.id) === Number(mosttoOrig.id), 'R2: buscarTransporteExistentePorNombre("Mostto") debe hallar MOSTTO canónico');
        const matchMostto2 = await PoolRadar.buscarTransporteExistentePorNombre(pool, 'Transporte Mostto S.R.L.');
        assert(matchMostto2 && Number(matchMostto2.id) === Number(mosttoOrig.id), 'R2: buscarTransporteExistentePorNombre("Transporte Mostto S.R.L.") debe hallar MOSTTO canónico');

        // Crear compulsa independiente como Helnut's e invitar "Mostto" por nombre libre
        const compRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'ABRIR_COMPULSA_FLETE',
                modo_contratacion_logistica: 'CONTRATA_PRODUCTOR_CON_COMPULSA',
                cajas_estimadas: 10
            })
        });
        assert(compRes.ok && compRes.json?.data?.compulsa?.id, `R2: abrir compulsa falló: ${JSON.stringify(compRes.json)}`);
        const compId = Number(compRes.json.data.compulsa.id);
        createdCompIds.push(compId);

        const invDupRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'INVITAR_TRANSPORTES_COMPULSA',
                compulsa_id: compId,
                transportistas: [{ nombre_transporte: 'Mostto', crear_en_padron: true }],
                tramo_cotizado: 'RUTA_COMPLETA'
            })
        });
        assert(invDupRes.ok, `R2: invitar Mostto falló: ${JSON.stringify(invDupRes.json)}`);
        const inv0 = invDupRes.json.data.invitaciones[0];
        assert(Number(inv0.cotizacion.transportista_id) === Number(mosttoOrig.id), 'R2: invitación por nombre "Mostto" debe reutilizar ID canónico');

        const countAfter = await pool.query(`SELECT COUNT(*)::int AS c FROM public.pool_transportistas`);
        assert(countAfter.rows[0].c === countBefore.rows[0].c, `R2: se creó un duplicado (${countBefore.rows[0].c} -> ${countAfter.rows[0].c})`);
        console.log('✅ R2 PASS — Detector anti-duplicados reutiliza MOSTTO canónico sin insertar filas repetidas.');

        // ------------------------------------------------------------------
        // R3: Gobernanza de aporte del productor (no pisa oficial hasta validación LAMDA)
        // ------------------------------------------------------------------
        const telAportadoBogdan = '5493446998877';
        const invBogdan = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'INVITAR_TRANSPORTES_COMPULSA',
                compulsa_id: compId,
                transportistas: [{
                    transportista_id: Number(bogdanOrig.id),
                    contacto_aportado_whatsapp: telAportadoBogdan
                }],
                tramo_cotizado: 'TRAMO_1_ORIGEN_CABECERA'
            })
        });
        assert(invBogdan.ok, `R3: invitar Bogdan con aporte falló: ${JSON.stringify(invBogdan.json)}`);
        assert(invBogdan.json.data.invitaciones[0].telefono_whatsapp === telAportadoBogdan, 'R3: el WA aportado debe aplicarse de inmediato a la compulsa actual');

        const bCheck = await pool.query(`SELECT telefono_whatsapp, tiene_aporte_pendiente, contacto_aportado_productor_json FROM public.pool_transportistas WHERE id = $1`, [bogdanOrig.id]);
        assert(bCheck.rows[0].telefono_whatsapp === bogdanOrig.telefono_whatsapp, 'R3: NO debe pisar el teléfono oficial de Bogdan antes de validación LAMDA');
        assert(bCheck.rows[0].tiene_aporte_pendiente === true, 'R3: tiene_aporte_pendiente debe quedar TRUE');
        assert(bCheck.rows[0].contacto_aportado_productor_json?.telefono_whatsapp === telAportadoBogdan, 'R3: contacto_aportado_productor_json debe guardar el WA propuesto');

        // Descartar aporte desde Torre LAMDA
        const descRes = await reqJson(`/api/logistica/pool/transportistas/${bogdanOrig.id}/validar-aporte`, {
            method: 'POST',
            body: JSON.stringify({ accion: 'DESCARTAR' })
        });
        assert(descRes.ok, `R3: validar-aporte DESCARTAR falló: HTTP ${descRes.status}`);
        const bAfterDesc = await pool.query(`SELECT telefono_whatsapp, tiene_aporte_pendiente FROM public.pool_transportistas WHERE id = $1`, [bogdanOrig.id]);
        assert(bAfterDesc.rows[0].telefono_whatsapp === bogdanOrig.telefono_whatsapp && bAfterDesc.rows[0].tiene_aporte_pendiente === false, 'R3: DESCARTAR debe limpiar pendiente preservando oficial');

        // Campo vacío en Expreso LM → se completa, marca origen APORTADO_POR_PRODUCTOR y pendiente TRUE
        const lmAporte = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'APORTAR_CONTACTO_TRANSPORTE',
                transportista_id: Number(lmOrig.id),
                telefono_whatsapp: '3446554433'
            })
        });
        assert(lmAporte.ok && lmAporte.json.data.completo_campo_vacio === true, 'R3: aporte en campo vacío de LM debe completarlo');
        const lmCheck = await pool.query(`SELECT telefono_whatsapp, origen_dato, tiene_aporte_pendiente FROM public.pool_transportistas WHERE id = $1`, [lmOrig.id]);
        assert(
            lmCheck.rows[0].telefono_whatsapp === '5493446554433'
            && lmCheck.rows[0].origen_dato === 'APORTADO_POR_PRODUCTOR'
            && lmCheck.rows[0].tiene_aporte_pendiente === true,
            `R3: LM debe tener WA normalizado, origen APORTADO_POR_PRODUCTOR y pendiente TRUE (obtenido: ${JSON.stringify(lmCheck.rows[0])})`
        );

        // Descartar aporte sobre campo vacío de LM → debe restaurar NULL y origen_dato CURADO_PUBLICO
        const lmDesc = await reqJson(`/api/logistica/pool/transportistas/${lmOrig.id}/validar-aporte`, {
            method: 'POST',
            body: JSON.stringify({ accion: 'DESCARTAR' })
        });
        assert(lmDesc.ok, `R3: validar-aporte DESCARTAR LM falló: HTTP ${lmDesc.status}`);
        const lmAfterDesc = await pool.query(`SELECT telefono_whatsapp, origen_dato, tiene_aporte_pendiente FROM public.pool_transportistas WHERE id = $1`, [lmOrig.id]);
        assert(
            lmAfterDesc.rows[0].telefono_whatsapp === null
            && lmAfterDesc.rows[0].origen_dato === 'CURADO_PUBLICO'
            && lmAfterDesc.rows[0].tiene_aporte_pendiente === false,
            `R3: DESCARTAR sobre LM debe restaurar telefono=null y CURADO_PUBLICO (obtenido: ${JSON.stringify(lmAfterDesc.rows[0])})`
        );
        console.log('✅ R3 PASS — Aporte productor aplicado inmediato en compulsa, oficial preservado y rollback limpio en DESCARTAR.');

        // ------------------------------------------------------------------
        // R4: Radar público (CORREDOR_ORIGEN + TRAMO_2_CABA_LP) e incorporación aprobada
        // ------------------------------------------------------------------
        const radOrigen = await reqJson(`/api/logistica/pool/transportistas/radar-publico`, {
            method: 'POST',
            body: JSON.stringify({ localidad: 'Gualeguaychú', provincia: 'Entre Ríos', tipo_busqueda: 'CORREDOR_ORIGEN', usar_ia: false })
        });
        assert(radOrigen.ok && Array.isArray(radOrigen.json.data.candidatos) && radOrigen.json.data.candidatos.length >= 4, 'R4: radar CORREDOR_ORIGEN debe traer al menos 4 candidatos');
        assert(radOrigen.json.data.candidatos.some(c => c.nombre_normalizado === 'mostto' && c.ya_existe === true), 'R4: radar debe marcar MOSTTO como ya_existe=true');

        const radT2 = await reqJson(`/api/logistica/pool/transportistas/radar-publico`, {
            method: 'POST',
            body: JSON.stringify({ localidad: 'Villa Soldati', provincia: 'CABA', tipo_busqueda: 'TRAMO_2_CABA_LP', usar_ia: false })
        });
        assert(radT2.ok && radT2.json.data.candidatos.some(c => c.rol_ruta === 'ULTIMA_MILLA_CABA_LP'), 'R4: radar TRAMO_2_CABA_LP debe sugerir última milla CABA -> LP');

        const incRes = await reqJson(`/api/logistica/pool/transportistas/incorporar-radar`, {
            method: 'POST',
            body: JSON.stringify({
                candidatos: [{
                    nombre_comercial: 'Radar Prueba E2E Express',
                    razon_social: 'Radar Prueba E2E S.R.L.',
                    corredor_codigo: 'LITORAL_ENTRE_RIOS',
                    provincias_origen: ['Entre Ríos'],
                    localidades_origen: ['Gualeguaychú'],
                    rol_ruta: 'ULTIMA_MILLA_CABA_LP',
                    llega_puerta_la_plata: true,
                    origen_dato: 'RADAR_IA_APROBADO'
                }]
            })
        });
        assert(incRes.ok && incRes.json.data.incorporados.length === 1, 'R4: incorporar-radar debe insertar candidato aprobado');
        const newRadId = Number(incRes.json.data.incorporados[0].id);
        createdTranspIds.push(newRadId);
        console.log('✅ R4 PASS — Radar público (Corredor + Tramo 2) e incorporación humana verificados.');

        // ------------------------------------------------------------------
        // R5: Cero wa.me / api.whatsapp.com / mailto: en archivos Pool Ola 5
        // ------------------------------------------------------------------
        const filesToScan = [
            'src/logistica/services/poolRadarTransportesService.js',
            'src/logistica/services/poolMayoristaService.js',
            'src/logistica/services/poolCompulsaTransporteService.js',
            'src/logistica/services/poolMayoristaV2Service.js',
            'src/logistica/controllers/poolPublicoController.js',
            'src/logistica/controllers/poolMayoristaController.js',
            'src/logistica/routes/poolMayorista.js',
            'src/logistica/pages/pool-mayorista.html',
            'src/logistica/js/pool-mayorista.js',
            'b2b-portal/src/pages/PoolProductorPublico.jsx'
        ];
        const forbidden = /(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/)|["'`]mailto:|href\s*=\s*["']mailto:/i;
        for (const rel of filesToScan) {
            const abs = path.resolve(__dirname, '..', rel);
            const content = fs.readFileSync(abs, 'utf8');
            const sinComentarios = content.replace(/^\s*\/\/.*$/gm, '');
            assert(!forbidden.test(sinComentarios), `R5: enlace prohibido detectado en ${rel}`);
        }
        console.log('✅ R5 PASS — Cero enlaces wa.me / api.whatsapp.com / mailto: en archivos Ola 5.');

        console.log('\n🎉 OLA 5 SUITE COMPLETA: R1..R5 PASS');
    } finally {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            if (createdCompIds.length > 0) {
                await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE compulsa_id = ANY($1::bigint[])`, [createdCompIds]);
                await client.query(`DELETE FROM public.pool_tokens_acceso WHERE compulsa_id = ANY($1::bigint[])`, [createdCompIds]);
                await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE compulsa_id = ANY($1::bigint[])`, [createdCompIds]);
                await client.query(`DELETE FROM public.pool_flete_compulsas WHERE id = ANY($1::bigint[])`, [createdCompIds]);
            }
            if (createdCampIds.length > 0) {
                await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [createdCampIds]);
            }
            if (createdTranspIds.length > 0) {
                await client.query(`DELETE FROM public.pool_transportistas WHERE id = ANY($1::bigint[])`, [createdTranspIds]);
            }
            if (bogdanOrig) {
                await client.query(
                    `UPDATE public.pool_transportistas
                     SET telefono_whatsapp = $2, email = $3, origen_dato = $4,
                         contacto_aportado_productor_json = NULL, tiene_aporte_pendiente = FALSE
                     WHERE id = $1`,
                    [bogdanOrig.id, bogdanOrig.telefono_whatsapp, bogdanOrig.email, bogdanOrig.origen_dato]
                );
            }
            if (lmOrig) {
                await client.query(
                    `UPDATE public.pool_transportistas
                     SET telefono_whatsapp = $2, email = $3, origen_dato = $4,
                         contacto_aportado_productor_json = NULL, tiene_aporte_pendiente = FALSE
                     WHERE id = $1`,
                    [lmOrig.id, lmOrig.telefono_whatsapp, lmOrig.email, lmOrig.origen_dato]
                );
            }
            await client.query(
                `DELETE FROM public.pool_eventos_auditoria
                 WHERE tipo_evento IN ('CONTACTO_TRANSPORTE_APORTADO_PRODUCTOR','CONTACTO_TRANSPORTE_APORTE_APROBADO','CONTACTO_TRANSPORTE_APORTE_DESCARTADO','RADAR_TRANSPORTES_INCORPORADOS')
                   AND created_at > NOW() - INTERVAL '5 minutes'`
            );
            await client.query('COMMIT');
        } catch (cleanErr) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('Cleanup error:', cleanErr.message);
        } finally {
            client.release();
        }
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ FALLO VERIFICACION OLA 5:', err.message);
    process.exit(1);
});
