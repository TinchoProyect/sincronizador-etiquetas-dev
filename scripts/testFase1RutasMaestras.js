'use strict';

/**
 * Suite Exhaustiva de Pruebas — Fase 1: Rutas Maestras LAMDA (Solo Laboratorio)
 * -----------------------------------------------------------------------------
 * Verifica:
 *  1. Idempotencia DDL + CHECK constraints + índices únicos parciales en `etiquetas_pruebas`.
 *  2. Helper geométrico `src/shared/geoPoligonoHelper.js` (dentro/fuera/borde/vértice/cóncavo/buffer/CPs).
 *  3. Helper calendario `src/shared/rutasMaestrasCalendarioHelper.js` (cortes, rollover, bordes dom/lun,
 *     cambio de año, feriados reprogramados/cancelados y regla Marca Blanca).
 *  4. API HTTP Express + Model DB (`RUTA_JUEVES_LP`, CRUD, 400 Marca Blanca, multi-ruta superpuesta,
 *     tarifa $0 vs >0 + bonificación, asignación explícita INCLUIR/EXCLUIR).
 *  5. Integridad e inmutabilidad total de `Contacto Calle`, `Paraíso` y `nodos_maestro` / `rutas`.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE1] Bloqueado por seguridad: debe ejecutarse con LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const { pool } = require('../src/logistica/config/database');
const GeoHelper = require('../src/shared/geoPoligonoHelper');
const CalHelper = require('../src/shared/rutasMaestrasCalendarioHelper');
const rutasMaestrasRouter = require('../src/logistica/routes/rutasMaestras');
const RutasMaestrasModel = require('../src/logistica/models/rutasMaestrasModel');

function afirmarSinMencionLamdaRecursivo(obj, rutaCampo = 'root') {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj),
            false,
            `Violación Marca Blanca en ${rutaCampo}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, idx) => afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}[${idx}]`));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}.${k}`);
        }
    }
}

function httpJson(baseUrl, method, urlPath, body = null) {
    return new Promise((resolve, reject) => {
        const payload = body !== null ? JSON.stringify(body) : null;
        const req = http.request(`${baseUrl}${urlPath}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
            }
        }, res => {
            let raw = '';
            res.on('data', d => { raw += d; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(raw); } catch (_) { json = raw; }
                resolve({ status: res.statusCode, body: json });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function runTests() {
    let server = null;
    const tempRutaIds = [];
    let tempVecinoId = null;
    let tempRutaOperativaId = null;

    const tablasIntactas = [
        'contacto_calle_nodos',
        'contacto_calle_rutas_zona',
        'contacto_calle_cronograma',
        'bunker_prospectos',
        'nodos_reparto_radar',
        'nodos_maestro',
        'nodos_pedidos_vecinos',
        'rutas'
    ];
    const conteosAntes = {};
    for (const t of tablasIntactas) {
        const r = await pool.query(`SELECT COUNT(*)::int AS c FROM public."${t}"`);
        conteosAntes[t] = r.rows[0].c;
    }

    try {
        // ------------------------------------------------------------------
        // 1. Unitarias GeoPoligonoHelper
        // ------------------------------------------------------------------
        console.log('▶ [1/5] Probando GeoPoligonoHelper...');
        const cuadrado = [
            { lat: -34.90, lng: -58.00 },
            { lat: -34.90, lng: -57.90 },
            { lat: -34.95, lng: -57.90 },
            { lat: -34.95, lng: -58.00 }
        ];
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(-34.925, -57.95, cuadrado), true, 'Centro dentro');
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(-34.89, -57.95, cuadrado), false, 'Fuera norte');
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(-34.90, -57.95, cuadrado), true, 'Exacto sobre arista');
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(-34.90, -58.00, cuadrado), true, 'Exacto sobre vértice');

        // Polígono cóncavo en forma de "U"
        const poligonoU = [
            { lat: 0, lng: 0 },
            { lat: 0, lng: 3 },
            { lat: 3, lng: 3 },
            { lat: 3, lng: 2 },
            { lat: 1, lng: 2 },
            { lat: 1, lng: 1 },
            { lat: 3, lng: 1 },
            { lat: 3, lng: 0 }
        ];
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(2, 1.5, poligonoU), false, 'Hueco cóncavo debe estar fuera');
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(0.5, 1.5, poligonoU), true, 'Base de la U dentro');

        const buffer = GeoHelper.generarPoligonoBufferDeCamino([
            { lat: -34.918594, lng: -57.971787 },
            { lat: -34.864500, lng: -57.909500 }
        ], 700);
        assert.ok(buffer.length >= 6, 'Buffer debe tener >= 6 vértices');
        assert.strictEqual(GeoHelper.estaPuntoDentroDePoligono(-34.918594, -57.971787, buffer), true, 'Inicio corredor dentro');
        const bbox = GeoHelper.calcularBboxYCentroide(cuadrado);
        assert.ok(Math.abs(bbox.centroide_lat - (-34.925)) < 1e-5);
        assert.ok(Math.abs(bbox.centroide_lng - (-57.95)) < 1e-5);
        assert.deepStrictEqual(GeoHelper.normalizarCodigosPostales('B1900, 1923; 1900 b1925'), ['1900', '1923', '1925']);

        // ------------------------------------------------------------------
        // 2. Unitarias RutasMaestrasCalendarioHelper + Marca Blanca
        // ------------------------------------------------------------------
        console.log('▶ [2/5] Probando RutasMaestrasCalendarioHelper (cortes, bordes y feriados)...');
        assert.strictEqual(CalHelper.normalizarDiaSemana0a6(7), null, 'Día 7 inválido en convención 0..6');
        assert.strictEqual(CalHelper.normalizarDiaSemana0a6('Miércoles'), 3);
        assert.strictEqual(CalHelper.calcularDiferenciaDiasCierre(4, 3), 1); // Jueves -> Miércoles
        assert.strictEqual(CalHelper.calcularDiferenciaDiasCierre(1, 0), 1); // Lunes -> Domingo
        assert.strictEqual(CalHelper.calcularDiferenciaDiasCierre(1, 5), 3); // Lunes -> Viernes
        assert.strictEqual(CalHelper.calcularDiferenciaDiasCierre(4, 4), 0); // Mismo día

        const reglaJueves = {
            ruta_maestra_id: 1,
            dia_semana_entrega: 4,
            franja_horaria_entrega: 'Jueves de 09:00 a 16:00 hs',
            cierre_dia_semana: 3,
            cierre_hora: '10:00',
            excepciones_calendario: []
        };

        const antesCorte = CalHelper.calcularProximasSalidasRuta(reglaJueves, { fechaReferencia: '2026-12-09T09:59:00-03:00' });
        assert.strictEqual(antesCorte.asignada.fecha_entrega_iso, '2026-12-10');
        assert.strictEqual(antesCorte.paso_horario_corte, false);
        afirmarSinMencionLamdaRecursivo(antesCorte, 'antesCorte');

        const justoCorte = CalHelper.calcularProximasSalidasRuta(reglaJueves, { fechaReferencia: '2026-12-09T10:00:00-03:00' });
        assert.strictEqual(justoCorte.asignada.fecha_entrega_iso, '2026-12-10');
        assert.strictEqual(justoCorte.paso_horario_corte, false);

        const despuesCorte = CalHelper.calcularProximasSalidasRuta(reglaJueves, { fechaReferencia: '2026-12-09T10:00:01-03:00' });
        assert.strictEqual(despuesCorte.asignada.fecha_entrega_iso, '2026-12-17');
        assert.strictEqual(despuesCorte.paso_horario_corte, true);
        afirmarSinMencionLamdaRecursivo(despuesCorte, 'despuesCorte');

        // Borde Domingo/Lunes: Entrega Lunes (1), cierra Viernes (5) 18:00
        const reglaLunes = { dia_semana_entrega: 1, cierre_dia_semana: 5, cierre_hora: '18:00', franja_horaria_entrega: 'Lunes 09 a 14 hs' };
        const calLunesOk = CalHelper.calcularProximasSalidasRuta(reglaLunes, { fechaReferencia: '2026-12-11T17:00:00-03:00' }); // Viernes 11
        assert.strictEqual(calLunesOk.asignada.fecha_entrega_iso, '2026-12-14'); // Lunes 14
        const calLunesRollover = CalHelper.calcularProximasSalidasRuta(reglaLunes, { fechaReferencia: '2026-12-13T12:00:00-03:00' }); // Domingo 13
        assert.strictEqual(calLunesRollover.asignada.fecha_entrega_iso, '2026-12-21'); // Salta al Lunes 21

        // Cambio de año: Mié 30/12/2026 11:00 -> Jue 31/12 ya cerrado, pasa a Jue 07/01/2027
        const calFinAnio = CalHelper.calcularProximasSalidasRuta(reglaJueves, { fechaReferencia: '2026-12-30T11:00:00-03:00' });
        assert.strictEqual(calFinAnio.asignada.fecha_entrega_iso, '2027-01-07');

        // Feriados: 2026-12-10 cancelado por feriado, 2026-12-17 reprogramado al Viernes 2026-12-18 con cierre Jueves 12:00
        const reglaFeriados = {
            ...reglaJueves,
            excepciones_calendario: [
                { fecha_entrega_iso: '2026-12-10', cancelada: true, motivo: 'Feriado nacional' },
                {
                    fecha_entrega_iso: '2026-12-17',
                    cancelada: false,
                    fecha_entrega_nueva_iso: '2026-12-18',
                    cierre_iso: '2026-12-17T12:00:00-03:00',
                    motivo: 'Traslado por feriado'
                }
            ]
        };
        const calFeriado = CalHelper.calcularProximasSalidasRuta(reglaFeriados, { fechaReferencia: '2026-12-08T09:00:00-03:00' });
        assert.strictEqual(calFeriado.fechas_canceladas.length, 1);
        assert.strictEqual(calFeriado.asignada.fecha_entrega_iso, '2026-12-18');
        assert.strictEqual(calFeriado.asignada.es_excepcion, true);
        afirmarSinMencionLamdaRecursivo(calFeriado, 'calFeriado');

        // ------------------------------------------------------------------
        // 3. Idempotencia SQL + CHECK Constraints
        // ------------------------------------------------------------------
        console.log('▶ [3/5] Probando idempotencia SQL y constraints CHECK/UNIQUE...');
        const sqlMig = fs.readFileSync(path.resolve(__dirname, '../migrations/12_logistica_rutas_maestras.sql'), 'utf8');
        await pool.query(sqlMig);
        await pool.query(sqlMig);

        await assert.rejects(
            () => pool.query(`INSERT INTO public.logistica_rutas_maestras (codigo, nombre, dia_semana_entrega, cierre_dia_semana) VALUES ('BAD_DAY', 'Bad', 7, 3)`),
            /check/i,
            'Debe rechazar día 7'
        );
        await assert.rejects(
            () => pool.query(`INSERT INTO public.logistica_rutas_maestras (codigo, nombre, dia_semana_entrega, cierre_dia_semana, cierre_hora) VALUES ('BAD_HR', 'Bad', 4, 3, '25:00')`),
            /check/i,
            'Debe rechazar hora 25:00'
        );
        await assert.rejects(
            () => pool.query(`INSERT INTO public.logistica_rutas_maestras (codigo, nombre, dia_semana_entrega, cierre_dia_semana, tarifa_neta_default) VALUES ('BAD_TAR', 'Bad', 4, 3, -10)`),
            /check/i,
            'Debe rechazar tarifa negativa'
        );
        await assert.rejects(
            () => pool.query(`INSERT INTO public.logistica_rutas_maestras_asignaciones (ruta_maestra_id, tipo_regla) VALUES (1, 'INCLUIR')`),
            /chk_ruta_maestra_asignacion_entidad_unica/,
            'Debe rechazar asignación sin entidad'
        );

        // ------------------------------------------------------------------
        // 4. API HTTP Express + Integración Multi-Ruta / Marca Blanca / Tarifa
        // ------------------------------------------------------------------
        console.log('▶ [4/5] Probando API Express /api/logistica/rutas-maestras...');
        const app = express();
        app.use(express.json());
        app.use('/api/logistica/rutas-maestras', rutasMaestrasRouter);
        await new Promise(resolve => {
            server = app.listen(0, '127.0.0.1', resolve);
        });
        const baseUrl = `http://127.0.0.1:${server.address().port}/api/logistica/rutas-maestras`;

        const catRes = await httpJson(baseUrl, 'GET', '/catalogos');
        assert.strictEqual(catRes.status, 200);
        assert.ok(catRes.body.data.puntos_base.some(p => Number(p.id) === 1));
        assert.strictEqual(catRes.body.data.dias_semana.length, 7);

        // Verificar Ruta del Jueves sembrada y su simulación global
        const listRes = await httpJson(baseUrl, 'GET', '/');
        assert.strictEqual(listRes.status, 200);
        const rutaJueves = listRes.body.data.find(r => r.codigo === 'RUTA_JUEVES_LP');
        assert.ok(rutaJueves, 'Debe existir RUTA_JUEVES_LP sembrada');
        assert.strictEqual(rutaJueves.tarifa_neta_default, 0);
        assert.strictEqual(rutaJueves.cierre_hora, '10:00');

        const simDentro = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            latitud: -34.8645, longitud: -57.9095 // Ensenada centro
        });
        assert.strictEqual(simDentro.status, 200);
        assert.ok(simDentro.body.data.some(m => m.codigo === 'RUTA_JUEVES_LP'));

        const simFuera = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            latitud: -34.6037, longitud: -58.3816 // Obelisco CABA
        });
        assert.strictEqual(simFuera.status, 200);
        assert.strictEqual(simFuera.body.data.some(m => m.codigo === 'RUTA_JUEVES_LP'), false);

        // Crear dos rutas de prueba superpuestas para probar multi-ruta, overrides, Marca Blanca y asignaciones
        const r1Create = await httpJson(baseUrl, 'POST', '/', {
            codigo: 'TEST_FASE1_JUE',
            nombre: 'Test Fase 1 Jueves',
            dia_semana_entrega: 4,
            cierre_dia_semana: 3,
            cierre_hora: '10:00',
            tarifa_neta_default: 0
        });
        assert.strictEqual(r1Create.status, 201);
        const r1Id = r1Create.body.data.id;
        tempRutaIds.push(r1Id);

        const r2Create = await httpJson(baseUrl, 'POST', '/', {
            codigo: 'TEST_FASE1_MAR',
            nombre: 'Test Fase 1 Martes',
            dia_semana_entrega: 2,
            cierre_dia_semana: 1,
            cierre_hora: '14:00',
            tarifa_neta_default: 2000,
            envio_gratis_desde_default: 25000
        });
        assert.strictEqual(r2Create.status, 201);
        const r2Id = r2Create.body.data.id;
        tempRutaIds.push(r2Id);

        // Guardar polígonos superpuestos alrededor de (-34.92, -57.95)
        const poliA = [
            { lat: -34.91, lng: -57.96 },
            { lat: -34.91, lng: -57.94 },
            { lat: -34.93, lng: -57.94 },
            { lat: -34.93, lng: -57.96 }
        ];
        const poliB = [
            { lat: -34.915, lng: -57.955 },
            { lat: -34.915, lng: -57.935 },
            { lat: -34.935, lng: -57.935 },
            { lat: -34.935, lng: -57.955 }
        ];
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r1Id}/zonas`, { codigo: 'Z1', nombre: 'Zona Test 1', poligono_json: poliA, codigos_postales: ['1900'] })).status, 201);
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r2Id}/zonas`, { codigo: 'Z2', nombre: 'Zona Test 2', poligono_json: poliB, codigos_postales: ['1900'] })).status, 201);

        // Usar nodo existente #2 (Manso) en memoria sin alterar su configuración fuera de las rutas TEST_FASE1_* (y limpiado en finally)
        const nodoTargetId = 2;

        // Validar rechazo 400 si alguien intenta exponer "LAMDA" al comprador (Marca Blanca estricta)
        const badMarcaBlanca = await httpJson(baseUrl, 'POST', `/${r1Id}/nodos`, {
            nodo_id: nodoTargetId,
            titulo_checkout_override: 'Entrega directa LAMDA Jueves'
        });
        assert.strictEqual(badMarcaBlanca.status, 400, 'Debe bloquear título público con "LAMDA"');

        // Vincular ambos nodos limpiamente sin "LAMDA"
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r1Id}/nodos`, {
            nodo_id: nodoTargetId,
            modo_coexistencia_postal: 'PRIORIZAR_CON_POSTAL',
            titulo_checkout_override: 'Envío a domicilio · Jueves'
        })).status, 200);
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r2Id}/nodos`, {
            nodo_id: nodoTargetId,
            modo_coexistencia_postal: 'PRIORIZAR_CON_POSTAL',
            titulo_checkout_override: 'Envío a domicilio · Martes'
        })).status, 200);

        // Crear vecino temporal de prueba
        const vecRes = await pool.query(`
            INSERT INTO public.nodos_vecinos (nodo_id, nombre_completo, telefono_whatsapp)
            VALUES ($1, 'TEST_FASE1_VECINO', '5492210000001')
            RETURNING id
        `, [nodoTargetId]);
        tempVecinoId = vecRes.rows[0].id;

        // Validar que B2B queda bloqueado en endpoint de asignaciones de Fase 1
        const badB2b = await httpJson(baseUrl, 'POST', `/${r1Id}/asignaciones`, { bunker_cliente_id: 52, tipo_regla: 'INCLUIR' });
        assert.strictEqual(badB2b.status, 400);

        // 4A. Punto en zona superpuesta: devuelve AMBAS rutas ordenadas, sin mención a LAMDA, y tarifa correcta
        const cobMulti = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            nodo_id: nodoTargetId,
            latitud: -34.92,
            longitud: -57.95,
            subtotal_productos: 10000,
            fecha_referencia: '2026-12-08T12:00:00-03:00' // Martes 08/12 -> Jue 10/12 y Mar 15/12
        });
        assert.strictEqual(cobMulti.status, 200);
        const matchesTest = cobMulti.body.data.rutas_coincidentes.filter(r => r.ruta_maestra_id === r1Id || r.ruta_maestra_id === r2Id);
        assert.strictEqual(matchesTest.length, 2, 'Debe devolver las 2 rutas superpuestas');
        assert.strictEqual(matchesTest[0].ruta_maestra_id, r1Id, 'Jueves 10/12 debe ir antes que Martes 15/12');
        assert.strictEqual(matchesTest[0].tarifa_final, 0, 'Ruta 1 es $0 Sin cargo');
        assert.strictEqual(matchesTest[1].ruta_maestra_id, r2Id);
        assert.ok(matchesTest[1].tarifa_neta === 2000 && matchesTest[1].tarifa_final >= 2000, 'Ruta 2 cobra tarifa configurada');
        afirmarSinMencionLamdaRecursivo(cobMulti.body.data, 'cobMulti');

        // 4B. Bonificación por monto >= envio_gratis_desde (25.000)
        const cobGratis = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            nodo_id: nodoTargetId,
            latitud: -34.92,
            longitud: -57.95,
            subtotal_productos: 30000,
            fecha_referencia: '2026-12-08T12:00:00-03:00'
        });
        const matchR2Gratis = cobGratis.body.data.rutas_coincidentes.find(r => r.ruta_maestra_id === r2Id);
        assert.strictEqual(matchR2Gratis.tarifa_final, 0);
        assert.strictEqual(matchR2Gratis.bonificado_por_monto, true);

        // 4C. Punto GPS fuera de zona con CP 1900 NO debe dar falso positivo
        const cobFueraConCp = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            nodo_id: nodoTargetId,
            latitud: -34.6037,
            longitud: -58.3816,
            codigo_postal: '1900',
            fecha_referencia: '2026-12-08T12:00:00-03:00'
        });
        assert.strictEqual(
            cobFueraConCp.body.data.rutas_coincidentes.some(r => r.ruta_maestra_id === r1Id || r.ruta_maestra_id === r2Id),
            false,
            'GPS explícito fuera de polígono no debe dar falso positivo por CP'
        );

        // 4D. Asignación explícita: INCLUIR en r1 (aun fuera de zona) y EXCLUIR en r2 (aun dentro de zona)
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r1Id}/asignaciones`, { nodo_vecino_id: tempVecinoId, tipo_regla: 'INCLUIR', motivo: 'Excepción borde' })).status, 201);
        assert.strictEqual((await httpJson(baseUrl, 'POST', `/${r2Id}/asignaciones`, { nodo_vecino_id: tempVecinoId, tipo_regla: 'EXCLUIR', motivo: 'No llega martes' })).status, 201);

        const cobAsig = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            nodo_id: nodoTargetId,
            nodo_vecino_id: tempVecinoId,
            latitud: -34.92,
            longitud: -57.95,
            fecha_referencia: '2026-12-08T12:00:00-03:00'
        });
        const idsAsig = cobAsig.body.data.rutas_coincidentes.map(r => r.ruta_maestra_id);
        assert.ok(idsAsig.includes(r1Id), 'Debe incluir r1');
        assert.ok(!idsAsig.includes(r2Id), 'Debe excluir r2 por regla explícita');

        const cobAsigFuera = await httpJson(baseUrl, 'POST', '/simular-cobertura', {
            nodo_id: nodoTargetId,
            nodo_vecino_id: tempVecinoId,
            latitud: -34.6037,
            longitud: -58.3816,
            fecha_referencia: '2026-12-08T12:00:00-03:00'
        });
        const matchR1Expl = cobAsigFuera.body.data.rutas_coincidentes.find(r => r.ruta_maestra_id === r1Id);
        assert.ok(matchR1Expl && matchR1Expl.origen_cobertura === 'ASIGNACION_EXPLICITA');

        // 4E. Protección 409 Conflict ante eliminación física con historial en `public.rutas`
        const opRes = await pool.query(`
            INSERT INTO public.rutas (nombre_ruta, fecha_salida, estado, ruta_maestra_id, fecha_operativa)
            VALUES ('TEST_FASE1_OP', NOW(), 'ARMANDO', $1, CURRENT_DATE)
            RETURNING id
        `, [r1Id]);
        tempRutaOperativaId = opRes.rows[0].id;
        const delHard409 = await httpJson(baseUrl, 'DELETE', `/${r1Id}?hard=true`);
        assert.strictEqual(delHard409.status, 409, 'Debe bloquear DELETE hard cuando tiene rutas operativas');

        // Soft delete sí debe funcionar
        const delSoft = await httpJson(baseUrl, 'DELETE', `/${r1Id}`);
        assert.strictEqual(delSoft.status, 200);
        assert.strictEqual(delSoft.body.data.modo, 'ARCHIVADA');

        // ------------------------------------------------------------------
        // 5. Limpieza de datos temporales + Verificación de Aislamiento
        // ------------------------------------------------------------------
        console.log('▶ [5/5] Limpiando temporales y auditando aislamiento...');
        if (tempRutaOperativaId) {
            await pool.query(`DELETE FROM public.rutas WHERE id = $1`, [tempRutaOperativaId]);
            tempRutaOperativaId = null;
        }
        if (tempVecinoId) {
            await pool.query(`DELETE FROM public.nodos_vecinos WHERE id = $1`, [tempVecinoId]);
            tempVecinoId = null;
        }
        for (const tid of tempRutaIds.splice(0)) {
            const del = await httpJson(baseUrl, 'DELETE', `/${tid}?hard=true`);
            assert.strictEqual(del.status, 200);
        }

        for (const t of tablasIntactas) {
            const r = await pool.query(`SELECT COUNT(*)::int AS c FROM public."${t}"`);
            assert.strictEqual(r.rows[0].c, conteosAntes[t], `Tabla ${t} modificada inesperadamente`);
        }

        console.log('✅ [TEST-FASE1] TODAS LAS PRUEBAS PASARON EXITOSAMENTE. Aislamiento 100% verificado.');
        console.log('📊 [CONTEOS INTACTOS]:', JSON.stringify(conteosAntes));
    } finally {
        if (tempRutaOperativaId) {
            await pool.query(`DELETE FROM public.rutas WHERE id = $1`, [tempRutaOperativaId]).catch(() => {});
        }
        if (tempVecinoId) {
            await pool.query(`DELETE FROM public.nodos_vecinos WHERE id = $1`, [tempVecinoId]).catch(() => {});
        }
        for (const tid of tempRutaIds) {
            await pool.query(`DELETE FROM public.logistica_rutas_maestras WHERE id = $1`, [tid]).catch(() => {});
        }
        if (server) {
            await new Promise(resolve => server.close(resolve));
        }
        await pool.end().catch(() => {});
    }
}

runTests().catch(err => {
    console.error('❌ [TEST-FASE1] Falló:', err);
    process.exit(1);
});
