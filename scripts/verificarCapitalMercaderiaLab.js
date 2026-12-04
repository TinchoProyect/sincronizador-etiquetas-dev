#!/usr/bin/env node
'use strict';

/**
 * Verificación Automatizada del Módulo 📊 Capital en Mercadería en Laboratorio (`etiquetas_pruebas`)
 * ---------------------------------------------------------------------------------------------------
 * Verifica:
 *  1. Sintaxis JS y reglas estáticas (sin wa.me/mailto:, runtime Cloud, acceso en menú principal).
 *  2. Cálculos contables vivos (5 bolsillos, IVA 10.5% + 21%, exclusión legacy/packs virtuales/mantenimiento).
 *  3. Endpoints HTTP reales (/vivo, POST /fotos x2, GET /fotos con deltas, GET /fotos/:id, GET /fotos/:id/csv).
 *  4. Consistencia exacta detalle congelado vs cabecera e invariancia absoluta de Regla N° 0.
 */

process.env.LAMDA_MODO_LABORATORIO = 'true';
process.env.DB_HOST = process.env.DB_HOST || 'localhost';
process.env.DB_PORT = process.env.DB_PORT || '5432';
process.env.DB_USER = process.env.DB_USER || 'postgres';
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'taKionga';

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const express = require('express');
const { execSync } = require('child_process');
const { getSharedPool } = require('../src/shared/pgPoolFactory');
const capitalService = require('../src/facturacion/services/capitalMercaderiaService');
const capitalRoutes = require('../src/facturacion/routes/capitalMercaderia');

const ROOT_DIR = path.join(__dirname, '..');

function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
}

