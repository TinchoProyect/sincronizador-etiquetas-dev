'use strict';

/**
 * Suite Exhaustiva E2E — Fase 5: Alta Orgánica, Independencia Contable, Identidad Visual,
 * ZPL 1-Bit Marca Blanca y Circuito Logístico Completo del Nodo `Pulpha` (`pulpha`)
 * -----------------------------------------------------------------------------------------
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Opera sobre el nodo REAL aprovisionado `pulpha` en `etiquetas_pruebas` y revierte en
 * `finally` únicamente los fixtures transaccionales sintéticos de esta corrida, dejando
 * a `pulpha` 100% limpio, aprovisionado y listo para pruebas manuales.
 */

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-FASE5] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const { dbMiddleware } = require('../src/logistica/config/database');
const { provisionarNodoPulpha } = require('../src/produccion/scripts/provisionarNodoPulpha');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const sharp = require('sharp');
const {
    construirMensajeInicioRutaNodoLocal,
    construirMensajeEntregaNodoLocal
} = require('../src/logistica/services/nodosLocalesHelper');

const SLUG_PULPHA = 'pulpha';
const CODIGO_TITULAR_MADRE = 'CB-0038';
const CLIENTES_LEGACY_PROHIBIDOS = new Set([441, 608, 619]);
const PUNTO_DENTRO_JUEVES = { lat: -34.8669, lng: -57.9114 }; // Ensenada (dentro polígono RUTA_JUEVES_LP)
const PUNTO_LA_PLATA_FUERA_JUEVES = { lat: -34.9388, lng: -57.9680 }; // La Plata / Los Hornos (dentro BBOX Gran La Plata, FUERA polígono RUTA_JUEVES_LP)
const PUNTO_FUERA_POLIGONO = { lat: -34.6037, lng: -58.3816 }; // CABA Obelisco (fuera Gran La Plata y RUTA_JUEVES_LP)

function afirmarSinMencionLamdaRecursivo(obj, rutaCampo = 'root', clavesIgnorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj) || /lamda-lp/i.test(obj),
            false,
            `Violación Marca Blanca en ${rutaCampo}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, idx) => afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}[${idx}]`, clavesIgnorar));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (clavesIgnorar.has(k)) continue;
            assert.strictEqual(
                /\blamda\b/i.test(k),
                false,
                `Violación Marca Blanca en clave ${rutaCampo}.${k}`
            );
            afirmarSinMencionLamdaRecursivo(v, `${rutaCampo}.${k}`, clavesIgnorar);
        }
    }
}

