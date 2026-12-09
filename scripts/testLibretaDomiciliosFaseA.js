'use strict';

/**
 * Suite Exhaustiva E2E — Fase A: Libreta Multi-Domicilio 1-Toque + Franja Horaria Estructurada
 * ------------------------------------------------------------------------------------------
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Limpia en `finally` todos los fixtures sintéticos (jamás toca NB-1005 ni nodos reales).
 */

const assert = require('assert');
const http = require('http');
const path = require('path');
const express = require('express');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-LIBRETA-FASE-A] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const FranjaHelper = require('../src/shared/franjaHorariaHelper');
const libretaService = require('../src/produccion/services/nodosLibretaDomiciliosService');

const SLUG_PULPHA = 'pulpha';
const TEL_TEST = '2215558844';
const PIN_CASA = { lat: -34.9214, lng: -57.9545 };
const PIN_TRABAJO = { lat: -34.9082, lng: -57.9478 };
const PIN_KIOSCO = { lat: -34.9331, lng: -57.9621 };

function afirmarSinMencionLamdaRecursivo(obj, ruta = 'root', clavesIgnorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj) || /lamda-lp/i.test(obj),
            false,
            `Violación Marca Blanca en ${ruta}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, i) => afirmarSinMencionLamdaRecursivo(v, `${ruta}[${i}]`, clavesIgnorar));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (clavesIgnorar.has(k)) continue;
            assert.strictEqual(/\blamda\b/i.test(k), false, `Clave LAMDA en ${ruta}.${k}`);
            afirmarSinMencionLamdaRecursivo(v, `${ruta}.${k}`, clavesIgnorar);
        }
    }
}

async function apiJson(baseUrl, method, urlPath, body = null, headersExtra = {}) {
    const headers = { 'Content-Type': 'application/json', ...headersExtra };
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
}

async function main() {
    let server = null;
    let baseUrl = '';
    let pulphaId = null;
    const pedidosIdsLimpiar = [];
    const codigosLimpiar = [];
    let vecinoIdLimpiar = null;

    console.log('🧪 [TEST-LIBRETA-FASE-A] Iniciando suite Fase A en etiquetas_pruebas...');

    try {
        // Pre-limpieza idempotente solo del teléfono sintético
        const staleRes = await db.query(
            `SELECT id, codigo_pedido FROM public.nodos_pedidos_vecinos WHERE vecino_telefono = $1`,
            [TEL_TEST]
        );
        for (const sp of staleRes.rows) {
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [sp.id]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`, [TEL_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = $1`, [TEL_TEST]).catch(() => {});

        // 1. Verificar idempotencia de migración 13 e invariantes
        await libretaService.asegurarEsquemaLibretaDomicilios();
        await libretaService.asegurarEsquemaLibretaDomicilios();

        const tblChk = (await db.query(`SELECT to_regclass('public.nodos_vecinos_domicilios') AS tbl`)).rows[0];
        assert(tblChk && String(tblChk.tbl || '').endsWith('nodos_vecinos_domicilios'), 'Debe existir tabla nodos_vecinos_domicilios');

        // 2. Unit tests estrictos de FranjaHorariaHelper
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('TODO_EL_DIA').franja_label, 'Todo el día (08:00 a 20:00 hs)');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('MANANA').franja_desde, '08:00');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('MANANA').franja_hasta, '13:00');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('TARDE').franja_rango, '13:00-18:00');
        const persOk = FranjaHelper.normalizarFranjaHoraria({ franja_codigo: 'PERSONALIZADA', franja_desde: '10:30', franja_hasta: '15:00' });
        assert.strictEqual(persOk.ok, true);
        assert.strictEqual(persOk.franja_label, '10:30 a 15:00 hs');

        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('despues de las 2').ok, false, 'Debe rechazar texto libre');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria('tipo mediodia').ok, false, 'Debe rechazar texto libre');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria({ franja_codigo: 'PERSONALIZADA', franja_desde: '18:00', franja_hasta: '13:00' }).ok, false, 'Debe rechazar desde > hasta');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria({ franja_codigo: 'PERSONALIZADA', franja_desde: '12:00', franja_hasta: '12:00' }).ok, false, 'Debe rechazar desde == hasta');
        assert.strictEqual(FranjaHelper.normalizarFranjaHoraria({ franja_codigo: 'PERSONALIZADA', franja_desde: '10:17', franja_hasta: '12:00' }).ok, false, 'Debe rechazar minutos no múltiplos de 30');

        console.log('✅ [1/6] Migración idempotente + validación estricta de FranjaHorariaHelper OK.');

        // 3. Levantar Express efímero Nodos
        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use('/api/produccion/nodos', require('../src/produccion/routes/nodosBarrialesRoutes'));

        await new Promise((resolve) => {
            server = http.createServer(app);
            server.listen(0, '127.0.0.1', () => {
                baseUrl = `http://127.0.0.1:${server.address().port}`;
                resolve();
            });
        });

        const portalRes = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/portal/${SLUG_PULPHA}`);
        assert.strictEqual(portalRes.status, 200);
        pulphaId = Number(portalRes.json.nodo.id);
        const oferta = (portalRes.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 3);
        assert(oferta, 'Pulpha debe tener oferta con stock >= 3');

        // 4. Primera compra en Pulpha crea domicilio ⭐ Predeterminado + franja MANANA + portal_token
        const cot1 = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cot1.status, 200);
        const op1 = cot1.json.opciones[0];

        // Validar rechazo HTTP 400 si envían texto libre de horario en pedido
        const badOrderRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Lucia Libreta Test',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            franja_horaria: 'despues de las 2 cuando salga',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 12',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(badOrderRes.status, 400, 'Debe rechazar con HTTP 400 franja de texto libre en pedido');

        // Pedido 1 válido con franja estructurada MANANA
        const ped1Res = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Lucia Libreta Test',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            marcar_domicilio_default: true,
            franja_codigo: 'MANANA',
            franja_desde: '08:00',
            franja_hasta: '13:00',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 12',
                altura: '850',
                piso_depto: '2° A',
                referencias_domicilio: 'Portón blanco',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(ped1Res.status, 200, `Error ped1: ${JSON.stringify(ped1Res.json)}`);
        const p1 = ped1Res.json.pedido;
        pedidosIdsLimpiar.push(Number(p1.id));
        codigosLimpiar.push(p1.codigo_pedido);
        vecinoIdLimpiar = Number(p1.vecino_id);
        const portalToken = p1.portal_token;
        const domCasaId = Number(p1.domicilio_vecino_id);

        assert(portalToken && portalToken.length >= 16, 'Debe retornar portal_token válido');
        assert(domCasaId > 0, 'Debe retornar domicilio_vecino_id');
        assert.strictEqual(p1.franja_horaria_cliente, 'Mañana (08:00 a 13:00 hs)');
        assert.strictEqual(p1.domicilios_libreta.length, 1);
        assert.strictEqual(p1.domicilios_libreta[0].es_predeterminado, true);
        assert.strictEqual(p1.domicilios_libreta[0].alias, 'Casa');
        assert.strictEqual(p1.domicilios_libreta[0].franja_codigo, 'MANANA');
        afirmarSinMencionLamdaRecursivo(p1, 'ped1', new Set(['ruta_referencia_origen']));

        console.log(`✅ [2/6] Pedido 1 (#${p1.codigo_pedido}) creó domicilio Casa ⭐ Predeterminado (id=${domCasaId}) + franja MANANA.`);

        // 5. Blindaje de privacidad: sin portal_token o solo teléfono debe bloquear /mi-libreta
        const sinTokRes = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`);
        assert.strictEqual(sinTokRes.status, 403, 'GET /mi-libreta sin portal_token debe dar HTTP 403');
        const telSoloRes = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta?telefono=${TEL_TEST}`);
        assert.strictEqual(telSoloRes.status, 403, 'GET /mi-libreta solo con teléfono debe dar HTTP 403');

        // Seguimiento con teléfono solo NO debe exponer portal_token ni domicilios_libreta
        const waSegRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento-whatsapp`, {
            telefono: TEL_TEST
        });
        assert.strictEqual(waSegRes.status, 200);
        assert(!waSegRes.json.identidad_vecino?.portal_token, 'Seguimiento por WhatsApp no debe filtrar portal_token');
        assert(!waSegRes.json.identidad_vecino?.domicilios_libreta, 'Seguimiento por WhatsApp no debe filtrar domicilios_libreta');

        // Seguimiento por token criptográfico SÍ rehidrata portal_token y domicilios_libreta
        const tokSegRes = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento/${encodeURIComponent(p1.tracking_token)}`);
        assert.strictEqual(tokSegRes.status, 200);
        assert.strictEqual(tokSegRes.json.identidad_vecino?.portal_token, portalToken);
        assert.strictEqual(tokSegRes.json.identidad_vecino?.domicilios_libreta?.length, 1);

        console.log('✅ [3/6] Blindaje de privacidad sin portal_token + rehidratación por tracking_token OK.');

        // 6. CRUD Libreta por portal_token: alta Trabajo + Kiosco, rechazo rango inválido, cambio ⭐ Predeterminado, baja con auto-promoción
        const badFranjaPost = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Trabajo',
            icono: 'TRABAJO',
            calle: 'Calle 47',
            altura: '620',
            latitud: PIN_TRABAJO.lat,
            longitud: PIN_TRABAJO.lng,
            franja_codigo: 'PERSONALIZADA',
            franja_desde: '19:00',
            franja_hasta: '11:00'
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(badFranjaPost.status, 400, 'POST /mi-libreta debe rechazar franja invertida');

        const addTrabajoRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Trabajo',
            icono: 'TRABAJO',
            calle: 'Calle 47',
            altura: '620',
            localidad: 'La Plata',
            referencia: 'Recepción PB',
            latitud: PIN_TRABAJO.lat,
            longitud: PIN_TRABAJO.lng,
            franja_codigo: 'PERSONALIZADA',
            franja_desde: '09:30',
            franja_hasta: '15:00',
            es_predeterminado: false
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addTrabajoRes.status, 200, `POST /mi-libreta Trabajo falló: ${JSON.stringify(addTrabajoRes.json)}`);
        const domTrabajoId = Number(addTrabajoRes.json.domicilio.id);
        assert.strictEqual(addTrabajoRes.json.domicilio.franja_horaria_preferida, '09:30 a 15:00 hs');
        assert.strictEqual(addTrabajoRes.json.domicilios.length, 2);

        const addKioscoRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Kiosco Don Pepe',
            icono: 'COMERCIO',
            calle: 'Av. 60',
            altura: '1210',
            localidad: 'La Plata',
            latitud: PIN_KIOSCO.lat,
            longitud: PIN_KIOSCO.lng,
            franja_codigo: 'TARDE',
            es_predeterminado: false
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addKioscoRes.status, 200, `POST /mi-libreta Kiosco falló: ${JSON.stringify(addKioscoRes.json)}`);
        const domKioscoId = Number(addKioscoRes.json.domicilio.id);

        // Cambiar predeterminado a Trabajo y verificar invariante de exactamente 1 default en BD
        const setDefRes = await apiJson(
            baseUrl,
            'POST',
            `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta/${domTrabajoId}/predeterminado`,
            {},
            { 'x-portal-token': portalToken }
        );
        assert.strictEqual(setDefRes.status, 200, `POST predeterminado falló: ${JSON.stringify(setDefRes.json)}`);
        assert.strictEqual(setDefRes.json.domicilio.es_predeterminado, true);

        const defsDb = (await db.query(
            `SELECT id, alias FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1 AND activo = true AND es_predeterminado = true`,
            [vecinoIdLimpiar]
        )).rows;
        assert.strictEqual(defsDb.length, 1, 'Debe haber exactamente 1 dirección predeterminada activa');
        assert.strictEqual(Number(defsDb[0].id), domTrabajoId);

        // Eliminar el predeterminado actual (Trabajo) -> debe promover automáticamente otro activo
        const delDefRes = await apiJson(
            baseUrl,
            'DELETE',
            `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta/${domTrabajoId}`,
            null,
            { 'x-portal-token': portalToken }
        );
        assert.strictEqual(delDefRes.status, 200, `DELETE /mi-libreta falló: ${JSON.stringify(delDefRes.json)}`);
        assert.strictEqual(delDefRes.json.domicilios.length, 2);
        assert.strictEqual(delDefRes.json.domicilios.filter(d => d.es_predeterminado).length, 1, 'Tras borrar el default debe auto-promoverse otro');

        console.log('✅ [4/6] CRUD Libreta (alta, invariante único predeterminado, baja con auto-promoción) OK.');

        // 7. Segunda compra reutilizando domicilio_vecino_id = domKioscoId (sin duplicar filas)
        const ped2Res = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Lucia Libreta Test',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            domicilio_vecino_id: domKioscoId,
            domicilio_alias: 'Kiosco Don Pepe',
            domicilio_icono: 'COMERCIO',
            marcar_domicilio_default: true,
            franja_codigo: 'TARDE',
            franja_desde: '13:00',
            franja_hasta: '18:00',
            latitud: PIN_KIOSCO.lat,
            longitud: PIN_KIOSCO.lng,
            gps_origen: 'LIBRETA_GUARDADA',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Av. 60',
                altura: '1210',
                latitud: PIN_KIOSCO.lat,
                longitud: PIN_KIOSCO.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(ped2Res.status, 200, `Error ped2: ${JSON.stringify(ped2Res.json)}`);
        const p2 = ped2Res.json.pedido;
        pedidosIdsLimpiar.push(Number(p2.id));
        codigosLimpiar.push(p2.codigo_pedido);

        assert.strictEqual(Number(p2.domicilio_vecino_id), domKioscoId, 'Segunda compra debe reutilizar exactamente el domicilio_vecino_id elegido');
        assert.strictEqual(p2.franja_horaria_cliente, 'Tarde (13:00 a 18:00 hs)');
        assert.strictEqual(p2.domicilios_libreta.length, 2, 'No debe duplicar filas en libreta');

        const vecRowPost = (await db.query(
            `SELECT domicilios_guardados FROM public.nodos_vecinos WHERE id = $1`,
            [vecinoIdLimpiar]
        )).rows[0];
        assert(Array.isArray(vecRowPost.domicilios_guardados) && vecRowPost.domicilios_guardados.length === 2, 'Espejo domicilios_guardados sincronizado');
        afirmarSinMencionLamdaRecursivo(ped2Res.json, 'ped2', new Set(['ruta_referencia_origen']));

        console.log('✅ [5/6] Recompra 1-toque reutilizando domicilio_vecino_id + espejo retrocompatible + 0-"LAMDA" OK.');

        // 8. Mi Cuenta: lectura de domicilios_libreta + 0 menciones nacionales/$45.000 en Pulpha + toggle Gestor
        const portalTextPulpha = JSON.stringify(portalRes.json.nodo || {});
        assert.strictEqual(portalRes.json.nodo.solo_ruta_local, true, 'Pulpha debe reportar solo_ruta_local=true');
        assert.strictEqual(portalRes.json.nodo.cobertura_nacional_activa, false, 'Pulpha debe tener cobertura_nacional_activa=false');
        assert.strictEqual(/todo\s+el\s+pa[ií]s/i.test(portalTextPulpha), false, 'Portal Pulpha no debe mencionar "todo el país"');

        const miCta1Res = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-cuenta/${encodeURIComponent(portalToken)}`);
        assert.strictEqual(miCta1Res.status, 200, 'GET /mi-cuenta Pulpha debe responder 200');
        assert.strictEqual(miCta1Res.json.nodo.cobertura_nacional_activa, false, 'Mi Cuenta Pulpha debe heredar cobertura_nacional_activa=false');
        assert.strictEqual(miCta1Res.json.vecino.domicilios_libreta.length, 2, 'Mi Cuenta debe listar las 2 direcciones activas de libreta');
        assert.strictEqual(/todo\s+el\s+pa[ií]s/i.test(JSON.stringify(miCta1Res.json.nodo)), false, 'Mi Cuenta nodo no debe mencionar "todo el país"');

        // Alta rápida desde /mi-libreta (simulando botón "+ Agregar dirección" de Mi Cuenta) y reflejo en /mi-cuenta
        const addDesdeMcRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Casa Mamá',
            icono: 'OTRO',
            calle: 'Calle 54',
            altura: '915',
            localidad: 'La Plata',
            latitud: -34.9185,
            longitud: -57.9511,
            franja_codigo: 'TODO_EL_DIA',
            es_predeterminado: false
        }, { 'x-portal-token': portalToken });
        assert.strictEqual(addDesdeMcRes.status, 200);
        const miCta2Res = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-cuenta/${encodeURIComponent(portalToken)}`);
        assert.strictEqual(miCta2Res.status, 200);
        assert.strictEqual(miCta2Res.json.vecino.domicilios_libreta.length, 3, 'Mi Cuenta debe reflejar al instante la dirección agregada');

        // Toggle Cobertura Nacional desde endpoint del Gestor de Pulpha + validación Manso HTTP 400
        const pulphaCfgRow = (await db.query(`SELECT id, config_paqueteria FROM public.nodos_maestro WHERE id = $1`, [pulphaId])).rows[0];
        const cfgOriginalPulpha = { ...(pulphaCfgRow.config_paqueteria || {}) };
        try {
            const onRes = await apiJson(baseUrl, 'PUT', `/api/produccion/nodos/gestor/${pulphaId}/config-logistica`, {
                config_paqueteria: { ...cfgOriginalPulpha, cobertura_nacional_activa: true }
            });
            assert.strictEqual(onRes.status, 200, `Toggle ON cobertura nacional falló: ${JSON.stringify(onRes.json)}`);
            const portalOn = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/portal/${SLUG_PULPHA}`);
            assert.strictEqual(portalOn.json.nodo.cobertura_nacional_activa, true, 'Al activar cobertura nacional, portal debe reflejar true');
            const lnkOn = (await db.query(`SELECT modo_coexistencia_postal FROM public.logistica_rutas_maestras_nodos WHERE nodo_id = $1 AND activo_nodo = true LIMIT 1`, [pulphaId])).rows[0];
            if (lnkOn) assert.strictEqual(lnkOn.modo_coexistencia_postal, 'REEMPLAZAR_POSTAL');

            const offRes = await apiJson(baseUrl, 'PUT', `/api/produccion/nodos/gestor/${pulphaId}/config-logistica`, {
                config_paqueteria: { ...cfgOriginalPulpha, cobertura_nacional_activa: false, envio_gratis_activo: false, envio_gratis_desde_monto: 0 }
            });
            assert.strictEqual(offRes.status, 200);
            const portalOff = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/portal/${SLUG_PULPHA}`);
            assert.strictEqual(portalOff.json.nodo.cobertura_nacional_activa, false, 'Al desactivar cobertura nacional, portal debe volver a false');
            const lnkOff = (await db.query(`SELECT modo_coexistencia_postal FROM public.logistica_rutas_maestras_nodos WHERE nodo_id = $1 AND activo_nodo = true LIMIT 1`, [pulphaId])).rows[0];
            if (lnkOff) assert.strictEqual(lnkOff.modo_coexistencia_postal, 'SOLO_RUTA_LOCAL');

            // Manso no tiene rutas locales -> debe rechazar apagar cobertura nacional con HTTP 400
            const mansoRow = (await db.query(`SELECT id, config_paqueteria FROM public.nodos_maestro WHERE slug = 'manso' LIMIT 1`)).rows[0];
            if (mansoRow) {
                const mansoBad = await apiJson(baseUrl, 'PUT', `/api/produccion/nodos/gestor/${mansoRow.id}/config-logistica`, {
                    config_paqueteria: { ...(mansoRow.config_paqueteria || {}), cobertura_nacional_activa: false }
                });
                assert.strictEqual(mansoBad.status, 400, 'Manso sin rutas locales debe rechazar cobertura_nacional_activa=false');
            }
        } finally {
            await apiJson(baseUrl, 'PUT', `/api/produccion/nodos/gestor/${pulphaId}/config-logistica`, {
                config_paqueteria: { ...cfgOriginalPulpha, cobertura_nacional_activa: false, envio_gratis_activo: false, envio_gratis_desde_monto: 0 }
            }).catch(() => {});
        }
        console.log('✅ [6/7] Mi Cuenta libreta sync + 0 textos nacionales en Pulpha + Toggle Gestor OK.');

        // 9. Gateway :3005 E2E real con host externo (simula tráfico QR Cloudflare / tienda.lamdaser.com)
        assert.strictEqual(FranjaHelper.formatearDireccionCalleAlturaLegible('139', '4271'), 'Calle 139 Nº 4271');
        assert.strictEqual(FranjaHelper.formatearDireccionCalleAlturaLegible('35', '152'), 'Calle 35 Nº 152');
        assert.strictEqual(FranjaHelper.formatearDireccionCalleAlturaLegible('Av. 72', '1200'), 'Av. 72 Nº 1200');
        assert.strictEqual(FranjaHelper.sanitizarAliasDomicilioLegible('Envío Gran La Plata', 'CASA'), 'Casa');

        const gwUrl = 'http://127.0.0.1:3005';
        const gwHealth = await fetch(`${gwUrl}/health`).catch(() => null);
        assert(gwHealth && gwHealth.status === 200, 'El Gateway :3005 debe estar encendido para la verificación E2E de portal público');

        const extCfHeaders = { 'X-Forwarded-Host': 'test-lab.trycloudflare.com' };
        const extProdHeaders = { 'X-Forwarded-Host': 'tienda.lamdaser.com' };

        const helperGwRes = await fetch(`${gwUrl}/shared/franja-horaria-helper.js`, { headers: extProdHeaders });
        assert.strictEqual(helperGwRes.status, 200, 'GET /shared/franja-horaria-helper.js por Gateway :3005 con host externo debe devolver 200');
        const helperJsTxt = await helperGwRes.text();
        assert(helperJsTxt.includes('formatearDireccionCalleAlturaLegible'), 'Helper servido por Gateway debe incluir formatearDireccionCalleAlturaLegible');

        // CRUD completo /mi-libreta a través del Gateway :3005 con host externo
        const gwListRes = await apiJson(gwUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, null, {
            'x-portal-token': portalToken,
            ...extCfHeaders
        });
        assert.strictEqual(gwListRes.status, 200, `GET /mi-libreta por Gateway :3005 falló: ${JSON.stringify(gwListRes.json)}`);

        const gwPostRes = await apiJson(gwUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Casa',
            icono: 'CASA',
            calle: '139',
            altura: '4271',
            localidad: 'Gran La Plata',
            latitud: -34.9412,
            longitud: -57.9912,
            franja_codigo: 'MANANA',
            es_predeterminado: false
        }, { 'x-portal-token': portalToken, ...extCfHeaders });
        assert.strictEqual(gwPostRes.status, 200, `POST /mi-libreta por Gateway :3005 falló: ${JSON.stringify(gwPostRes.json)}`);
        const gwDomId = Number(gwPostRes.json.domicilio.id);
        assert.strictEqual(gwPostRes.json.domicilio.direccion_legible, 'Calle 139 Nº 4271');
        assert.strictEqual(gwPostRes.json.domicilio.titulo_card, 'Casa — Calle 139 Nº 4271');

        const gwPutRes = await apiJson(gwUrl, 'PUT', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta/${gwDomId}`, {
            ambito: 'LOCAL',
            alias: 'Casa',
            icono: 'CASA',
            calle: '139',
            altura: '4271',
            localidad: 'La Plata',
            latitud: -34.9412,
            longitud: -57.9912,
            franja_codigo: 'TARDE',
            es_predeterminado: false
        }, { 'x-portal-token': portalToken, ...extProdHeaders });
        assert.strictEqual(gwPutRes.status, 200, `PUT /mi-libreta por Gateway :3005 falló: ${JSON.stringify(gwPutRes.json)}`);
        assert.strictEqual(gwPutRes.json.domicilio.franja_horaria_preferida, 'Tarde (13:00 a 18:00 hs)');

        const gwDefRes = await apiJson(gwUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta/${gwDomId}/predeterminado`, {}, {
            'x-portal-token': portalToken,
            ...extCfHeaders
        });
        assert.strictEqual(gwDefRes.status, 200, `POST /predeterminado por Gateway :3005 falló: ${JSON.stringify(gwDefRes.json)}`);
        assert.strictEqual(gwDefRes.json.domicilio.es_predeterminado, true);

        // Cambio de dirección y horario sobre pedido pendiente p2 vía Gateway :3005
        const gwBadEntAuth = await apiJson(gwUrl, 'PUT', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedidos/${encodeURIComponent(p2.codigo_pedido)}/entrega`, {
            domicilio_vecino_id: gwDomId,
            franja_codigo: 'TARDE'
        }, { ...extProdHeaders });
        assert.strictEqual(gwBadEntAuth.status, 403, 'PUT /entrega sin credenciales debe devolver 403');

        const gwBadFranjaEnt = await apiJson(gwUrl, 'PUT', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedidos/${encodeURIComponent(p2.tracking_token)}/entrega`, {
            domicilio_vecino_id: gwDomId,
            franja_horaria: 'cuando caiga el sol'
        }, { 'x-portal-token': portalToken, ...extProdHeaders });
        assert.strictEqual(gwBadFranjaEnt.status, 400, 'PUT /entrega debe rechazar franja texto libre con 400');

        const gwOkEnt = await apiJson(gwUrl, 'PUT', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedidos/${encodeURIComponent(p2.tracking_token)}/entrega`, {
            domicilio_vecino_id: gwDomId,
            franja_codigo: 'TARDE'
        }, { 'x-portal-token': portalToken, ...extCfHeaders });
        assert.strictEqual(gwOkEnt.status, 200, `PUT /pedidos/:ref/entrega por Gateway :3005 falló: ${JSON.stringify(gwOkEnt.json)}`);
        assert(String(gwOkEnt.json.pedido.direccion_entrega || '').includes('Calle 139 Nº 4271'), 'Debe formatear direccion_entrega legible');
        assert.strictEqual(gwOkEnt.json.pedido.franja_horaria_cliente, 'Tarde (13:00 a 18:00 hs)');

        const gwSegUpd = await apiJson(gwUrl, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento/${encodeURIComponent(p2.tracking_token)}`, null, extProdHeaders);
        assert.strictEqual(gwSegUpd.status, 200);
        assert.strictEqual(Number(gwSegUpd.json.pedido.domicilio_vecino_id), gwDomId);
        assert.strictEqual(gwSegUpd.json.pedido.franja_horaria_cliente, 'Tarde (13:00 a 18:00 hs)');
        afirmarSinMencionLamdaRecursivo(gwSegUpd.json, 'gwSegUpd', new Set(['ruta_referencia_origen']));

        const gwDelRes = await apiJson(gwUrl, 'DELETE', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta/${gwDomId}`, null, {
            'x-portal-token': portalToken,
            ...extProdHeaders
        });
        assert.strictEqual(gwDelRes.status, 200, `DELETE /mi-libreta por Gateway :3005 falló: ${JSON.stringify(gwDelRes.json)}`);

        // Regresión fail-closed en host público a través de Gateway :3005
        const gwPriv1 = await apiJson(gwUrl, 'GET', '/api/produccion/nodos/admin/nodos', null, extProdHeaders);
        assert.strictEqual(gwPriv1.status, 403, 'GET /admin/nodos con host público debe seguir bloqueado con 403');
        const gwPriv2 = await apiJson(gwUrl, 'PATCH', '/api/produccion/nodos/ofertas-gestor/1', { precio_venta_vecino: 999 }, extCfHeaders);
        assert.strictEqual(gwPriv2.status, 403, 'PATCH /ofertas-gestor con host público debe seguir bloqueado con 403');

        console.log('✅ [7/8] Gateway :3005 (host externo) CRUD /mi-libreta + PUT /pedidos/:ref/entrega + fail-closed 403 OK.');

        // 10. No-regresión de portales existentes
        for (const s of ['pulpha', 'paraiso', 'manso', 'moro', 'kiosco-avenida']) {
            const r = await apiJson(baseUrl, 'GET', `/api/produccion/nodos/portal/${s}`);
            assert.strictEqual(r.status, 200, `Portal ${s} falló (${r.status})`);
        }
        console.log('✅ [8/8] No-regresión en 5 portales OK.');
        console.log('🎉 [TEST-LIBRETA-FASE-A] TODAS LAS PRUEBAS PASARON EXITOSAMENTE.');
    } finally {
        console.log('🧹 [TEST-LIBRETA-FASE-A] Limpiando fixtures sintéticos...');
        try {
            if (server) await new Promise(resolve => server.close(() => resolve()));
            for (const cod of codigosLimpiar) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = $1)`, [cod]).catch(() => {});
                await db.query(`DELETE FROM public.presupuestos WHERE id_presupuesto_ext = $1`, [cod]).catch(() => {});
            }
            for (const pid of pedidosIdsLimpiar) {
                await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [pid]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [pid]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [pid]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [pid]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid]).catch(() => {});
            }
            if (vecinoIdLimpiar) {
                await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1`, [vecinoIdLimpiar]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE vecino_id = $1`, [vecinoIdLimpiar]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos WHERE id = $1`, [vecinoIdLimpiar]).catch(() => {});
            }
        } catch (cleanErr) {
            console.error('⚠️ Error limpieza Fase A:', cleanErr.message);
        }
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [TEST-LIBRETA-FASE-A] FALLÓ:', err);
        process.exit(1);
    });
