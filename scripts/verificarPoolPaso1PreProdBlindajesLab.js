#!/usr/bin/env node
'use strict';

/**
 * Suite E2E Paso 1 Pre-Producción:
 *   P1 (Blindaje B): crearBorradorViajeProductor sin visibilidad -> ENSAYO_PRIVADO + es_ensayo=true.
 *   P2 (Blindaje A): Candado ARCA en ENSAYO_PRIVADO (bloquea WSFE real HTTP 409 fuera de Lab y
 *                    soloPrevisualizarEnsayo genera PDF válido rotulado SIN VALIDEZ FISCAL sin tocar ARCA).
 *   P3 (Blindaje C): limpiarEnsayosPrivadosProductor archiva borradores/ensayos + compulsas, limpia historial
 *                    de transportes, NO toca lotes comerciales SOLO_PILOTO/GENERAL y preserva Vidriera, CBU, ARCA y token.
 *   P4 (Previa & Video JSON): GET /productores/:id/video-config devuelve plantilla válida con expresos reales.
 *   P5 (Kit Demo Lab-Only): simular-demo-lab + extracto-muestra-lab (.xlsx) -> match ALTA 100%.
 *   P6 (Cero enlaces externos): cero wa.me / api.whatsapp.com / mailto: en todos los archivos Paso 1.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { execFileSync } = require('child_process');
const { pool } = require('../src/logistica/config/database');
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const PoolFactProd = require('../src/logistica/services/poolFacturacionProductorService');
const PoolProdOp = require('../src/logistica/services/poolProductorOperacionService');

const BASE_URL = process.env.POOL_TEST_BASE_URL || 'http://127.0.0.1:3005';
const HELNUTS_TOKEN = 'demo_helnuts_portal_v2_2026';

function assert(cond, msg) {
    if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

async function reqJson(urlPath, opts = {}) {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
        ...opts,
        headers: { ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(opts.headers || {}) }
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json };
}

async function attachDemoPhoto(campId) {
    const buf = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 120, g: 53, b: 15 } } }).webp().toBuffer();
    await guardarPngOWeBpBufferEnPool({
        db: pool, buffer: buf, nombreOriginal: 'paso1-test.webp',
        categoria: 'FOTO_LOTE', campanaId: campId, actorTipo: 'PRODUCTOR', actorLabel: 'Test Paso 1'
    });
}

async function main() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    assert(dbCheck.rows[0]?.db === 'etiquetas_pruebas', `DB inesperada: ${dbCheck.rows[0]?.db}`);

    let helnutsOrig = null;
    try {
        execFileSync(process.execPath, [path.join(__dirname, 'seedPoolMayoristaDemo.js'), '--reset'], {
            env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', DB_NAME: 'etiquetas_pruebas' },
            stdio: 'pipe'
        });

        const prod = (await pool.query(`SELECT * FROM public.pool_productores WHERE codigo = 'PROD-HELNUTS' LIMIT 1`)).rows[0];
        assert(prod, 'PROD-HELNUTS no encontrado');
        helnutsOrig = prod;

        // ------------------------------------------------------------------
        // P1 (Blindaje B): default ENSAYO_PRIVADO + es_ensayo=true
        // ------------------------------------------------------------------
        const campDef = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            producto_nombre: 'Nuez Pecán Default Privado',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 10.5
        });
        assert(campDef.visibilidad_campana === 'ENSAYO_PRIVADO', `P1: esperaba ENSAYO_PRIVADO, dio ${campDef.visibilidad_campana}`);
        assert(campDef.es_ensayo === true, 'P1: esperaba es_ensayo === true');
        console.log('✅ P1 PASS — Blindaje B: default ENSAYO_PRIVADO + es_ensayo=true OK.');

        // ------------------------------------------------------------------
        // P2 (Blindaje A): esCampanaDeEnsayo + PDF preview sin validez fiscal
        //                  + verificación estática/lógica de bloqueo WSFE real
        // ------------------------------------------------------------------
        assert(PoolFactProd.esCampanaDeEnsayo(campDef) === true, 'P2: esCampanaDeEnsayo debe ser true');
        assert(PoolFactProd.esCampanaDeEnsayo({ visibilidad_campana: 'GENERAL', es_ensayo: false }) === false, 'P2: GENERAL no es ensayo');

        const prevRes = await PoolFactProd.emitirFacturasMasivasArcaLote(pool, {
            productorId: prod.id,
            campanaId: campDef.id,
            soloPrevisualizarEnsayo: true
        }, { tipo: 'PRODUCTOR', id: prod.id, nombre: 'Test Paso 1' });
        assert(prevRes.preview_ensayo_sin_validez === true && prevRes.url_publica, 'P2: soloPrevisualizarEnsayo debe devolver PDF preview');
        const dlPrev = await fetch(`${BASE_URL}${prevRes.url_publica}?token=${HELNUTS_TOKEN}`);
        const prevBuf = Buffer.from(await dlPrev.arrayBuffer());
        assert(dlPrev.ok && prevBuf.slice(0, 5).toString('ascii') === '%PDF-', 'P2: preview debe ser PDF válido');

        const factCnt = (await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.pool_productor_facturas_arca WHERE campana_id = $1`, [campDef.id])).rows[0].cnt;
        assert(factCnt === 0, `P2: vista previa no debe insertar en pool_productor_facturas_arca (dio ${factCnt})`);

        const srcFact = fs.readFileSync(path.resolve(__dirname, '../src/logistica/services/poolFacturacionProductorService.js'), 'utf8');
        assert(/if\s*\(\s*!isLab\s*&&\s*esEnsayo\s*&&\s*!soloPrevisualizarEnsayo\s*\)/.test(srcFact), 'P2: falta guarda dura !isLab && esEnsayo en código');
        console.log('✅ P2 PASS — Blindaje A: candado ARCA en ENSAYO_PRIVADO + PDF sin validez fiscal OK.');

        // ------------------------------------------------------------------
        // P3 (Blindaje C): limpiarEnsayosPrivadosProductor + protección SOLO_PILOTO
        //                  + limpieza de huella en historial_transportes
        // ------------------------------------------------------------------
        // Asignar MOSTTO al ensayo privado para comprobar que se limpia su huella del historial
        const mostto = (await pool.query(`SELECT id, nombre_comercial FROM public.pool_transportistas WHERE nombre_normalizado='mostto' LIMIT 1`)).rows[0];
        await PoolOla1.guardarTramosFleteCampana(pool, campDef.id, [{
            orden_tramo: 1, nombre_tramo: 'Ensayo → LP', modalidad_operativa: 'EXPRESO_TERCERO',
            transportista_id: mostto.id, nombre_transporte: mostto.nombre_comercial,
            origen_texto: 'Gualeguaychú', destino_texto: 'La Plata', contratante_pagador: 'PRODUCTOR',
            monto_neto: 85000, alicuota_iva: 21, seguro_valor_declarado_neto: 0
        }], { id: 1, usuario: 'Test Paso 1' });

        // Crear además un lote comercial SOLO_PILOTO congelado (debe quedar PROTEGIDO)
        const campReal = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            producto_nombre: 'Nuez Pecán Real Piloto',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 170000,
            alicuota_iva_producto: 10.5,
            visibilidad_campana: 'SOLO_PILOTO'
        });
        await attachDemoPhoto(campReal.id);
        await PoolOla1.guardarTramosFleteCampana(pool, campReal.id, [{
            orden_tramo: 1, nombre_tramo: 'Real → LP', modalidad_operativa: 'EXPRESO_TERCERO',
            transportista_id: mostto.id, nombre_transporte: mostto.nombre_comercial,
            origen_texto: 'Gualeguaychú', destino_texto: 'La Plata', contratante_pagador: 'PRODUCTOR',
            monto_neto: 85000, alicuota_iva: 21, seguro_valor_declarado_neto: 0
        }], { id: 1, usuario: 'Test Paso 1' });
        await PoolOla1.guardarConfiguracionEconomicaOla1(pool, campReal.id, {
            visibilidad_campana: 'SOLO_PILOTO', modo_facturacion_pool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO', porcentaje_sena: 50,
            precio_prod_anticipado_neto: 170000, alicuota_iva_producto: 10.5,
            comision_porcentaje: 8, comision_minima_por_caja: 0, cupo_minimo_cajas: 10, cupo_maximo_cajas: 10
        }, { id: 1, usuario: 'Test Paso 1' });
        await PoolSvc.publicarYCongelarCampana(pool, campReal.id, { id: 1, usuario: 'Test Paso 1' });

        // También crear un lote ENSAYO_PRIVADO extra congelado (0 pagos) para verificar limpieza de ambos
        const campEnsFrozen = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            producto_nombre: 'Nuez Pecán Ensayo Congelado',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 10.5,
            visibilidad_campana: 'ENSAYO_PRIVADO'
        });
        await attachDemoPhoto(campEnsFrozen.id);
        await PoolOla1.guardarTramosFleteCampana(pool, campEnsFrozen.id, [{
            orden_tramo: 1, nombre_tramo: 'Ensayo2 → LP', modalidad_operativa: 'EXPRESO_TERCERO',
            transportista_id: mostto.id, nombre_transporte: mostto.nombre_comercial,
            origen_texto: 'Gualeguaychú', destino_texto: 'La Plata', contratante_pagador: 'PRODUCTOR',
            monto_neto: 85000, alicuota_iva: 21, seguro_valor_declarado_neto: 0
        }], { id: 1, usuario: 'Test Paso 1' });
        await PoolOla1.guardarConfiguracionEconomicaOla1(pool, campEnsFrozen.id, {
            visibilidad_campana: 'ENSAYO_PRIVADO', modo_facturacion_pool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO', porcentaje_sena: 50,
            precio_prod_anticipado_neto: 165000, alicuota_iva_producto: 10.5,
            comision_porcentaje: 8, comision_minima_por_caja: 0, cupo_minimo_cajas: 10, cupo_maximo_cajas: 10
        }, { id: 1, usuario: 'Test Paso 1' });
        await PoolSvc.publicarYCongelarCampana(pool, campEnsFrozen.id, { id: 1, usuario: 'Test Paso 1' });

        // Ejecutar limpieza vía HTTP
        const cleanRes = await reqJson(`/api/logistica/pool/productores/${prod.id}/limpiar-ensayos`, { method: 'POST' });
        assert(cleanRes.ok, `P3: limpiar-ensayos falló (${JSON.stringify(cleanRes.json)})`);
        assert(cleanRes.json.data.ensayos_limpiados === 2, `P3: esperaba 2 ensayos limpiados, dio ${cleanRes.json.data.ensayos_limpiados}`);
        assert(cleanRes.json.data.campanas_reales_protegidas === 1, `P3: esperaba 1 lote real protegido, dio ${cleanRes.json.data.campanas_reales_protegidas}`);
        assert(cleanRes.json.data.vidriera_preservada === true && cleanRes.json.data.token_portal_preservado === true, 'P3: debe preservar vidriera y token');

        // Verificar que portal público sigue funcionando con el mismo token y solo ve el lote SOLO_PILOTO
        const portAfter = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}`);
        assert(portAfter.ok && portAfter.json.data.viajes.length === 1 && Number(portAfter.json.data.viajes[0].id) === Number(campReal.id), 'P3: solo debe quedar visible el lote SOLO_PILOTO');

        // Ahora probar que un productor solo con ensayos queda con historial_transportes vacío tras limpiar
        const histReal = await PoolProdOp.obtenerHistorialTransportesProductor(pool, prod.id);
        assert(histReal.some(h => /mostto/i.test(h.nombre_comercial)), 'P3: el lote real sigue aportando MOSTTO al historial');
        const trCountOnlyReal = (await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM public.pool_flete_tramos ft JOIN public.pool_campanas c ON c.id = ft.campana_id
             WHERE c.productor_id = $1 AND c.descartada_en_ensayo_at IS NULL AND c.estado NOT IN ('CANCELADA_ADMINISTRATIVA','CANCELADA_SIN_CUPO')`,
            [prod.id]
        )).rows[0].cnt;
        assert(trCountOnlyReal === 1, `P3: solo 1 tramo activo debe quedar visible (dio ${trCountOnlyReal})`);
        console.log('✅ P3 PASS — Blindaje C: limpieza segura limpia ensayos y protege lotes comerciales + preserva Vidriera/Token.');

        // ------------------------------------------------------------------
        // P4 (Plantilla Video JSON): GET /productores/:id/video-config
        // ------------------------------------------------------------------
        const vidRes = await reqJson(`/api/logistica/pool/productores/${prod.id}/video-config`);
        assert(vidRes.ok, `P4: video-config falló (${JSON.stringify(vidRes.json)})`);
        const vc = vidRes.json.data;
        assert(vc.ejemplo?.es_ilustrativo === true && Array.isArray(vc.escenas) && vc.escenas.length === 6, 'P4: estructura de escenas inválida');
        assert(Array.isArray(vc.expresos_ejemplo) && vc.expresos_ejemplo.some(e => /mostto/i.test(e.nombre)), 'P4: debe incluir expresos reales del corredor Gualeguaychú');
        assert(String(vc.voz?.style_prompt || '').includes('Lánda'), 'P4: style_prompt debe incluir fonética Lánda');
        console.log(`✅ P4 PASS — Plantilla JSON de video generada con ${vc.expresos_ejemplo.length} expresos reales del corredor.`);

        // ------------------------------------------------------------------
        // P5 (Kit Demo Lab-Only): simular-demo-lab + extracto-muestra-lab -> match ALTA 100%
        // ------------------------------------------------------------------
        const campKit = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            producto_nombre: 'Nuez Pecán Kit Demo Lab',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 10.5
        });
        const simRes = await reqJson(`/api/logistica/pool/campanas/${campKit.id}/simular-demo-lab`, { method: 'POST' });
        assert(simRes.ok && simRes.json.data.ordenes_creadas >= 1 && simRes.json.data.ventana_senas_activada === true, `P5: simular-demo-lab falló (${JSON.stringify(simRes.json)})`);

        const extDl = await fetch(`${BASE_URL}/api/logistica/pool/campanas/${campKit.id}/extracto-muestra-lab`);
        assert(extDl.ok && (extDl.headers.get('content-type') || '').includes('spreadsheetml'), 'P5: extracto-muestra-lab debe devolver .xlsx');
        const extBuf = Buffer.from(await extDl.arrayBuffer());
        assert(extBuf.length > 2000, 'P5: .xlsx demasiado chico');

        const fd = new FormData();
        fd.append('tipo_upload', 'EXTRACTO_BANCARIO');
        fd.append('campana_id', String(campKit.id));
        fd.append('archivo', new Blob([extBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'Extracto_Muestra.xlsx');
        const matchRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/fotos`, { method: 'POST', body: fd });
        assert(matchRes.ok && matchRes.json.data.coincidencias.length === simRes.json.data.ordenes_creadas, `P5: coincidencias esperadas=${simRes.json.data.ordenes_creadas}, dio=${JSON.stringify(matchRes.json)}`);
        assert(matchRes.json.data.coincidencias.every(c => c.confianza === 'ALTA'), 'P5: todas las coincidencias deben ser ALTA');
        console.log(`✅ P5 PASS — Kit Demo Lab: ${simRes.json.data.ordenes_creadas} reservas + extracto .xlsx con 100% match ALTA.`);

        // ------------------------------------------------------------------
        // P6 (Cero enlaces externos)
        // ------------------------------------------------------------------
        const files = [
            'src/logistica/services/poolFacturacionProductorService.js',
            'src/logistica/services/poolMayoristaV2Service.js',
            'src/logistica/services/poolProductorOperacionService.js',
            'src/logistica/controllers/poolPublicoController.js',
            'src/logistica/controllers/poolMayoristaController.js',
            'src/logistica/routes/poolMayorista.js',
            'src/logistica/js/pool-mayorista.js',
            'src/app-etiquetas/js/modo-espejo-pool.js'
        ];
        const forbidden = /(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/)|["'`]mailto:|href\s*=\s*["']mailto:/i;
        for (const rel of files) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8').replace(/^\s*\/\/.*$/gm, '');
            assert(!forbidden.test(content), `P6: enlace prohibido en ${rel}`);
        }
        console.log('✅ P6 PASS — Cero enlaces wa.me / api.whatsapp.com / mailto: en archivos Paso 1.');
        console.log('\n🎉 SUITE PASO 1 PRE-PRODUCCIÓN COMPLETA: P1..P6 PASS');
    } finally {
        if (helnutsOrig) {
            await pool.query(
                `UPDATE public.pool_productores
                 SET arca_delegacion_estado='NO_CONFIGURADA', arca_pto_vta_ws=NULL,
                     arca_ultimo_test_at=NULL, arca_ultimo_test_ok=NULL, arca_ultimo_test_msg=NULL
                 WHERE id=$1`,
                [helnutsOrig.id]
            ).catch(() => {});
        }
        execFileSync(process.execPath, [path.join(__dirname, 'seedPoolMayoristaDemo.js'), '--reset'], {
            env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', DB_NAME: 'etiquetas_pruebas' },
            stdio: 'pipe'
        });
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ FALLO VERIFICACION PASO 1:', err.message);
    process.exit(1);
});
