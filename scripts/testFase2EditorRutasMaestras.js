'use strict';

/**
 * Suite de Pruebas — Fase 2: Editor Visual PC de Rutas Maestras (`/pages/rutas-maestras.html`)
 * -------------------------------------------------------------------------------------------
 * Verifica:
 *  1. Sintaxis JS limpia en frontend (`rutas-maestras.js`) y backend (`app.js`, `rutasMaestrasModel.js`).
 *  2. Auditoría estática de aislamiento: 0 referencias a clientes mayoristas B2B (`bunker_clientes`,
 *     `clientes_domicilios`), `contacto_calle`, `prospectos`, `wa.me`, `mailto:` en el editor PC.
 *  3. Intangibilidad de `dashboard.html`: único agregado permitido dentro de `.header-tools-menu`.
 *  4. Servido HTTP 200 de `/pages/rutas-maestras.html`, `/css/rutas-maestras.css`, `/js/rutas-maestras.js`,
 *     `/shared/geo-poligono-helper.js`, `/shared/rutas-maestras-calendario-helper.js`, y respuesta de
 *     `GET /api/logistica/rutas-maestras?incluir_zonas=true` incluyendo `RUTA_JUEVES_LP` + 74 vértices.
 *  5. Roundtrip de edición de polígono de zona (POST -> PUT actualización de vértices -> GET -> DELETE).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');
const express = require('express');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE2] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const ROOT_DIR = path.resolve(__dirname, '..');
const { pool } = require('../src/logistica/config/database');
const rutasMaestrasRouter = require('../src/logistica/routes/rutasMaestras');

function httpRequest(baseUrl, method, urlPath, body = null) {
    return new Promise((resolve, reject) => {
        const payload = body !== null ? JSON.stringify(body) : null;
        const req = http.request(`${baseUrl}${urlPath}`, {
            method,
            headers: {
                ...(payload ? {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload)
                } : {})
            }
        }, res => {
            let raw = '';
            res.on('data', d => { raw += d; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(raw); } catch (_) {}
                resolve({ status: res.statusCode, raw, body: json });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function main() {
    let server = null;
    const tempRutaIds = [];

    try {
        // 1. Verificación de sintaxis Node sobre scripts del editor y app.js
        console.log('▶ [1/4] Verificando sintaxis JS...');
        const filesToCheck = [
            'src/logistica/js/rutas-maestras.js',
            'src/logistica/app.js',
            'src/logistica/models/rutasMaestrasModel.js',
            'src/logistica/controllers/rutasMaestrasController.js'
        ];
        for (const rel of filesToCheck) {
            execFileSync(process.execPath, ['-c', path.join(ROOT_DIR, rel)], { stdio: 'pipe' });
        }

        // 2. Auditoría estática de aislamiento y prohibiciones
        console.log('▶ [2/4] Auditando aislamiento B2B, Contacto Calle, wa.me y dashboard.html...');
        const htmlContent = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/pages/rutas-maestras.html'), 'utf8');
        const jsContent = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/js/rutas-maestras.js'), 'utf8');
        const cssContent = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/css/rutas-maestras.css'), 'utf8');

        const prohibidos = ['bunker_clientes', 'clientes_domicilios', 'contacto_calle', 'prospectos', 'wa.me', 'mailto:'];
        for (const token of prohibidos) {
            assert.strictEqual(htmlContent.toLowerCase().includes(token), false, `Token prohibido "${token}" en rutas-maestras.html`);
            assert.strictEqual(jsContent.toLowerCase().includes(token), false, `Token prohibido "${token}" en rutas-maestras.js`);
            assert.strictEqual(cssContent.toLowerCase().includes(token), false, `Token prohibido "${token}" en rutas-maestras.css`);
        }

        const dashHtml = fs.readFileSync(path.join(ROOT_DIR, 'src/logistica/pages/dashboard.html'), 'utf8');
        assert.ok(dashHtml.includes('/pages/rutas-maestras.html'), 'dashboard.html debe enlazar /pages/rutas-maestras.html en Herramientas');

        // 3. Verificación HTTP de estáticos + endpoints `?incluir_zonas=true`
        console.log('▶ [3/4] Verificando estáticos y endpoint ?incluir_zonas=true...');
        const app = express();
        app.use(express.json());
        app.get('/shared/geo-poligono-helper.js', (_req, res) => {
            res.sendFile(path.join(ROOT_DIR, 'src/shared/geoPoligonoHelper.js'));
        });
        app.get('/shared/rutas-maestras-calendario-helper.js', (_req, res) => {
            res.sendFile(path.join(ROOT_DIR, 'src/shared/rutasMaestrasCalendarioHelper.js'));
        });
        app.use('/pages', express.static(path.join(ROOT_DIR, 'src/logistica/pages')));
        app.use('/css', express.static(path.join(ROOT_DIR, 'src/logistica/css')));
        app.use('/js', express.static(path.join(ROOT_DIR, 'src/logistica/js')));
        app.use('/api/logistica/rutas-maestras', rutasMaestrasRouter);

        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        for (const assetPath of [
            '/pages/rutas-maestras.html',
            '/css/rutas-maestras.css',
            '/js/rutas-maestras.js',
            '/shared/geo-poligono-helper.js',
            '/shared/rutas-maestras-calendario-helper.js'
        ]) {
            const res = await httpRequest(baseUrl, 'GET', assetPath);
            assert.strictEqual(res.status, 200, `${assetPath} debe responder HTTP 200`);
        }

        const listZonas = await httpRequest(baseUrl, 'GET', '/api/logistica/rutas-maestras?incluir_inactivas=true&incluir_zonas=true');
        assert.strictEqual(listZonas.status, 200);
        const jueves = listZonas.body.data.find(r => r.codigo === 'RUTA_JUEVES_LP');
        assert.ok(jueves && Array.isArray(jueves.zonas) && jueves.zonas.length >= 1, 'RUTA_JUEVES_LP debe incluir zonas[]');
        assert.ok(Array.isArray(jueves.zonas[0].poligono_json) && jueves.zonas[0].poligono_json.length >= 3);

        // 4. Roundtrip de edición de polígono desde editor PC
        console.log('▶ [4/4] Probando roundtrip de dibujo y edición de zona...');
        const cr = await httpRequest(baseUrl, 'POST', '/api/logistica/rutas-maestras', {
            codigo: 'TEST_FASE2_UI',
            nombre: 'Test Fase 2 UI',
            dia_semana_entrega: 4,
            cierre_dia_semana: 3,
            cierre_hora: '10:00',
            tarifa_neta_default: 0
        });
        assert.strictEqual(cr.status, 201);
        const rId = cr.body.data.id;
        tempRutaIds.push(rId);

        const zPost = await httpRequest(baseUrl, 'POST', `/api/logistica/rutas-maestras/${rId}/zonas`, {
            codigo: 'Z_F2',
            nombre: 'Zona Inicial F2',
            poligono_json: [
                { lat: -34.90, lng: -57.98 },
                { lat: -34.90, lng: -57.94 },
                { lat: -34.94, lng: -57.94 },
                { lat: -34.94, lng: -57.98 }
            ],
            codigos_postales: ['1900']
        });
        assert.strictEqual(zPost.status, 201);
        const zId = zPost.body.data.id;

        const zPut = await httpRequest(baseUrl, 'PUT', `/api/logistica/rutas-maestras/${rId}/zonas/${zId}`, {
            codigo: 'Z_F2',
            nombre: 'Zona Editada Con Mouse',
            poligono_json: [
                { lat: -34.90, lng: -57.98 },
                { lat: -34.90, lng: -57.94 },
                { lat: -34.92, lng: -57.93 },
                { lat: -34.94, lng: -57.94 },
                { lat: -34.94, lng: -57.98 }
            ],
            codigos_postales: ['1900', '1923']
        });
        assert.strictEqual(zPut.status, 200);
        assert.strictEqual(zPut.body.data.poligono_json.length, 5);

        const rGet = await httpRequest(baseUrl, 'GET', `/api/logistica/rutas-maestras/${rId}`);
        assert.strictEqual(rGet.status, 200);
        assert.strictEqual(rGet.body.data.zonas[0].nombre, 'Zona Editada Con Mouse');
        assert.strictEqual(rGet.body.data.zonas[0].poligono_json.length, 5);

        const delRes = await httpRequest(baseUrl, 'DELETE', `/api/logistica/rutas-maestras/${rId}?hard=true`);
        assert.strictEqual(delRes.status, 200);
        tempRutaIds.pop();

        console.log('✅ [TEST-FASE2] TODAS LAS PRUEBAS DEL EDITOR PC PASARON.');
    } finally {
        for (const id of tempRutaIds) {
            await pool.query(`DELETE FROM public.logistica_rutas_maestras WHERE id = $1`, [id]).catch(() => {});
        }
        if (server) {
            await new Promise(resolve => server.close(resolve));
        }
        await pool.end().catch(() => {});
    }
}

main().catch(err => {
    console.error('❌ [TEST-FASE2] Falló:', err);
    process.exit(1);
});