async function apiJson(baseUrl, method, urlPath, body = null, token = null) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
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
    let pulphaCodigoBunker = null;
    let ccPulphaId = null;
    let ccPulphaSaldoBase = 0;
    let ccCb38Id = null;
    let ccCb38SaldoBase = 0;
    let ccCb38MovsBase = 0;
    let pedidoId = null;
    let codigoPedido = null;
    let trackingToken = null;
    let vecinoId = null;
    let testSku = null;
    let deltaStockRestaurar = 0;
    let vecinoExistiaAntes = false;
    let modulosActivosOriginal = null;
    const rutasCreadasIds = [];
    const movsCcPulphaIds = [];
    const telVecinoTest = '2215559905';

    console.log('🧪 [TEST-FASE5] Iniciando suite E2E integral del Nodo Pulpha en etiquetas_pruebas...');

    try {
        // Pre-limpieza idempotente de restos transaccionales previos del teléfono sintético de prueba
        const stalePeds = await db.query(
            `SELECT id, codigo_pedido FROM public.nodos_pedidos_vecinos WHERE vecino_telefono = $1`,
            [telVecinoTest]
        );
        for (const sp of stalePeds.rows) {
            await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE (metadatos->>'pedido_id')::int = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_cobros_banco WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [sp.id]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [sp.id]).catch(() => {});
        }
        await db.query(`DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE nodo_vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`, [telVecinoTest]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`, [telVecinoTest]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = $1`, [telVecinoTest]).catch(() => {});

        // =========================================================================
        // 0. Verificar aprovisionamiento idempotente + Assets + Thermal 1-bit
        // =========================================================================
        const prov1 = await provisionarNodoPulpha({ log: false });
        assert.strictEqual(prov1.ok, true, 'provisionarNodoPulpha debe retornar ok=true');
        const prov2 = await provisionarNodoPulpha({ log: false });
        assert.strictEqual(prov2.ok, true);
        assert.strictEqual(prov2.created, false, 'Segunda corrida de provisionarNodoPulpha debe ser 100% idempotente');

        const pulphaRow = (await db.query(
            `SELECT * FROM public.nodos_maestro WHERE LOWER(slug) = $1 LIMIT 1`,
            [SLUG_PULPHA]
        )).rows[0];
        assert(pulphaRow, 'Debe existir fila real pulpha en public.nodos_maestro');
        pulphaId = Number(pulphaRow.id);
        pulphaCodigoBunker = pulphaRow.codigo_bunker_cliente;

        assert.strictEqual(pulphaRow.activo, true);
        assert.strictEqual(pulphaRow.perfil_operativo, 'REDES');
        assert.strictEqual(Number(pulphaRow.lista_precio_bunker_id), 8, 'Pulpha debe usar Lista 8');
        assert.strictEqual(Number(pulphaRow.margen_gestor_default_pct), 35, 'Margen default 35%');
        assert.strictEqual(Number(pulphaRow.alicuota_iva_margen_pct), 21, 'Retención IVA 21%');
        assert.strictEqual(Number(pulphaRow.alicuota_iibb_margen_pct), 4, 'Retención IIBB 4%');
        assert.strictEqual(pulphaRow.cobro_efectivo_entrega, false, 'Sin cobro efectivo en entrega');
        assert.strictEqual(pulphaRow.permitir_transferencia, true, 'Solo transferencia bancaria previa');

        modulosActivosOriginal = pulphaRow.modulos_activos || {};
        assert.strictEqual(
            pulphaRow.modulos_activos?.ruta_local_captura_abierta,
            true,
            'Pulpha debe tener modulos_activos.ruta_local_captura_abierta = true'
        );
        assert(
            !pulphaRow.tema_visual?.logos?.principal &&
                String(pulphaRow.tema_visual?.logos?.horizontal || '').includes('logo-horizontal.svg'),
            'Header de Pulpha debe priorizar logo-horizontal.svg sin principal apilado'
        );
        const resumenMargenRes = await db.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE ROUND(margen_gestor_pct, 2) = 35.00)::int AS al_35
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [pulphaId]
        );
        const totalOfertas = Number(resumenMargenRes.rows[0]?.total || 0);
        const ofertasAl35 = Number(resumenMargenRes.rows[0]?.al_35 || 0);
        assert(totalOfertas > 0 && totalOfertas === ofertasAl35, `Todas las ofertas de Pulpha deben estar al 35% (${ofertasAl35}/${totalOfertas})`);

        // Independencia contable total respecto a CB-0038
        assert.strictEqual(pulphaRow.usar_cuenta_madre_unificada, false, 'Pulpha NO debe unificarse con CB-0038');
        assert.strictEqual(pulphaRow.usa_cuenta_compartida, false, 'Pulpha NO debe usar cuenta compartida genérica');
        assert(pulphaCodigoBunker && pulphaCodigoBunker !== CODIGO_TITULAR_MADRE, 'Pulpha debe tener código CB-NODO-xxx propio');
        assert.strictEqual(/\blamda\b/i.test(pulphaRow.alias_bancario_display || ''), false, 'Alias bancario default no debe exponer LAMDA');

        const ccPulphaRow = (await db.query(
            `SELECT id, codigo_bunker_cliente, saldo, estado FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
            [pulphaCodigoBunker]
        )).rows[0];
        assert(ccPulphaRow, `Pulpha (${pulphaCodigoBunker}) debe tener Cuenta Corriente propia`);
        assert.strictEqual(ccPulphaRow.estado, 'ACTIVA', 'La Cuenta Corriente de Pulpha debe estar ACTIVA (nunca ARCHIVADA_UNIFICADA)');
        ccPulphaId = Number(ccPulphaRow.id);
        ccPulphaSaldoBase = Number(ccPulphaRow.saldo || 0);

        const cliOpRow = (await db.query(
            `SELECT id, cliente_id FROM public.clientes WHERE id = $1 LIMIT 1`,
            [Number(pulphaRow.cliente_operativo_id)]
        )).rows[0];
        assert(cliOpRow, 'Pulpha debe tener cliente_operativo_id válido en public.clientes');
        assert.strictEqual(
            CLIENTES_LEGACY_PROHIBIDOS.has(Number(cliOpRow.cliente_id)),
            false,
            `Pulpha jamás debe colisionar con clientes legacy 441/608/619 (actual=${cliOpRow.cliente_id})`
        );
        assert(Number(cliOpRow.cliente_id) >= 9001, `cliente_id operativo debe ser >= 9001 (actual=${cliOpRow.cliente_id})`);

        // Baselines de CB-0038 (NO debe recibir ni 1 movimiento durante todo el flujo)
        const ccCb38Row = (await db.query(
            `SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
            [CODIGO_TITULAR_MADRE]
        )).rows[0];
        assert(ccCb38Row, 'Debe existir Cuenta Corriente de CB-0038 para controlar aislamiento');
        ccCb38Id = Number(ccCb38Row.id);
        ccCb38SaldoBase = Number(ccCb38Row.saldo || 0);
        ccCb38MovsBase = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`,
            [ccCb38Id]
        )).rows[0].cnt);

        // Validar assets e imagen térmica 1-bit pura 614x128
        const pulphaImgDir = path.resolve(__dirname, '../src/produccion/img/nodos/pulpha');
        for (const reqFile of [
            'isotipo.svg', 'logo-principal.svg', 'logo-horizontal.svg', 'favicon.svg', 'logo-cuadrado.svg',
            'isotipo.png', 'logo-principal.png', 'logo-horizontal.png', 'logo-cuadrado.png',
            'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'og-share.png',
            'logo-termico-bn.png'
        ]) {
            assert(fs.existsSync(path.join(pulphaImgDir, reqFile)), `Falta asset Pulpha: ${reqFile}`);
        }

        const thermalBuf = fs.readFileSync(path.join(pulphaImgDir, 'logo-termico-bn.png'));
        const { data: thRaw, info: thInfo } = await sharp(thermalBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.strictEqual(thInfo.width, 614, 'logo-termico-bn.png debe medir 614px de ancho');
        assert.strictEqual(thInfo.height, 128, 'logo-termico-bn.png debe medir 128px de alto');
        let grayCount = 0;
        let transpCount = 0;
        for (let i = 0; i < thRaw.length; i += 4) {
            const [r, g, b, a] = [thRaw[i], thRaw[i + 1], thRaw[i + 2], thRaw[i + 3]];
            if (a !== 255) transpCount++;
            else if (!((r === 0 && g === 0 && b === 0) || (r === 255 && g === 255 && b === 255))) grayCount++;
        }
        assert.strictEqual(transpCount, 0, 'logo-termico-bn.png 1-bit no debe tener transparencia');
        assert.strictEqual(grayCount, 0, 'logo-termico-bn.png 1-bit debe tener 0 píxeles grises');
        assert(String(pulphaRow.logo_zpl_gfa || '').startsWith('^GFA,2668,2668,46,'), 'logo_zpl_gfa debe corresponder a 368x58 banner completo');

        // Validar vínculo RUTA_JUEVES_LP en modo SOLO_RUTA_LOCAL ($0)
        const linkJuevesRow = (await db.query(
            `SELECT rn.*, r.codigo, r.id AS rm_id
             FROM public.logistica_rutas_maestras_nodos rn
             JOIN public.logistica_rutas_maestras r ON r.id = rn.ruta_maestra_id
             WHERE rn.nodo_id = $1 AND r.codigo = 'RUTA_JUEVES_LP'
             LIMIT 1`,
            [pulphaId]
        )).rows[0];
        assert(linkJuevesRow && linkJuevesRow.autorizado_lamda && linkJuevesRow.activo_nodo, 'Pulpha debe estar vinculado activo a RUTA_JUEVES_LP');
        assert.strictEqual(linkJuevesRow.modo_coexistencia_postal, 'SOLO_RUTA_LOCAL');
        assert.strictEqual(Number(linkJuevesRow.tarifa_neta_override), 0);
        const rutaJuevesId = Number(linkJuevesRow.rm_id);

        // Validar video bienvenida HD con pista de audio AAC activa
        assert.strictEqual(pulphaRow.config_video_bienvenida?.tiene_video, true, 'Pulpha debe tener video de bienvenida ingestado');
        assert.strictEqual(pulphaRow.config_video_bienvenida?.tiene_audio, true, 'Video de Pulpha debe tener pista de audio AAC');
        assert.strictEqual(Number(pulphaRow.config_video_bienvenida?.width), 720, 'Video de Pulpha debe ser HD 720px de ancho');
        assert.strictEqual(Number(pulphaRow.config_video_bienvenida?.height), 1280, 'Video de Pulpha debe ser 1280px de alto (9:16)');
        assert(
            fs.existsSync(path.resolve(__dirname, '../src/produccion/assets/videos/pulpha-bienvenida-mudo.mp4')),
            'Debe existir archivo mudo para CapCut en src/produccion/assets/videos/pulpha-bienvenida-mudo.mp4'
        );
        assert(
            fs.existsSync(path.resolve(__dirname, '../src/produccion/assets/videos/pulpha-bienvenida-master.mp4')),
            'Debe existir video base en src/produccion/assets/videos/pulpha-bienvenida-master.mp4'
        );

        console.log('✅ Pre-check estructural Pulpha OK (CB-NODO-005 ACTIVA, 0-colisión 441/608/619, thermal 1-bit 614x128, RUTA_JUEVES_LP $0).');

        // =========================================================================
        // 1. Levantar servidor Express unificado efímero (Nodos + Logística PC + Móvil)
        // =========================================================================
        const app = express();
        app.use(express.json({ limit: '5mb' }));
        app.use('/api/produccion/nodos', require('../src/produccion/routes/nodosBarrialesRoutes'));

        const appLog = express();
        appLog.use(express.json({ limit: '5mb' }));
        appLog.use(dbMiddleware);
        appLog.use('/api/logistica/rutas', require('../src/logistica/routes/rutas'));
        appLog.use('/api/logistica/rutas-maestras', require('../src/logistica/routes/rutasMaestras'));
        appLog.use('/api/logistica/movil', require('../src/logistica/routes/movil'));

        // Montar ambos routers sobre la misma app HTTP efímera
        app.use('/api/logistica/rutas', appLog);
        const unifiedApp = express();
        unifiedApp.use(express.json({ limit: '5mb' }));
        unifiedApp.use('/api/produccion/nodos', require('../src/produccion/routes/nodosBarrialesRoutes'));
        unifiedApp.use(dbMiddleware);
        unifiedApp.use('/api/logistica/rutas', require('../src/logistica/routes/rutas'));
        unifiedApp.use('/api/logistica/rutas-maestras', require('../src/logistica/routes/rutasMaestras'));
        unifiedApp.use('/api/logistica/movil', require('../src/logistica/routes/movil'));

        await new Promise((resolve) => {
            server = http.createServer(unifiedApp);
            server.listen(0, '127.0.0.1', () => {
                const { port } = server.address();
                baseUrl = `http://127.0.0.1:${port}`;
                resolve();
            });
        });
        console.log(`[TEST-FASE5] Express unificado efímero escuchando en ${baseUrl}`);

        const choferRes = await db.query(`SELECT id FROM public.usuarios WHERE activo = true ORDER BY id ASC LIMIT 1`);
        assert(choferRes.rows.length === 1);
        const choferId = Number(choferRes.rows[0].id);
        const tokenMovil = Buffer.from(`${choferId}:${Date.now()}`).toString('base64');

        // =========================================================================
        // 2. ESCENARIO A (Modo Captura Abierta ON): /tienda/pulpha + Panel Gestor
        // =========================================================================
        const antesCorteIso = '2026-12-09T09:00:00-03:00'; // Miércoles 09:00 < 10:00 corte Jueves
        const portalRes = await apiJson(
            baseUrl,
            'GET',
            `/api/produccion/nodos/portal/${SLUG_PULPHA}?fecha_simulada=${encodeURIComponent(antesCorteIso)}`
        );
        assert.strictEqual(portalRes.status, 200);
        assert.strictEqual(portalRes.json.ok, true);
        assert.strictEqual(portalRes.json.nodo.solo_ruta_local, true, 'Pulpha debe exponer solo_ruta_local=true');
        assert.strictEqual(portalRes.json.nodo.tiene_rutas_locales, true);
        assert.strictEqual(portalRes.json.nodo.modo_captura_abierta, true, 'Pulpha debe exponer modo_captura_abierta=true');
        assert.strictEqual(portalRes.json.nodo.alias_bancario_display, 'PULPHA.LA.PLATA');
        assert.strictEqual(
            (portalRes.json.rutas_locales?.poligonos_cobertura || []).length,
            0,
            'En modo captura abierta NO se deben enviar ni dibujar polígonos al comprador'
        );
        assert.strictEqual(
            portalRes.json.proxima_entrega?.asignada,
            null,
            'En modo captura abierta NO debe prometer día fijo de próxima entrega'
        );
        afirmarSinMencionLamdaRecursivo(portalRes.json.nodo, 'portal.nodo', new Set(['video_bienvenida']));
        afirmarSinMencionLamdaRecursivo(portalRes.json.proxima_entrega, 'portal.proxima_entrega');

        const ofertaPrueba = (portalRes.json.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 5);
        assert(ofertaPrueba, 'Pulpha debe tener al menos 1 producto publicado con stock >= 5');
        testSku = ofertaPrueba.sku_nodo;

        // Verificar acceso Panel Gestor real con gestor_token
        const panelGestorRes = await apiJson(
            baseUrl,
            'GET',
            `/api/produccion/nodos/portal/${SLUG_PULPHA}?vista=gestor&t=${encodeURIComponent(pulphaRow.gestor_token)}`
        );
        assert.strictEqual(panelGestorRes.status, 200, 'Panel Gestor debe autenticar correctamente con gestor_token');
        assert.strictEqual(panelGestorRes.json.nodo.slug, SLUG_PULPHA);

        // Baselines de stock antes de reservar/despachar
        const stockAntes = Number((await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        )).rows[0]?.stock_consolidado || 0);

        const prevVecino = await db.query(
            `SELECT id FROM public.nodos_vecinos WHERE nodo_id = $1 AND telefono_whatsapp = $2 LIMIT 1`,
            [pulphaId, telVecinoTest]
        );
        vecinoExistiaAntes = prevVecino.rows.length > 0;

        // =========================================================================
        // 3. Cotización en Captura Abierta: Gran La Plata fuera de polígono Jueves -> $0
        // =========================================================================
        const cotInRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PUNTO_LA_PLATA_FUERA_JUEVES.lat,
            longitud: PUNTO_LA_PLATA_FUERA_JUEVES.lng,
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: ofertaPrueba.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotInRes.status, 200);
        assert.strictEqual(cotInRes.json.modo_captura_abierta, true);
        assert.strictEqual(cotInRes.json.opciones.length, 1, 'Captura abierta en Gran La Plata debe ofrecer 1 única opción local sin Zipnova');
        const opAbierta = cotInRes.json.opciones[0];
        assert.strictEqual(opAbierta.opcion_id, 'RUTA_LOCAL_ABIERTA:0');
        assert.strictEqual(opAbierta.es_captura_abierta, true);
        assert.strictEqual(opAbierta.operador_postal, 'ENVIO_LOCAL_PROGRAMADO');
        assert.strictEqual(opAbierta.proveedor_api, 'ENVIO_LOCAL_PROGRAMADO');
        assert.strictEqual(opAbierta.ruta_maestra_id, null, 'En captura abierta la ruta maestra arranca NULL');
        assert.strictEqual(Number(opAbierta.precio_final_cliente), 0, 'Tarifa captura abierta Pulpha debe ser $0');
        assert(String(opAbierta.plazo_label || '').toLowerCase().includes('confirmar'));
        afirmarSinMencionLamdaRecursivo(cotInRes.json, 'cotizar_captura_abierta');

        const cotOutRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PUNTO_FUERA_POLIGONO.lat,
            longitud: PUNTO_FUERA_POLIGONO.lng,
            fecha_hora_simulada: antesCorteIso,
            items: [{ oferta_id: ofertaPrueba.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotOutRes.status, 200);
        assert.strictEqual(cotOutRes.json.opciones.length, 0, 'Fuera de Gran La Plata NO debe hacer fallback a Zipnova en SOLO_RUTA_LOCAL');
        assert.strictEqual(cotOutRes.json.fuera_de_zona_local, true);

        // =========================================================================
        // 4. Compra en /tienda/pulpha (Captura Abierta) -> Reserva 1x y ruta_maestra_id NULL
        // =========================================================================
        const pedCreateRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Camila Test Pulpha',
            vecino_telefono: telVecinoTest,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            fecha_hora_simulada: antesCorteIso,
            latitud: PUNTO_LA_PLATA_FUERA_JUEVES.lat,
            longitud: PUNTO_LA_PLATA_FUERA_JUEVES.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            postal: {
                opcion_id: opAbierta.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 60',
                altura: '1420',
                referencias_domicilio: 'Casa esquina',
                destinatario_nombre: 'Camila Test Pulpha',
                latitud: PUNTO_LA_PLATA_FUERA_JUEVES.lat,
                longitud: PUNTO_LA_PLATA_FUERA_JUEVES.lng
            },
            items: [{ oferta_id: ofertaPrueba.oferta_id, cantidad: 1 }]
        });
        assert(
            pedCreateRes.status === 200 || pedCreateRes.status === 201,
            `Error creando pedido Pulpha (${pedCreateRes.status}): ${JSON.stringify(pedCreateRes.json)}`
        );
        assert.strictEqual(pedCreateRes.json.ok, true);
        const pedidoCreado = pedCreateRes.json.pedido;
        pedidoId = Number(pedidoCreado.id);
        codigoPedido = pedidoCreado.codigo_pedido;
        trackingToken = pedidoCreado.tracking_token;
        vecinoId = Number(pedidoCreado.vecino_id);
        const idHibrido = `NL-${pedidoId}`;

        assert.strictEqual(pedidoCreado.ruta_maestra_id, null, 'Pedido en captura abierta debe nacer con ruta_maestra_id NULL');
        assert(Math.abs(Number(pedidoCreado.latitud) - PUNTO_LA_PLATA_FUERA_JUEVES.lat) < 0.0005, 'Debe persistir latitud exacta');
        assert(Math.abs(Number(pedidoCreado.longitud) - PUNTO_LA_PLATA_FUERA_JUEVES.lng) < 0.0005, 'Debe persistir longitud exacta');
        assert.strictEqual(pedidoCreado.reserva_stock_estado, 'ACTIVA', 'Pedido transferencia debe reservar stock 1x activo');
        assert(pedidoCreado.reserva_stock_expira_at, 'Reserva debe quedar atada al vencimiento de ciclo/transferencia');
        afirmarSinMencionLamdaRecursivo(pedCreateRes.json.nodo_pago_info, 'crear_pedido.nodo_pago_info');
        afirmarSinMencionLamdaRecursivo(pedidoCreado, 'crear_pedido.pedido', new Set(['ruta_referencia_origen']));

        console.log(`✅ Pedido #${codigoPedido} (${idHibrido}) creado en Pulpha Captura Abierta (ruta NULL, lat/lng guardados, $0).`);

        // =========================================================================
        // 5. Conciliación / Aprobación de transferencia -> Solo CB-NODO-005 (CB-0038 INTACTO)
        // =========================================================================
        const concRes = await apiJson(
            baseUrl,
            'POST',
            `/api/produccion/nodos/liquidacion/pedidos/${pedidoId}/conciliar-pago`,
            {
                medio_pago: 'TRANSFERENCIA',
                titular_transferencia: 'CAMILA TEST PULPHA',
                comprobante_referencia: `TRF-F5-${codigoPedido}`,
                responsable: 'Admin Lab Fase 5'
            }
        );
        assert.strictEqual(concRes.status, 200, `Error conciliando transferencia: ${JSON.stringify(concRes.json)}`);

        const movsCreditoPulpha = (await db.query(
            `SELECT id, cuenta_corriente_id, tipo_movimiento, monto, metadatos
             FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1
               AND (metadatos->>'pedido_id')::int = $2`,
            [ccPulphaId, pedidoId]
        )).rows;
        assert.strictEqual(movsCreditoPulpha.length, 1, 'Crédito de transferencia debe impactar en Cta Cte propia de Pulpha (CB-NODO-005)');
        assert.strictEqual(movsCreditoPulpha[0].tipo_movimiento, 'CREDITO');
        movsCcPulphaIds.push(Number(movsCreditoPulpha[0].id));

        const ccCb38PostCredCnt = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`,
            [ccCb38Id]
        )).rows[0].cnt);
        const ccCb38PostCredSaldo = Number((await db.query(
            `SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1`,
            [ccCb38Id]
        )).rows[0].saldo);
        assert.strictEqual(ccCb38PostCredCnt, ccCb38MovsBase, 'CRÍTICO: CB-0038 no debe recibir créditos de Pulpha');
        assert.strictEqual(ccCb38PostCredSaldo, ccCb38SaldoBase, 'CRÍTICO: saldo CB-0038 debe permanecer intacto');

        // =========================================================================
        // 6. Mesa de Armado (/deposito-nodos) + Etiqueta Térmica Zebra ZPL Marca Blanca
        // =========================================================================
        const despRes = await apiJson(
            baseUrl,
            'POST',
            `/api/produccion/nodos/deposito/fulfillment/${pedidoId}/despachar`,
            {
                operador_postal: 'LOGISTICA_LOCAL_LAMDA',
                costo_flete_lamda: 0,
                override_flete_cero_motivo: 'Ruta del Jueves Pulpha $0',
                despachado_por: 'Deposito Pulpha Lab'
            }
        );
        assert.strictEqual(despRes.status, 200, `Error despachando en Mesa Armado: ${JSON.stringify(despRes.json)}`);
        assert.strictEqual(despRes.json.despacho.estado_operativo, 'LISTO_RUTA_LAMDA');
        assert.strictEqual(despRes.json.despacho.estado_entrega_lamda, 'PENDIENTE_ASIGNAR');
        assert(String(despRes.json.despacho.numero_tracking).startsWith('ENV-'));

        const movsPostDespachoPulpha = (await db.query(
            `SELECT id, tipo_movimiento, monto, metadatos
             FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1
               AND (metadatos->>'pedido_id')::int = $2
             ORDER BY id ASC`,
            [ccPulphaId, pedidoId]
        )).rows;
        assert.strictEqual(movsPostDespachoPulpha.length, 2, 'Cta Cte Pulpha debe tener 1 CREDITO + 1 DEBITO');
        const movDebito = movsPostDespachoPulpha.find(m => m.tipo_movimiento === 'DEBITO');
        assert(movDebito, 'Debe existir DEBITO en Cta Cte propia de Pulpha');
        assert.strictEqual(movDebito.metadatos?.codigo_bunker_cuenta_impactada, pulphaCodigoBunker);
        assert.strictEqual(movDebito.metadatos?.usa_cuenta_madre_unificada, false);
        assert(Number(movDebito.metadatos?.retencion_fiscal_margen || 0) >= 0);
        movsCcPulphaIds.push(Number(movDebito.id));

        const ccCb38PostDespCnt = Number((await db.query(
            `SELECT COUNT(*)::int AS cnt FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`,
            [ccCb38Id]
        )).rows[0].cnt);
        const ccCb38PostDespSaldo = Number((await db.query(
            `SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1`,
            [ccCb38Id]
        )).rows[0].saldo);
        assert.strictEqual(ccCb38PostDespCnt, ccCb38MovsBase, 'CRÍTICO: CB-0038 sigue sin movimientos tras despacho');
        assert.strictEqual(ccCb38PostDespSaldo, ccCb38SaldoBase, 'CRÍTICO: saldo CB-0038 intacto tras despacho');

        // Verificar descuento físico de stock 1x
        const stockLuegoDesp = Number((await db.query(
            `SELECT COALESCE(stock_consolidado, 0)::numeric(12,3) AS stock_consolidado
             FROM public.stock_real_consolidado
             WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)
             LIMIT 1`,
            [testSku]
        )).rows[0]?.stock_consolidado || 0);
        deltaStockRestaurar = Number((stockAntes - stockLuegoDesp).toFixed(3));
        assert(stockLuegoDesp < stockAntes, `Debe descontar stock físico 1x (${stockAntes} -> ${stockLuegoDesp})`);

        // Verificar etiqueta ZPL Marca Blanca con ^GFA real de Pulpha
        const etqRes = await apiJson(
            baseUrl,
            'GET',
            `/api/produccion/nodos/deposito/fulfillment/${pedidoId}/etiqueta-zpl`
        );
        assert.strictEqual(etqRes.status, 200);
        const etq = etqRes.json.etiqueta || etqRes.json;
        assert(etq.zpl_cara_cliente && etq.preview_rollo_base64, 'Debe generar ZPL y preview_rollo_base64');
        assert.strictEqual(/\blamda\b/i.test(etq.zpl_cara_cliente), false, 'Cara cliente ZPL debe tener 0 menciones a LAMDA');
        assert.strictEqual(etq.zpl_cara_cliente.includes('^BQ'), false, 'Cara cliente ZPL NO debe incluir QR (^BQ)');
        assert(etq.zpl_cara_cliente.includes('^GFA,'), 'Cara cliente ZPL debe embeber ^GFA térmico real de Pulpha');
        assert(/#NB-\d+/i.test(etq.zpl_cara_cliente), `Cara cliente ZPL debe mostrar micro-referencia #NB-*:\n${etq.zpl_cara_cliente}`);
        assert(etq.zpl_cara_cliente.includes('TEL:'), 'Cara cliente ZPL debe incluir teléfono del destinatario');

        if (process.env.PULPHA_ZPL_PREVIEW_OUT && String(etq.preview_rollo_base64 || '').startsWith('data:image/png;base64,')) {
            const b64 = etq.preview_rollo_base64.replace(/^data:image\/png;base64,/, '');
            fs.mkdirSync(path.dirname(process.env.PULPHA_ZPL_PREVIEW_OUT), { recursive: true });
            fs.writeFileSync(process.env.PULPHA_ZPL_PREVIEW_OUT, Buffer.from(b64, 'base64'));
        }

        console.log(`✅ Mesa de Armado + ZPL Marca Blanca + Cta Cte ${pulphaCodigoBunker} OK (CB-0038 100% intacto).`);

        // =========================================================================
        // 7. Parada NL- en Logística PC -> Asignación Posterior a Ruta Jueves -> PWA Chofer -> Hito 6
        // =========================================================================
        const poolPcRes = await apiJson(baseUrl, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        assert.strictEqual(poolPcRes.status, 200);
        const itemPoolNL = (poolPcRes.json.data || []).find(x => x.id === idHibrido);
        assert(itemPoolNL, 'NL- visible en Pool PC');
        assert.strictEqual(itemPoolNL.ruta_maestra_id, null, 'NL- en captura abierta llega al Pool PC con ruta_maestra_id NULL');
        assert.strictEqual((poolPcRes.json.data || []).filter(x => x.id_presupuesto_ext === codigoPedido).length, 0, 'Sin duplicado en presupuestos');

        // Asignación posterior desde Logística PC + regla INCLUIR persistente para comprador
        const asignarRutaRes = await apiJson(
            baseUrl,
            'POST',
            `/api/logistica/rutas-maestras/pedidos-locales/${pedidoId}/asignar-ruta`,
            {
                ruta_maestra_id: rutaJuevesId,
                guardar_asignacion_vecino: true
            }
        );
        assert.strictEqual(asignarRutaRes.status, 200, `Error asignando ruta posterior: ${JSON.stringify(asignarRutaRes.json)}`);
        assert.strictEqual(asignarRutaRes.json.success, true);
        assert.strictEqual(Number(asignarRutaRes.json.data.ruta_maestra_id), rutaJuevesId);
        assert.strictEqual(asignarRutaRes.json.data.asignacion_vecino_guardada, true);

        const pedDbPostAsig = (await db.query(
            `SELECT ruta_maestra_id FROM public.nodos_pedidos_vecinos WHERE id = $1`,
            [pedidoId]
        )).rows[0];
        assert.strictEqual(Number(pedDbPostAsig.ruta_maestra_id), rutaJuevesId, 'ruta_maestra_id debe actualizarse en BD tras asignación');

        const reglaVecinoRow = (await db.query(
            `SELECT a.id, a.tipo_regla, a.motivo, a.nodo_vecino_id, a.nodo_vecino_domicilio_id
             FROM public.logistica_rutas_maestras_asignaciones a
             LEFT JOIN public.nodos_vecinos_domicilios nvd ON nvd.id = a.nodo_vecino_domicilio_id
             WHERE a.ruta_maestra_id = $1
               AND (a.nodo_vecino_id = $2 OR nvd.vecino_id = $2)
             LIMIT 1`,
            [rutaJuevesId, vecinoId]
        )).rows[0];
        assert(reglaVecinoRow && reglaVecinoRow.tipo_regla === 'INCLUIR', 'Debe crear regla INCLUIR para comprador (o su domicilio)');

        const crearRutaRes = await apiJson(baseUrl, 'POST', '/api/logistica/rutas', {
            nombre_ruta: 'TEST FASE 5 - Pulpha Ruta Jueves',
            fecha_salida: '2026-12-10T08:30',
            id_chofer: choferId,
            id_vehiculo: 'LYU622',
            ruta_maestra_id: rutaJuevesId,
            fecha_operativa: '2026-12-10',
            ids_presupuestos: [idHibrido]
        });
        assert.strictEqual(crearRutaRes.status, 201);
        const rutaId = Number(crearRutaRes.json.data.id);
        rutasCreadasIds.push(rutaId);

        const poolMovilRes = await apiJson(baseUrl, 'GET', `/api/logistica/movil/ruta-activa?id=${rutaId}`, null, tokenMovil);
        assert.strictEqual(poolMovilRes.status, 200);
        assert.strictEqual((poolMovilRes.json.data.nodos_locales || []).filter(n => n.id === idHibrido).length, 1);

        const msgIni = construirMensajeInicioRutaNodoLocal({
            nombreMarca: 'Pulpha',
            codigoPedido,
            vecinoNombre: 'Camila Test Pulpha'
        });
        assert.strictEqual(/\blamda\b/i.test(msgIni), false);
        assert(msgIni.includes('Pulpha'));

        const iniciarRes = await apiJson(baseUrl, 'PUT', `/api/logistica/movil/rutas/${rutaId}/estado`, {
            estado: 'EN_CAMINO',
            notificar_clientes: false
        }, tokenMovil);
        assert.strictEqual(iniciarRes.status, 200);

        const confirmarRes = await apiJson(baseUrl, 'POST', '/api/logistica/movil/entregas/confirmar', {
            id_presupuesto: idHibrido,
            tipo_confirmacion: 'detallada',
            nuevo_estado: 'ENTREGADO',
            receptor_nombre: 'Camila Test Pulpha',
            receptor_dni: '33444555',
            observaciones: 'Entregado ok E2E Fase 5',
            latitud: PUNTO_LA_PLATA_FUERA_JUEVES.lat,
            longitud: PUNTO_LA_PLATA_FUERA_JUEVES.lng,
            notificar_cliente: false
        }, tokenMovil);
        assert.strictEqual(confirmarRes.status, 200);
        assert.strictEqual(confirmarRes.json.estado_logistico, 'ENTREGADO');
        assert.strictEqual(confirmarRes.json.hito_tracking_actual, 6);

        const msgEnt = construirMensajeEntregaNodoLocal({
            nombreMarca: 'Pulpha',
            codigoPedido,
            vecinoNombre: 'Camila Test Pulpha'
        });
        assert.strictEqual(/\blamda\b/i.test(msgEnt), false);

        // Tracking público final 0-"LAMDA"
        const segRes = await apiJson(
            baseUrl,
            'GET',
            `/api/produccion/nodos/tienda/${SLUG_PULPHA}/seguimiento/${encodeURIComponent(trackingToken)}`
        );
        assert.strictEqual(segRes.status, 200);
        assert.strictEqual(segRes.json.seguimiento.hito_actual, 6);
        afirmarSinMencionLamdaRecursivo(segRes.json, 'tracking_publico_final', new Set(['alias_bancario_display', 'alias']));

        console.log('✅ Logística PC + Asignación Posterior + PWA Chofer + Hito 6 ENTREGADO + Tracking público 0-"LAMDA" OK.');

        // =========================================================================
        // 8. ESCENARIO B (Modo Polígonos Visibles: ruta_local_captura_abierta = false)
        // =========================================================================
        await db.query(
            `UPDATE public.nodos_maestro
             SET modulos_activos = COALESCE(modulos_activos, '{}'::jsonb) || '{"ruta_local_captura_abierta": false}'::jsonb
             WHERE id = $1`,
            [pulphaId]
        );

        const portalPolyRes = await apiJson(
            baseUrl,
            'GET',
            `/api/produccion/nodos/portal/${SLUG_PULPHA}?fecha_simulada=${encodeURIComponent(antesCorteIso)}`
        );
        assert.strictEqual(portalPolyRes.status, 200);
        assert.strictEqual(portalPolyRes.json.nodo.modo_captura_abierta, false, 'Con switch OFF debe volver a modo polígonos');
        assert(
            (portalPolyRes.json.rutas_locales?.poligonos_cobertura || []).length >= 1,
            'Con switch OFF debe exponer al menos 1 polígono de cobertura'
        );
        assert(
            portalPolyRes.json.proxima_entrega?.asignada,
            'Con switch OFF debe calcular próxima entrega según calendario de rutas'
        );

        const cotPolyInRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PUNTO_DENTRO_JUEVES.lat,
            longitud: PUNTO_DENTRO_JUEVES.lng,
            fecha_hora_simulada: antesCorteIso,
            vecino_telefono: '2215559999',
            items: [{ oferta_id: ofertaPrueba.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotPolyInRes.status, 200);
        assert.strictEqual(cotPolyInRes.json.modo_captura_abierta, false);
        assert.strictEqual(cotPolyInRes.json.opciones.length, 1);
        assert(String(cotPolyInRes.json.opciones[0].opcion_id || '').startsWith(`RUTA_LOCAL:${rutaJuevesId}:`));

        const cotPolyOutRes = await apiJson(baseUrl, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PUNTO_LA_PLATA_FUERA_JUEVES.lat,
            longitud: PUNTO_LA_PLATA_FUERA_JUEVES.lng,
            fecha_hora_simulada: antesCorteIso,
            vecino_telefono: '2215559999',
            items: [{ oferta_id: ofertaPrueba.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotPolyOutRes.status, 200);
        assert.strictEqual(cotPolyOutRes.json.opciones.length, 0, 'Con switch OFF, punto fuera del polígono sin regla INCLUIR debe rechazarse');
        assert.strictEqual(cotPolyOutRes.json.fuera_de_zona_local, true);

        console.log('✅ Escenario B (Modo Polígonos Visibles con switch OFF) OK.');
        console.log('🎉 [TEST-FASE5] SUITE E2E DUAL DE PULPHA (CAPTURA ABIERTA + POLÍGONOS) APROBADA SIN OBSERVACIONES.');
    } finally {
        console.log('🧹 [TEST-FASE5] Revirtiendo fixtures transaccionales sintéticos (preservando Pulpha aprovisionado)...');
        try {
            if (server) {
                await new Promise(resolve => server.close(() => resolve()));
            }
            if (pulphaId && modulosActivosOriginal) {
                await db.query(
                    `UPDATE public.nodos_maestro SET modulos_activos = $2::jsonb WHERE id = $1`,
                    [pulphaId, JSON.stringify(modulosActivosOriginal)]
                ).catch(() => {});
            }
            for (const rid of rutasCreadasIds) {
                await db.query(`UPDATE public.nodos_pedidos_vecinos SET id_ruta_lamda = NULL WHERE id_ruta_lamda = $1`, [rid]).catch(() => {});
                await db.query(`DELETE FROM public.rutas WHERE id = $1`, [rid]).catch(() => {});
            }
            if (movsCcPulphaIds.length > 0) {
                await db.query(
                    `DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`,
                    [movsCcPulphaIds]
                ).catch(() => {});
            }
            if (ccPulphaId) {
                await db.query(
                    `UPDATE public.factura_cuentas_corrientes SET saldo = $2, actualizada_en = NOW() WHERE id = $1`,
                    [ccPulphaId, ccPulphaSaldoBase]
                ).catch(() => {});
            }
            if (codigoPedido) {
                await db.query(
                    `DELETE FROM public.stock_ventas_movimientos
                     WHERE referencia_pedido_codigo = $1
                       AND origen_ingreso IN ('reparto_local_ruta_maestra', 'fulfillment_paqueteria')`,
                    [codigoPedido]
                ).catch(() => {});
                if (deltaStockRestaurar > 0 && testSku) {
                    await db.query(
                        `UPDATE public.stock_real_consolidado
                         SET stock_consolidado = stock_consolidado + $2
                         WHERE UPPER(articulo_numero) = UPPER($1) OR UPPER(codigo_barras) = UPPER($1)`,
                        [testSku, deltaStockRestaurar]
                    ).catch(() => {});
                }
                await db.query(
                    `DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = $1)`,
                    [codigoPedido]
                ).catch(() => {});
                await db.query(`DELETE FROM public.presupuestos WHERE id_presupuesto_ext = $1`, [codigoPedido]).catch(() => {});
            }
            if (pedidoId) {
                await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_cobros_banco WHERE pedido_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [pedidoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedidoId]).catch(() => {});
            }
            if (pulphaId) {
                await db.query(
                    `DELETE FROM public.nodos_alias_vecinos_aprendidos WHERE nodo_id = $1 AND titular_normalizado = 'CAMILA TEST PULPHA'`,
                    [pulphaId]
                ).catch(() => {});
            }
            if (vecinoId && !vecinoExistiaAntes) {
                await db.query(
                    `DELETE FROM public.logistica_rutas_maestras_asignaciones
                     WHERE nodo_vecino_id = $1
                        OR nodo_vecino_domicilio_id IN (SELECT id FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1)`,
                    [vecinoId]
                ).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1`, [vecinoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_tienda_carritos_activos WHERE vecino_id = $1`, [vecinoId]).catch(() => {});
                await db.query(`DELETE FROM public.nodos_vecinos WHERE id = $1`, [vecinoId]).catch(() => {});
            }
        } catch (cleanErr) {
            console.error('⚠️ Error en limpieza Fase 5:', cleanErr.message);
        }
    }
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [TEST-FASE5] FALLÓ:', err);
        process.exit(1);
    });
