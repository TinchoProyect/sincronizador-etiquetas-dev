#!/usr/bin/env node
'use strict';

/**
 * Suite E2E — Acceso Estable, Modo Espejo Pool (:3000) y Despacho sin Campaña (Estado Cero)
 *  E1 — Dos llamadas seguidas a /productores/:id/portal-token reutilizan el mismo token sin duplicar filas
 *  E2 — Regeneración explícita ({ regenerar: true }) revoca el token anterior (401) y crea uno nuevo activo
 *  E3 — Normalización :3000 -> :3005 en url_portal y despacho omnicanal sin campana_id (Estado Cero) OK en Lab
 *  E4 — Cero wa.me / api.whatsapp.com / mailto: en modo-espejo-pool.js, index.html y pool-mayorista.js
 */

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');

const BASE_LOG = 'http://127.0.0.1:3005';
const BASE_GW = 'http://127.0.0.1:3000';

async function fetchJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}

async function run() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    if (dbCheck.rows[0]?.db !== 'etiquetas_pruebas') {
        throw new Error(`Solo ejecutable en etiquetas_pruebas. Actual: ${dbCheck.rows[0]?.db}`);
    }
    await asegurarEsquemaPoolMayorista(pool, { force: true });

    let tempProdId = null;
    try {
        // E1: Reutilización exacta en Helnut's (seeded)
        const hRes = await pool.query(`SELECT id, portal_token_activo FROM public.pool_productores WHERE codigo = 'PROD-HELNUTS' LIMIT 1`);
        assert.strictEqual(hRes.rowCount, 1, 'E1: Helnut\'s debe existir (correr seed --reset antes)');
        const hid = Number(hRes.rows[0].id);

        const cntAntes = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM public.pool_tokens_acceso WHERE productor_id = $1 AND rol = 'PRODUCTOR_PORTAL'`, [hid])).rows[0].n);

        const call1 = await fetchJson(`${BASE_LOG}/api/logistica/pool/productores/${hid}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        assert.strictEqual(call1.status, 201, 'E1: call1 HTTP 201');
        assert.strictEqual(call1.json.data.token.token, 'demo_helnuts_portal_v2_2026', 'E1: reutiliza demo_helnuts_portal_v2_2026');
        assert.strictEqual(call1.json.data.token.reutilizado, true, 'E1: flag reutilizado=true');

        const call2 = await fetchJson(`${BASE_GW}/api/logistica/pool/productores/${hid}/portal-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        assert.strictEqual(call2.status, 201, 'E1/E3: call2 vía proxy :3000 HTTP 201');
        assert.strictEqual(call2.json.data.token.token, 'demo_helnuts_portal_v2_2026', 'E1: sigue siendo el mismo token');
        assert.ok(String(call2.json.data.token.url_portal).includes(':3005/pool/productor/demo_helnuts_portal_v2_2026'), `E3: url_portal debe normalizar a :3005 (vino ${call2.json.data.token.url_portal})`);

        const cntDesp = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM public.pool_tokens_acceso WHERE productor_id = $1 AND rol = 'PRODUCTOR_PORTAL'`, [hid])).rows[0].n);
        assert.strictEqual(cntDesp, cntAntes, 'E1: NO debe multiplicar filas en pool_tokens_acceso');

        // Confirmar que el endpoint público NO expone portal_token_activo
        const pubRes = await fetchJson(`${BASE_LOG}/api/public/pool/productor/demo_helnuts_portal_v2_2026`);
        assert.strictEqual(pubRes.status, 200);
        assert.strictEqual('portal_token_activo' in pubRes.json.data.productor, false, 'E1: portal_token_activo sanitizado');
        assert.strictEqual('portal_token_id' in pubRes.json.data.productor, false, 'E1: portal_token_id sanitizado');
        console.log('✅ E1 PASS — Token estable reutilizado sin duplicar filas y sanitizado en endpoint público OK');

        // E2: Regeneración explícita en productor temporal revoca el anterior
        const uniq = Date.now().toString().slice(-6);
        const tempProd = await PoolSvc.crearProductor(pool, {
            codigo: `PROD-ESP-${uniq}`,
            razon_social: `TEST ESPEJO ${uniq} S.A.`,
            nombre_marca: `Espejo Test ${uniq}`,
            cuit: `3072${uniq}5`.slice(0, 11)
        });
        tempProdId = Number(tempProd.id);
        const emit1 = await PoolV2.emitirPortalProductorToken(pool, tempProdId, { baseUrlOverride: 'http://localhost:3005' });
        const emit1Again = await PoolV2.emitirPortalProductorToken(pool, tempProdId, { baseUrlOverride: 'http://localhost:3005' });
        assert.strictEqual(emit1Again.token.token, emit1.token.token, 'E2: misma emisión sin regenerar');
        assert.strictEqual(emit1Again.token.reutilizado, true);

        const emit2 = await PoolV2.emitirPortalProductorToken(pool, tempProdId, { baseUrlOverride: 'http://localhost:3005', regenerar: true });
        assert.notStrictEqual(emit2.token.token, emit1.token.token, 'E2: regenerar crea token distinto');
        assert.strictEqual(emit2.token.reutilizado, false);

        const oldCheck = await fetchJson(`${BASE_LOG}/api/public/pool/productor/${emit1.token.token}`);
        assert.strictEqual(oldCheck.status, 401, 'E2: token anterior revocado -> HTTP 401');
        const newCheck = await fetchJson(`${BASE_LOG}/api/public/pool/productor/${emit2.token.token}`);
        assert.strictEqual(newCheck.status, 200, 'E2: token nuevo activo -> HTTP 200');
        console.log('✅ E2 PASS — Regeneración explícita revoca token anterior (401) y activa el nuevo (200) OK');

        // E3: Despacho omnicanal sin campana_id (Estado Cero) vía proxy :3000 -> :3005
        const disp = await fetchJson(`${BASE_GW}/api/logistica/pool/despachar-omnicanal`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                canales: { whatsapp: false, email: true },
                destinatarios_email: ['prueba-espejo@lamda.local'],
                asunto_email: 'Test Espejo Estado Cero',
                mensaje_email: 'Prueba de envío sin campaña',
                url_enlace: call2.json.data.token.url_portal,
                contexto_actor: 'PRODUCTOR_PORTAL'
            })
        });
        assert.strictEqual(disp.status, 200, `E3: despachar-omnicanal HTTP 200 (vino ${disp.status}: ${JSON.stringify(disp.json)})`);
        assert.strictEqual(disp.json.resultados?.email?.success, true, 'E3: email despachado/simulado OK');
        console.log('✅ E3 PASS — Proxy :3000 normaliza a :3005 y despacha omnicanal en Estado Cero OK');

        // E4: Cero wa.me / api.whatsapp.com / mailto:
        const forbiddenRe = /(?:wa\.me\/|api\.whatsapp\.com|mailto:)/i;
        for (const rel of [
            'src/app-etiquetas/js/modo-espejo-pool.js',
            'src/app-etiquetas/index.html',
            'src/logistica/js/pool-mayorista.js'
        ]) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
            assert.strictEqual(forbiddenRe.test(content), false, `E4: enlace prohibido en ${rel}`);
        }
        console.log('✅ E4 PASS — Cero wa.me / api.whatsapp.com / mailto: en archivos A+B+C OK');

        console.log('\n🎉 SUITE ACCESO ESTABLE & MODO ESPEJO: E1..E4 PASS (4/4)');
    } finally {
        if (tempProdId) {
            await pool.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = $1`, [tempProdId]).catch(() => {});
            await pool.query(`DELETE FROM public.pool_productores WHERE id = $1`, [tempProdId]).catch(() => {});
        }
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ FALLÓ verificarPoolAccesoEspejoEstableLab:', err);
    process.exit(1);
});