function httpRequest(baseUrl, reqPath, method = 'GET', bodyObj = null) {
    return new Promise((resolve, reject) => {
        const url = new URL(reqPath, baseUrl);
        const payload = bodyObj ? JSON.stringify(bodyObj) : null;
        const req = http.request(url, {
            method,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
            }
        }, (res) => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function main() {
    console.log('==================================================================');
    console.log('🧪 VERIFICACIÓN MÓDULO CAPITAL EN MERCADERÍA (etiquetas_pruebas)');
    console.log('==================================================================');

    // 1. Chequeos de sintaxis y estáticos
    const jsFiles = [
        'src/facturacion/services/capitalMercaderiaService.js',
        'src/facturacion/controllers/capitalMercaderiaController.js',
        'src/facturacion/routes/capitalMercaderia.js',
        'src/facturacion/app.js',
        'src/facturacion/pages/capital-mercaderia.js',
        'scripts/verificarCapitalMercaderiaLab.js'
    ];
    for (const rel of jsFiles) {
        execSync(`node -c "${path.join(ROOT_DIR, rel)}"`, { stdio: 'pipe', windowsHide: true });
    }
    console.log(`✅ 1. Sintaxis JS validada (${jsFiles.length} archivos).`);

    const htmlPage = fs.readFileSync(path.join(ROOT_DIR, 'src/facturacion/pages/capital-mercaderia.html'), 'utf8');
    const jsPage = fs.readFileSync(path.join(ROOT_DIR, 'src/facturacion/pages/capital-mercaderia.js'), 'utf8');
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/app-etiquetas/index.html'), 'utf8');

    assert(htmlPage.includes('<script src="/lamda-cloud-runtime.js"></script>'), 'Falta lamda-cloud-runtime.js en capital-mercaderia.html');
    assert(htmlPage.includes('Monitor Patrimonial'), 'Falta título Monitor Patrimonial en capital-mercaderia.html');
    assert(htmlPage.includes('capital-mercaderia.js?v=20261204_v3'), 'Falta cache-buster v=20261204_v3 en capital-mercaderia.html');
    assert(!/wa\.me\/|api\.whatsapp\.com|mailto:/i.test(htmlPage + '\n' + jsPage), 'Prohibido usar wa.me/mailto: en vistas administrativas');
    assert(indexHtml.includes('http://localhost:3004/pages/capital-mercaderia.html') && indexHtml.includes('Monitor Patrimonial'), 'Falta acceso Monitor Patrimonial en menú principal index.html');
    console.log('✅ 2. Chequeos estáticos (runtime Cloud, 0 wa.me/mailto:, enlace Monitor Patrimonial) OK.');

    const pool = getSharedPool({ database: 'etiquetas_pruebas' });
    const createdIds = [];

    try {
        // 2. Snapshot Regla N° 0 antes
        const r0AntesRes = await pool.query(`
            SELECT COUNT(*)::int AS filas,
                   COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final,
                   COUNT(*) FILTER (WHERE COALESCE(disponible, false) = true)::int AS disponibles
            FROM public.bunker_lista_articulos
        `);
        const r0Antes = r0AntesRes.rows[0];

        // 3. Validación directa del servicio vivo (Disponibilidades + Clientes + Mercadería)
        const vivo = await capitalService.calcularMonitorVivoCapital(pool);
        assert(vivo && vivo.totales && vivo.resumen_patrimonial && vivo.disponibilidades && vivo.cuentas_por_cobrar, 'Respuesta inválida de calcularMonitorVivoCapital');
        assert(
            Math.abs((vivo.totales.neto_sin_iva + vivo.totales.iva_105 + vivo.totales.iva_21 + vivo.totales.iva_otros) - vivo.totales.total_con_iva) <= 0.02,
            'Descuadre fiscal en totales sanos'
        );
        const rp = vivo.resumen_patrimonial;
        assert.strictEqual(
            round2(rp.total_disponibilidades + rp.total_cuentas_por_cobrar + rp.total_mercaderia_neto),
            round2(rp.total_activos_patrimonial),
            'Descuadre en total_activos_patrimonial'
        );
        assert.strictEqual(
            round2(rp.total_disponibilidades + rp.total_cuentas_por_cobrar + rp.total_mercaderia_con_iva),
            round2(rp.total_activos_financiero),
            'Descuadre en total_activos_financiero'
        );
        assert.strictEqual(vivo.pasivos.habilitado, false);

        let sumBolsillosNeto = 0;
        const allSanoItems = [];
        for (const key of Object.keys(capitalService.BOLSILLOS_META)) {
            const b = vivo.bolsillos[key];
            assert(b, `Falta bolsillo ${key}`);
            assert(Math.abs((b.neto_sin_iva + b.iva_105 + b.iva_21 + b.iva_otros) - b.total_con_iva) <= 0.02, `Descuadre fiscal en bolsillo ${key}`);
            sumBolsillosNeto = round2(sumBolsillosNeto + b.neto_sin_iva);
            allSanoItems.push(...(vivo.items_por_bolsillo[key] || []));
        }
        assert(Math.abs(sumBolsillosNeto - vivo.totales.neto_sin_iva) <= 0.02, 'Suma de bolsillos != total neto sano');

        // Verificar exclusión de legacy, packs virtuales y negativos
        const codigosSano = new Set(allSanoItems.map((i) => i.codigo_o_id));
        for (const legacy of ['TT8x1M', 'NML2X5', 'ART-TEST', 'PAZx10']) {
            assert(!codigosSano.has(legacy), `Código legacy ${legacy} no debería estar en el monitor`);
        }
        for (const it of allSanoItems) {
            assert(it.cantidad > 0, `Ítem ${it.codigo_o_id} con cantidad <= 0 en capital sano`);
        }
        const ing102 = (vivo.items_por_bolsillo.INGREDIENTES_PLANTA || []).find((x) => x.codigo_o_id === '#102');
        assert(ing102 && Math.abs(ing102.cantidad - 4.28) < 0.01, `Ingrediente #102 en Lab debería estar en 4.28 kg (obtenido: ${ing102?.cantidad})`);

        console.log(
            `✅ 3. Monitor Patrimonial vivo: ActivosPat=${rp.total_activos_patrimonial} (Disp=${rp.total_disponibilidades} + Clientes=${rp.total_cuentas_por_cobrar} + MercNeto=${vivo.totales.neto_sin_iva}) | ActivosFin=${rp.total_activos_financiero}`
        );

        // 4. Pruebas HTTP end-to-end sobre Express efímero
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { req.db = pool; next(); });
        app.use('/facturacion/capital-mercaderia', capitalRoutes);

        const server = await new Promise((resolve) => {
            const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        try {
            const vivoRes = await httpRequest(baseUrl, '/facturacion/capital-mercaderia/vivo');
            assert.strictEqual(vivoRes.status, 200, 'GET /vivo debe devolver 200');
            const vivoJson = JSON.parse(vivoRes.body);
            assert.strictEqual(vivoJson.ok, true);

            // Foto 1
            const post1 = await httpRequest(baseUrl, '/facturacion/capital-mercaderia/fotos', 'POST', {
                periodo_etiqueta: '__TEST_FOTO_1__',
                tipo_captura: 'MANUAL',
                cotizacion_usd_referencia: 1200,
                nota: 'Foto prueba 1 automatizada',
                creado_por: 'TestLab'
            });
            assert.strictEqual(post1.status, 201, `POST foto 1 falló: ${post1.body}`);
            const f1 = JSON.parse(post1.body);
            createdIds.push(Number(f1.cabecera.id));

            // Foto 2
            const post2 = await httpRequest(baseUrl, '/facturacion/capital-mercaderia/fotos', 'POST', {
                periodo_etiqueta: '__TEST_FOTO_2__',
                tipo_captura: 'CIERRE_MENSUAL',
                cotizacion_usd_referencia: 1250,
                nota: 'Foto prueba 2 automatizada',
                creado_por: 'TestLab'
            });
            assert.strictEqual(post2.status, 201, `POST foto 2 falló: ${post2.body}`);
            const f2 = JSON.parse(post2.body);
            createdIds.push(Number(f2.cabecera.id));

            // Listado con comparación entre Foto 2 y Foto 1
            const listRes = await httpRequest(baseUrl, '/facturacion/capital-mercaderia/fotos');
            assert.strictEqual(listRes.status, 200);
            const listJson = JSON.parse(listRes.body);
            const f2Listed = listJson.fotos.find((x) => Number(x.id) === Number(f2.cabecera.id));
            assert(f2Listed, 'Foto 2 no encontrada en listado');
            assert.strictEqual(Number(f2Listed.foto_anterior_id), Number(f1.cabecera.id), 'Foto 2 debe compararse contra Foto 1');
            assert.strictEqual(f2Listed.delta_neto, 0, 'Sin movimientos entre fotos el delta_neto debe ser 0');
            assert(f2Listed.total_usd_neto > 0, 'Debe calcular total_usd_neto cuando hay TC USD');

            // Detalle congelado vs cabecera (Disponibilidades + Clientes + Mercadería)
            const detRes = await httpRequest(baseUrl, `/facturacion/capital-mercaderia/fotos/${f2.cabecera.id}`);
            assert.strictEqual(detRes.status, 200);
            const detJson = JSON.parse(detRes.body);
            const sumDetDisp = round2(
                detJson.detalles.filter((d) => d.bloque === 'DISPONIBILIDADES').reduce((acc, d) => acc + Number(d.subtotal_neto), 0)
            );
            const sumDetCli = round2(
                detJson.detalles.filter((d) => d.bloque === 'CUENTAS_POR_COBRAR' && d.bolsillo === 'CLIENTES_DEUDORES').reduce((acc, d) => acc + Number(d.subtotal_neto), 0)
            );
            const sumDetSanoNeto = round2(
                detJson.detalles.filter((d) => (d.bloque || 'MERCADERIA') === 'MERCADERIA' && d.bolsillo !== 'MANTENIMIENTO').reduce((acc, d) => acc + Number(d.subtotal_neto), 0)
            );
            const sumDetMantNeto = round2(
                detJson.detalles.filter((d) => (d.bloque || 'MERCADERIA') === 'MERCADERIA' && d.bolsillo === 'MANTENIMIENTO').reduce((acc, d) => acc + Number(d.subtotal_neto), 0)
            );
            assert(
                Math.abs(sumDetDisp - Number(detJson.cabecera.total_disponibilidades)) <= 0.02,
                `Diferencia disponibilidades detalle (${sumDetDisp}) vs cabecera (${detJson.cabecera.total_disponibilidades})`
            );
            assert(
                Math.abs(sumDetCli - Number(detJson.cabecera.total_cuentas_por_cobrar)) <= 0.02,
                `Diferencia clientes detalle (${sumDetCli}) vs cabecera (${detJson.cabecera.total_cuentas_por_cobrar})`
            );
            assert(
                Math.abs(sumDetSanoNeto - Number(detJson.cabecera.total_neto_sin_iva)) <= 0.02,
                `Diferencia entre suma detalles (${sumDetSanoNeto}) y cabecera (${detJson.cabecera.total_neto_sin_iva})`
            );
            assert(
                Math.abs(sumDetMantNeto - Number(detJson.cabecera.valor_mantenimiento_neto)) <= 0.02,
                'Diferencia mantenimiento detalle vs cabecera'
            );

            // Exportación CSV
            const csvRes = await httpRequest(baseUrl, `/facturacion/capital-mercaderia/fotos/${f2.cabecera.id}/csv`);
            assert.strictEqual(csvRes.status, 200);
            assert((csvRes.headers['content-type'] || '').includes('text/csv'), 'Content-Type CSV inválido');
            assert(csvRes.body.startsWith('\uFEFFbloque,bolsillo,codigo_o_id'), 'Falta BOM UTF-8 o encabezados CSV con bloque');
            const csvLines = csvRes.body.trim().split(/\r?\n/);
            assert.strictEqual(csvLines.length, detJson.detalles.length + 1, 'Cantidad de filas CSV no coincide con detalles');

            console.log(`✅ 4. Endpoints HTTP, 2 fotos comparadas, consistencia detalle/cabecera y CSV (${csvLines.length - 1} filas) OK.`);
        } finally {
            await new Promise((r) => server.close(r));
        }

        // 5. Limpiar fotos sintéticas y verificar invariancia Regla N° 0
        if (createdIds.length > 0) {
            await pool.query(`DELETE FROM public.finanzas_fotos_patrimoniales_cabecera WHERE id = ANY($1::bigint[])`, [createdIds]);
        }
        const r0DespuesRes = await pool.query(`
            SELECT COUNT(*)::int AS filas,
                   COALESCE(SUM(COALESCE(precio_final, 0)), 0)::numeric(18,4) AS suma_precio_final,
                   COUNT(*) FILTER (WHERE COALESCE(disponible, false) = true)::int AS disponibles
            FROM public.bunker_lista_articulos
        `);
        const r0Despues = r0DespuesRes.rows[0];
        assert.deepStrictEqual(r0Despues, r0Antes, 'Violación de Regla N° 0 en bunker_lista_articulos');
        console.log(`✅ 5. Regla N° 0 intacta (${r0Despues.filas} filas, ${r0Despues.disponibles} disponibles, suma=${r0Despues.suma_precio_final}).`);
        console.log('==================================================================');
        console.log('🎉 TODAS LAS VERIFICACIONES DEL MÓDULO PASARON CON ÉXITO.');
        console.log('==================================================================');
    } finally {
        if (createdIds.length > 0) {
            await pool.query(`DELETE FROM public.finanzas_fotos_patrimoniales_cabecera WHERE id = ANY($1::bigint[])`, [createdIds]).catch(() => {});
        }
        await pool.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [VERIFICACION-CAPITAL] Falló:', err);
    process.exit(1);
});
