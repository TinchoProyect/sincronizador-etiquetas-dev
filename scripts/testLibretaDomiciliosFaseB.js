'use strict';

/**
 * Suite Exhaustiva E2E — Fase B: Punto Alternativo, Rutas por Domicilio y Red Anti-Ausente Chofer
 * -----------------------------------------------------------------------------------------------
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Ejecuta pruebas reales contra el Gateway público :3005 (y :3002), sin tocar datos reales de Martín.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE-B] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const FranjaHelper = require('../src/shared/franjaHorariaHelper');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { construirMensajeEntregaNodoLocal } = require('../src/logistica/services/nodosLocalesHelper');

const GW_URL = 'http://127.0.0.1:3005';
const SLUG_PULPHA = 'pulpha';
const TEL_TEST = '2215559944';
const TEL_OTRO = '2215559955';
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

async function limpiarFixturesTelefono(tels = []) {
    for (const tel of tels) {
        const pedRes = await db.query(
            `SELECT id, codigo_pedido, presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE vecino_telefono = $1`,
            [tel]
        );
        for (const r of pedRes.rows) {
            if (r.presupuesto_id_local) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1`, [r.presupuesto_id_local]).catch(() => {});
                await db.query(`DELETE FROM public.presupuestos WHERE id = $1`, [r.presupuesto_id_local]).catch(() => {});
            }
            if (r.codigo_pedido) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = $1)`, [r.codigo_pedido]).catch(() => {});
                await db.query(`DELETE FROM public.presupuestos WHERE id_presupuesto_ext = $1`, [r.codigo_pedido]).catch(() => {});
            }
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [r.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [r.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [r.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_reservas_temporales_lineas WHERE pedido_id = $1`, [r.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [r.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [r.id]).catch(() => {});
        }
        await db.query(
            `DELETE FROM public.logistica_rutas_maestras_asignaciones
             WHERE nodo_vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)
                OR nodo_vecino_domicilio_id IN (
                    SELECT d.id FROM public.nodos_vecinos_domicilios d
                    JOIN public.nodos_vecinos nv ON nv.id = d.vecino_id
                    WHERE nv.telefono_whatsapp = $1
                )`,
            [tel]
        ).catch(() => {});
        await db.query(
            `DELETE FROM public.nodos_tienda_carritos_activos
             WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`,
            [tel]
        ).catch(() => {});
        await db.query(
            `DELETE FROM public.nodos_vecinos_domicilios
             WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`,
            [tel]
        ).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = $1`, [tel]).catch(() => {});
    }
}

async function main() {
    const rutasCreadasIds = [];
    const asigsCreadasIds = [];

    console.log('🧪 [TEST-FASE-B] Iniciando suite E2E Fase B contra Gateway :3005...');

    try {
        await limpiarFixturesTelefono([TEL_TEST, TEL_OTRO]);

        // 1. Unit tests de calle de 1 dígito y snapshot alternativo
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('7'), true);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('1'), true);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('8'), true);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('0'), false);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('-'), false);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio(''), false);
        assert.strictEqual(FranjaHelper.esCalleValidaDomicilio('Calle 139'), true);
        console.log('✅ [1/7] Validación calles 1 dígito + helpers Fase B OK.');

        // 2. Salud catálogo Pulpha vía Gateway :3005 + ausencia total de Cereales 404
        const portalRes = await apiJson(GW_URL, 'GET', `/api/produccion/nodos/portal/${SLUG_PULPHA}`);
        assert.strictEqual(portalRes.status, 200, 'Gateway /portal/pulpha debe responder 200');
        const ofertas = portalRes.json.ofertas_publicadas || [];
        assert(ofertas.length > 0, 'Pulpha debe tener ofertas publicadas');
        const mediaDir = path.resolve(__dirname, '../data/nodos-fotos');
        const urlsChecked = new Set();
        for (const ofItem of ofertas) {
            const imgs = [ofItem.imagen_url, ...(Array.isArray(ofItem.imagenes_urls) ? ofItem.imagenes_urls : [])].filter(Boolean);
            for (const u of imgs) {
                if (String(u).startsWith('/media/nodos/')) {
                    const rel = String(u).replace(/^\/media\/nodos\//, '').split('?')[0].replace(/\.\./g, '');
                    assert.strictEqual(fs.existsSync(path.join(mediaDir, rel)), true, `Imagen huérfana en portal: ${u}`);
                    if (!urlsChecked.has(u)) {
                        urlsChecked.add(u);
                        const rImg = await fetch(`${GW_URL}${u}`);
                        assert.strictEqual(rImg.status, 200, `Imagen HTTP ${rImg.status} en Gateway: ${u}`);
                    }
                }
            }
        }
        const oferta = ofertas.find(o => Number(o.stock_disponible || 0) >= 3) || ofertas[0];
        console.log(`✅ [2/7] Catálogo Pulpha vía :3005 sano (${ofertas.length} ofertas, 0 imágenes rotas).`);

        // 3. Crear domicilio inicial Casa (calle 1 dígito "7") y otro vecino ajeno para validar aislamiento
        const cotRes = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotRes.status, 200);
        const op1 = cotRes.json.opciones[0];
        assert(op1, 'Debe haber opción local de Pulpha');

        const ped1Res = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Carla Gomez',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            marcar_domicilio_default: true,
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: '7',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(ped1Res.status === 200 || ped1Res.status === 201, `Error ped1 calle "7": ${JSON.stringify(ped1Res.json)}`);
        const portalToken = ped1Res.json.pedido.portal_token;
        const domCasaId = Number(ped1Res.json.pedido.domicilio_vecino_id);
        assert(portalToken && portalToken.length >= 16);
        assert(domCasaId > 0);
        assert.strictEqual(ped1Res.json.pedido.domicilio_calle, '7');

        // Agregar Trabajo (💼 Trabajo) y Kiosco Amigo (🏪) vía Gateway :3005 /mi-libreta
        const addTrab = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/mi-libreta`, {
            ambito: 'LOCAL',
            alias: 'Trabajo',
            icono: 'TRABAJO',
            calle: 'Calle 19',
            altura: '406',
            localidad: 'La Plata',
            latitud: PIN_TRABAJO.lat,
            longitud: PIN_TRABAJO.lng,
            franja_codigo: 'MANANA'
        }, { 'x-portal-token': portalToken });
        assert(addTrab.status === 200 || addTrab.status === 201, `Error alta Trabajo: ${JSON.stringify(addTrab.json)}`);
        const domTrabajoId = Number(addTrab.json.domicilio.id);

        // Pedido ajeno para validar bloqueo HTTP 403 si intentan usar alt de otra persona
        const pedOtroRes = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Otro Vecino Ajeno',
            vecino_telefono: TEL_OTRO,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_KIOSCO.lat,
            longitud: PIN_KIOSCO.lng,
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 50',
                altura: '123',
                latitud: PIN_KIOSCO.lat,
                longitud: PIN_KIOSCO.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(pedOtroRes.status === 200 || pedOtroRes.status === 201, `Error pedOtro: ${pedOtroRes.status}`);
        const domAjenoId = Number(pedOtroRes.json.pedido.domicilio_vecino_id);

        // Rechazo 400 si alt === principal; Rechazo 403 si alt pertenece a otro vecino
        const badSame = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Carla Gomez',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            domicilio_vecino_id: domCasaId,
            domicilio_alternativo_id: domCasaId,
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: '7',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(badSame.status, 400, 'Debe rechazar alt === principal con 400');

        const badOwner = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Carla Gomez',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            domicilio_vecino_id: domCasaId,
            domicilio_alternativo_id: domAjenoId,
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: '7',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(badOwner.status, 403, 'Debe rechazar alt de otro vecino con 403');
        console.log('✅ [3/7] Calle 1 dígito ("7") + validación de propiedad y unicidad de punto alternativo OK.');

        // 4. Pedido válido con principal Casa + alternativo Trabajo (OTRO_HORARIO)
        const ped2Res = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Carla Gomez',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            domicilio_vecino_id: domCasaId,
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            franja_codigo: 'TARDE',
            domicilio_alternativo_id: domTrabajoId,
            entrega_alternativa_condicion: 'OTRO_HORARIO',
            entrega_alternativa_persona: 'Recepción Estudio',
            entrega_alternativa_telefono: '2214440011',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: '7',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(ped2Res.status === 200 || ped2Res.status === 201, `Error ped2 alt: ${JSON.stringify(ped2Res.json)}`);
        const ped2 = ped2Res.json.pedido;
        const ped2Id = Number(ped2.id);
        assert.strictEqual(Number(ped2.domicilio_alternativo_id), domTrabajoId);
        assert.strictEqual(ped2.entrega_alternativa?.alias, 'Trabajo');
        assert.strictEqual(ped2.entrega_alternativa?.direccion_legible, 'Calle 19 Nº 406');
        assert.strictEqual(ped2.entrega_alternativa?.condicion_codigo, 'OTRO_HORARIO');
        afirmarSinMencionLamdaRecursivo(ped2Res.json, 'ped2_response', new Set(['tracking_token']));

        // Tracking autenticado expone alternativa; tracking enmascarado NO expone alternativa
        const trkAuth = await apiJson(GW_URL, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento/${encodeURIComponent(ped2.tracking_token)}`);
        assert.strictEqual(trkAuth.status, 200);
        assert.strictEqual(trkAuth.json.pedido.entrega_alternativa?.alias, 'Trabajo');
        afirmarSinMencionLamdaRecursivo(trkAuth.json, 'trk_auth', new Set(['tracking_token', 'portal_token']));

        const trkMask = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento-whatsapp`, {
            telefono: TEL_TEST
        });
        assert.strictEqual(trkMask.status, 200);
        assert.strictEqual(trkMask.json.modo_privacidad_enmascarada, true);
        const maskItems = Array.isArray(trkMask.json.pedidos) ? trkMask.json.pedidos : [trkMask.json];
        for (const mp of maskItems) {
            const pMask = mp.pedido || mp;
            assert.strictEqual(pMask.entrega_alternativa, undefined, 'Tracking enmascarado no debe exponer alternativa');
        }

        // Etiqueta térmica ZPL: solo principal + micro-línea HORARIO, cero alternativo y cero LAMDA
        const zplRes = await nodosService.generarEtiquetaDePedidoExistente(ped2Id);
        assert(zplRes && zplRes.zpl_cara_cliente);
        assert.strictEqual(/\blamda\b/i.test(zplRes.zpl_cara_cliente), false, 'ZPL cara cliente 0 LAMDA');
        assert.strictEqual(zplRes.zpl_cara_cliente.includes('^BQ'), false, 'ZPL Zebra simple NO debe incluir QR (^BQ)');
        assert(zplRes.zpl_cara_cliente.includes('CARLA GOMEZ') && zplRes.zpl_cara_cliente.includes('TEL:'), `ZPL derecha debe incluir destinatario y teléfono:\n${zplRes.zpl_cara_cliente}`);
        assert.strictEqual(zplRes.zpl_cara_cliente.includes('406'), false, 'ZPL NO debe incluir dirección alternativa');
        assert.strictEqual(/trabajo/i.test(zplRes.zpl_cara_cliente), false, 'ZPL NO debe incluir alias alternativo');
        console.log('✅ [4/7] Snapshot alternativo, privacidad tracking y etiqueta ZPL principal-only OK.');

        // 5. Rutas Maestras por domicilio específico (INCLUIR Casa vs EXCLUIR Trabajo) + bloqueo B2B
        const rutaJuevesRes = await db.query(`SELECT id FROM public.logistica_rutas_maestras WHERE codigo = 'RUTA_JUEVES_LP' LIMIT 1`);
        assert.strictEqual(rutaJuevesRes.rows.length, 1);
        const rutaJuevesId = Number(rutaJuevesRes.rows[0].id);

        const b2bBlock = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/${rutaJuevesId}/asignaciones`, {
            bunker_cliente_id: 1,
            tipo_regla: 'INCLUIR'
        });
        assert.strictEqual(b2bBlock.status, 400, 'Bloqueo B2B 400 debe seguir activo');

        const asigExclTrab = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/${rutaJuevesId}/asignaciones`, {
            nodo_vecino_domicilio_id: domTrabajoId,
            tipo_regla: 'EXCLUIR',
            motivo: 'Test Fase B excluir Trabajo'
        });
        assert.strictEqual(asigExclTrab.status, 201, `Error asigExclTrab: ${JSON.stringify(asigExclTrab.json)}`);
        asigsCreadasIds.push(Number(asigExclTrab.json.data.id));

        const asigInclCasa = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/${rutaJuevesId}/asignaciones`, {
            nodo_vecino_domicilio_id: domCasaId,
            tipo_regla: 'INCLUIR',
            motivo: 'Test Fase B incluir Casa'
        });
        assert.strictEqual(asigInclCasa.status, 201);
        asigsCreadasIds.push(Number(asigInclCasa.json.data.id));

        const simCasa = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/simular-cobertura`, {
            nodo_slug: SLUG_PULPHA,
            latitud: 0.001,
            longitud: 0.001,
            nodo_vecino_domicilio_id: domCasaId
        });
        assert.strictEqual(simCasa.status, 200);
        const matchCasa = (simCasa.json.data.rutas_coincidentes || []).find(r => r.ruta_maestra_id === rutaJuevesId);
        assert(matchCasa && matchCasa.origen_cobertura === 'ASIGNACION_EXPLICITA', 'Casa debe entrar por regla INCLUIR de domicilio');

        const simTrab = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/simular-cobertura`, {
            nodo_slug: SLUG_PULPHA,
            latitud: -34.8669, // Ensenada (dentro del polígono de Jueves, pero Trabajo tiene EXCLUIR)
            longitud: -57.9114,
            nodo_vecino_domicilio_id: domTrabajoId
        });
        assert.strictEqual(simTrab.status, 200);
        const matchTrab = (simTrab.json.data.rutas_coincidentes || []).find(r => r.ruta_maestra_id === rutaJuevesId);
        assert.strictEqual(matchTrab, undefined, 'Trabajo con EXCLUIR debe quedar excluido aunque el punto caiga en polígono');
        console.log('✅ [5/7] Reglas por domicilio específico (INCLUIR/EXCLUIR) + bloqueo B2B 400 OK.');

        // 6. Logística PC: NL- con franja/alt en Pool + promover_alternativo: true
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_operativo = 'LISTO_RUTA_LAMDA',
                 estado_entrega_lamda = 'PENDIENTE_ASIGNAR',
                 debito_cta_cte_registrado = true,
                 hito_tracking_actual = 4
             WHERE id = ANY($1::int[])`,
            [[Number(ped1Res.json.pedido.id), ped2Id]]
        );

        const poolPc = await apiJson(GW_URL, 'GET', `/api/logistica/rutas/presupuestos-disponibles`);
        assert.strictEqual(poolPc.status, 200);
        const nlPed2 = (poolPc.json.data || []).find(p => p.id === `NL-${ped2Id}`);
        assert(nlPed2, 'NL-<ped2> debe aparecer en Pool PC');
        assert.strictEqual(nlPed2.domicilio_alias, 'Casa');
        assert.strictEqual(nlPed2.tiene_alternativo_activo, true);
        assert.strictEqual(nlPed2.entrega_alternativa?.alias, 'Trabajo');

        const promRes = await apiJson(GW_URL, 'POST', `/api/logistica/rutas-maestras/pedidos-locales/${ped2Id}/asignar-ruta`, {
            ruta_maestra_id: rutaJuevesId,
            promover_alternativo: true,
            guardar_asignacion_vecino: false
        });
        assert.strictEqual(promRes.status, 200, `Error promover_alternativo: ${JSON.stringify(promRes.json)}`);
        assert.strictEqual(promRes.json.data.alternativa_promovida, true);

        const ped2AfterProm = (await db.query(
            `SELECT direccion_entrega, domicilio_calle, domicilio_altura, domicilio_alternativo_id,
                    entrega_alternativa_json, entrega_alternativa_promovida_at
             FROM public.nodos_pedidos_vecinos WHERE id = $1`,
            [ped2Id]
        )).rows[0];
        assert.strictEqual(ped2AfterProm.domicilio_calle, 'Calle 19');
        assert.strictEqual(ped2AfterProm.domicilio_altura, '406');
        assert.strictEqual(ped2AfterProm.domicilio_alternativo_id, null);
        assert(ped2AfterProm.entrega_alternativa_promovida_at !== null);
        assert.strictEqual(ped2AfterProm.entrega_alternativa_json?.promovido_a_principal, true);
        console.log('✅ [6/7] Logística PC pool + promover_alternativo OK.');

        // 7. Chofer móvil: entrega de pedido con punto alternativo marcado como entregado_en_alternativo: true
        const ped3Res = await apiJson(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Carla Gomez',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_CASA.lat,
            longitud: PIN_CASA.lng,
            domicilio_vecino_id: domCasaId,
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            franja_codigo: 'TARDE',
            domicilio_alternativo_id: domTrabajoId,
            entrega_alternativa_condicion: 'SI_NO_ESTOY',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: '7',
                altura: '850',
                latitud: PIN_CASA.lat,
                longitud: PIN_CASA.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(ped3Res.status === 200 || ped3Res.status === 201, `Error ped3: ${ped3Res.status}`);
        const ped3Id = Number(ped3Res.json.pedido.id);
        await db.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_operativo = 'LISTO_RUTA_LAMDA',
                 estado_entrega_lamda = 'PENDIENTE_ASIGNAR',
                 debito_cta_cte_registrado = true,
                 hito_tracking_actual = 4
             WHERE id = $1`,
            [ped3Id]
        );

        const choferRes = await db.query(`SELECT id FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`);
        const choferId = Number(choferRes.rows[0].id);
        const tokenMovil = Buffer.from(`${choferId}:${Date.now()}`).toString('base64');

        const rutaTempRes = await apiJson(GW_URL, 'POST', `/api/logistica/rutas`, {
            nombre_ruta: 'TEST FASE B - Ruta Chofer Alt',
            fecha_salida: '2026-12-10T09:00',
            id_chofer: choferId,
            id_vehiculo: 'LYU622',
            ids_presupuestos: [`NL-${ped3Id}`]
        });
        assert.strictEqual(rutaTempRes.status, 201);
        const rutaTempId = Number(rutaTempRes.json.data.id);
        rutasCreadasIds.push(rutaTempId);

        const actMovil = await apiJson(GW_URL, 'GET', `/api/logistica/movil/ruta-activa?id=${rutaTempId}`, null, {
            Authorization: `Bearer ${tokenMovil}`
        });
        assert.strictEqual(actMovil.status, 200);
        const nlMovil = (actMovil.json.data.nodos_locales || []).find(n => n.id_presupuesto === `NL-${ped3Id}`);
        assert(nlMovil && nlMovil.tiene_alternativo_activo === true);
        assert.strictEqual(nlMovil.entrega_alternativa?.alias, 'Trabajo');

        const entMovil = await apiJson(GW_URL, 'POST', `/api/logistica/movil/entregas/confirmar`, {
            id_presupuesto: `NL-${ped3Id}`,
            tipo_confirmacion: 'detallada',
            nuevo_estado: 'ENTREGADO',
            receptor_nombre: 'Portero Estudio',
            entregado_en_alternativo: true,
            notificar_cliente: false
        }, { Authorization: `Bearer ${tokenMovil}` });
        assert.strictEqual(entMovil.status, 200, `Error entMovil: ${JSON.stringify(entMovil.json)}`);
        assert.strictEqual(entMovil.json.data.entregado_en_alternativo, true);
        assert.strictEqual(entMovil.json.data.entrega_alternativa_alias, 'Trabajo');

        const msgEnt = construirMensajeEntregaNodoLocal({
            nombreMarca: 'Pulpha',
            codigoPedido: ped3Res.json.pedido.codigo_pedido,
            vecinoNombre: 'Carla',
            entregadoEnAlternativo: true,
            aliasAlternativo: 'Trabajo'
        });
        assert.strictEqual(/\blamda\b/i.test(msgEnt), false);
        assert(msgEnt.includes('Trabajo'));

        const trk3 = await apiJson(GW_URL, 'GET', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento/${encodeURIComponent(ped3Res.json.pedido.tracking_token)}`);
        assert.strictEqual(trk3.status, 200);
        assert.strictEqual(trk3.json.pedido.entregado_en_alternativo, true);
        afirmarSinMencionLamdaRecursivo(trk3.json, 'trk3_alt_entregado', new Set(['tracking_token', 'portal_token']));

        console.log('✅ [7/7] Chofer móvil (entregado_en_alternativo + Marca Blanca) OK.');
        console.log('🎉 [TEST-FASE-B] SUITE COMPLETA APROBADA (7/7 bloques).');
    } finally {
        for (const rid of rutasCreadasIds) {
            await db.query(`UPDATE public.nodos_pedidos_vecinos SET id_ruta_lamda = NULL WHERE id_ruta_lamda = $1`, [rid]).catch(() => {});
            await db.query(`DELETE FROM public.ruta_paradas WHERE id_ruta = $1`, [rid]).catch(() => {});
            await db.query(`DELETE FROM public.rutas WHERE id = $1`, [rid]).catch(() => {});
        }
        for (const aid of asigsCreadasIds) {
            await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE id = $1`, [aid]).catch(() => {});
        }
        await limpiarFixturesTelefono([TEL_TEST, TEL_OTRO]);
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-FASE-B] FALLÓ:', err);
    process.exit(1);
});
