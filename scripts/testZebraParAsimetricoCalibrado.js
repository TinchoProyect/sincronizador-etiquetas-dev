'use strict';

/**
 * Test E2E — Calibración ZPL Par Asimétrico (50×25 mm reales · ~200 dots)
 * Auto-trim de PNG térmico, centrado ^FB400,1,0,C en ambas columnas y teléfono dinámico del Nodo.
 * 100% SOLO LABORATORIO (`DB_NAME=etiquetas_pruebas`, `LAMDA_MODO_LABORATORIO=true`).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || modoLab !== 'true') {
    console.error('❌ [TEST-ZEBRA-CALIB] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true.');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const {
    generarPreviewVisualEtiquetaSimpleAsimetrica,
    parsearDimensionesGfa
} = require('../src/produccion/utils/zplLogoConverter');

const PROD_URL = 'http://127.0.0.1:3002';
const TEL_CLIENTE_TEST = '2215540096';

async function httpJson(url, method = 'GET', body = null) {
    const r = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, text, json };
}

function afirmarCoordenadasYDentroDe200(zpl = '', etiqueta = 'ZPL') {
    const matches = [...String(zpl || '').matchAll(/\^FO\d+,(\d+)/g)];
    assert(matches.length >= 4, `${etiqueta}: deben existir comandos ^FO con coordenadas Y`);
    for (const m of matches) {
        const y = Number(m[1]);
        assert(y >= 10 && y <= 175, `${etiqueta}: coordenada Y=${y} fuera de rango físico seguro (10..175 dentro de 200 dots)`);
    }
}

async function main() {
    console.log('🧪 [TEST-ZEBRA-CALIB] Validando calibración 50x25mm (200 dots), auto-trim, ^FB400,1,0,C y teléfono dinámico...');

    const createdPedidos = [];
    let pulphaId = null;
    let pulphaPerfilOriginal = null;

    try {
        const pulRow = (await db.query(
            `SELECT id, slug, gestor_telefono, config_perfil_publico
             FROM public.nodos_maestro
             WHERE LOWER(slug) = 'pulpha'
             LIMIT 1`
        )).rows[0];
        assert(pulRow, 'Debe existir pulpha en etiquetas_pruebas');
        pulphaId = Number(pulRow.id);
        pulphaPerfilOriginal = pulRow.config_perfil_publico ? JSON.parse(JSON.stringify(pulRow.config_perfil_publico)) : {};

        // Buscar oferta en Pulpha con stock
        const portalRes = await httpJson(`${PROD_URL}/api/produccion/nodos/portal/pulpha`);
        assert.strictEqual(portalRes.status, 200);
        const ofertaPul = (portalRes.json?.ofertas_publicadas || []).find(o => !o.es_combo && Number(o.stock_disponible || 0) >= 2)
            || (portalRes.json?.ofertas_publicadas || [])[0];
        assert(ofertaPul, 'Debe haber oferta con stock en Pulpha');

        const pedRes = await nodosService.crearPedidoVecinoTienda('pulpha', {
            vecino_nombre: 'Edit Nunez',
            vecino_telefono: TEL_CLIENTE_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: -34.9205,
            longitud: -57.9536,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: 'RUTA_LOCAL_ABIERTA:0',
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 50',
                altura: '100',
                latitud: -34.9205,
                longitud: -57.9536
            },
            items: [{ oferta_id: ofertaPul.oferta_id, cantidad: 1 }]
        });
        const pid = Number(pedRes.pedido.id);
        const pedCodigo = String(pedRes.pedido.codigo_pedido);
        createdPedidos.push(pid);

        // 1. Etiqueta Pulpha por HTTP (:3002) con teléfono público por defecto (221-661-5746)
        const rEtq1 = await httpJson(`${PROD_URL}/api/produccion/nodos/deposito/fulfillment/${pid}/etiqueta-zpl?copias=1`);
        assert.strictEqual(rEtq1.status, 200, `GET etiqueta-zpl falló: ${rEtq1.text}`);
        const etq1 = rEtq1.json.etiqueta || rEtq1.json;
        const zpl1 = String(etq1.zpl_cara_cliente || etq1.zpl || '');

        assert.strictEqual(zpl1.includes('^LL280'), false, 'ZPL calibrado NO debe incluir ^LL280');
        assert(zpl1.includes('^LH0,0') && zpl1.includes('^LT0') && zpl1.includes('^PW830'), 'ZPL debe incluir ^LH0,0 ^LT0 ^PW830');
        assert.strictEqual(zpl1.includes('^BQ'), false, 'Par asimétrico NO debe incluir QR (^BQ)');
        assert.strictEqual(/lamda/i.test(zpl1), false, 'ZPL NO puede mencionar LAMDA');
        afirmarCoordenadasYDentroDe200(zpl1, 'Pulpha defecto');

        // Auto-trim PNG: ancho <= 336, alto <= 92 y aspect ratio más cuadrado que 614x128 (~4.80 -> <= 4.38)
        const gfaMatch = zpl1.match(/\^FO(\d+),(\d+)(\^GFA,\d+,\d+,\d+,)/);
        assert(gfaMatch, 'Debe incluir ^FOx,y^GFA,... en Columna 1');
        const logoX = Number(gfaMatch[1]);
        const logoY = Number(gfaMatch[2]);
        const gfaDims = parsearDimensionesGfa(gfaMatch[3]);
        assert(gfaDims && gfaDims.width <= 336 && gfaDims.height <= 92, `Logo trimmed fuera de rango (${JSON.stringify(gfaDims)})`);
        assert(gfaDims.height >= 72, `Logo trimmed debe aprovechar bien la altura (${gfaDims.height} dots)`);
        const expectedLogoX = 15 + Math.round((400 - gfaDims.width) / 2);
        assert(Math.abs(logoX - expectedLogoX) <= 1, `Logo debe estar centrado en X=215 (posX=${logoX}, esperado=${expectedLogoX})`);
        assert(logoY >= 12 && logoY <= 36, `Logo debe ir en franja superior-central (Y=${logoY})`);

        // Teléfono del nodo en Y=134 centrado con ^FB400,1,0,C
        assert(zpl1.includes('^FO15,134^FB400,1,0,C^A0N,30,24^FD221-661-5746^FS'), `Columna 1 debe imprimir teléfono de Pulpha centrado:\n${zpl1}`);

        // Columna 2 centrada con ^FB400,1,0,C en todas las líneas
        assert(zpl1.includes('^FO425,28^FB400,1,0,C^A0N,38,34^FDEDIT NUNEZ^FS'), `Nombre 1-línea centrado en Y=28:\n${zpl1}`);
        assert(zpl1.includes(`^FO425,84^FB400,1,0,C^A0N,26,24^FDTEL: ${TEL_CLIENTE_TEST}^FS`), `Tel cliente centrado en Y=84:\n${zpl1}`);
        assert(zpl1.includes('^FO475,126^GB300,2,2^FS'), 'Separador centrado X=475 W=300 Y=126');
        assert(zpl1.includes(`^FO425,138^FB400,1,0,C^A0N,22,20^FD#${pedCodigo}^FS`), `#NB centrado en Y=138:\n${zpl1}`);

        // Guardar preview PNG en archivo temporal de scratch si se pasa env SAVE_PREVIEW_PATH
        const savePath = process.env.SAVE_PREVIEW_PATH;
        if (savePath && etq1.preview_rollo_base64) {
            fs.mkdirSync(path.dirname(savePath), { recursive: true });
            const b64 = String(etq1.preview_rollo_base64).replace(/^data:image\/\w+;base64,/, '');
            fs.writeFileSync(savePath, Buffer.from(b64, 'base64'));
            console.log(`🖼️ Preview PNG guardado en: ${savePath}`);
        }
        console.log(`✅ [1/4] Pulpha auto-trim (${gfaDims.width}x${gfaDims.height} en X=${logoX},Y=${logoY}) + Tel nodo Y=134 + Col2 centrada verificados.`);

        // 2. Teléfono dedicado dinámico (config_perfil_publico ADICIONAL) y ocultar teléfono (mostrar_whatsapp_tienda: false)
        await db.query(
            `UPDATE public.nodos_maestro
             SET config_perfil_publico = $2::jsonb
             WHERE id = $1`,
            [pulphaId, JSON.stringify({ ...pulphaPerfilOriginal, whatsapp_lineas: [{ numero: '5492214998877', etiqueta: 'Atención Pulpha' }], whatsapp_activo_modo: 'ADICIONAL', whatsapp_activo_numero: '5492214998877', mostrar_whatsapp_tienda: true })]
        );
        const rEtqCustomTel = await httpJson(`${PROD_URL}/api/produccion/nodos/deposito/fulfillment/${pid}/etiqueta-zpl?copias=1`);
        const etqCustom = rEtqCustomTel.json?.etiqueta || rEtqCustomTel.json || {};
        const zplCustom = String(etqCustom.zpl_cara_cliente || etqCustom.zpl || '');
        assert(zplCustom.includes('^FO15,134^FB400,1,0,C^A0N,30,24^FD221-499-8877^FS'), `Debe tomar dinámicamente el WhatsApp ADICIONAL del perfil:\n${zplCustom}`);

        await db.query(
            `UPDATE public.nodos_maestro
             SET config_perfil_publico = $2::jsonb
             WHERE id = $1`,
            [pulphaId, JSON.stringify({ ...pulphaPerfilOriginal, mostrar_whatsapp_tienda: false })]
        );
        const rEtqSinTel = await httpJson(`${PROD_URL}/api/produccion/nodos/deposito/fulfillment/${pid}/etiqueta-zpl?copias=1`);
        const etqSinTel = rEtqSinTel.json?.etiqueta || rEtqSinTel.json || {};
        const zplSinTel = String(etqSinTel.zpl_cara_cliente || etqSinTel.zpl || '');
        assert.strictEqual(zplSinTel.includes('221-661-5746'), false, 'Si mostrar_whatsapp_tienda=false no debe imprimir teléfono');
        const gfaSinTel = zplSinTel.match(/\^FO(\d+),(\d+)\^GFA,/);
        assert(gfaSinTel && Number(gfaSinTel[2]) >= 40, `Sin teléfono el logo debe bajar al centro vertical real (Y=${gfaSinTel?.[2]})`);
        console.log(`✅ [2/4] Teléfono dinámico (ADICIONAL y ocultar con centrado Y=${gfaSinTel[2]}) verificado.`);

        // 3. Casos límite de destinatario: 2 líneas, 3 líneas y copias=2 (BULTO 1/2, BULTO 2/2)
        const etq2L = await generarPreviewVisualEtiquetaSimpleAsimetrica({
            nombre_marca: 'Pulpha',
            telefono_nodo: '+54 9 221 661-5746',
            logo_zpl_gfa: gfaMatch[3] + '00', // header válido para calcular coords
            pedido_codigo: pedCodigo,
            destinatario_nombre: 'MARIA FERNANDA RODRIGUEZ DEL VALLE',
            destinatario_telefono: '2219991122',
            copias: 2
        });
        const etq3L = await generarPreviewVisualEtiquetaSimpleAsimetrica({
            nombre_marca: 'Pulpha',
            telefono_nodo: '5492216615746',
            pedido_codigo: pedCodigo,
            destinatario_nombre: 'CONCEPCION ALEJANDRINA MARTINEZ DE LA TORRE VILLANUEVA',
            destinatario_telefono: '2219991122',
            copias: 1
        });
        assert(etq2L.zpl.includes('^FB400,1,0,C'), '2 líneas centrado');
        assert(etq2L.zpl.includes(`#${pedCodigo} | BULTO 1/2`) && etq2L.zpl.includes(`#${pedCodigo} | BULTO 2/2`), 'copias=2 debe incluir BULTO 1/2 y BULTO 2/2');
        const lineas3Matches = etq3L.zpl.match(/\^FO425,(?:12|38|64)\^FB400,1,0,C\^A0N,24,22\^FD(?!TEL:)/g) || [];
        assert.strictEqual(lineas3Matches.length, 3, `Nombre largo debe renderizar 3 líneas centradas ^A0N,24,22:\n${etq3L.zpl}`);
        afirmarCoordenadasYDentroDe200(etq2L.zpl, '2 líneas copias=2');
        afirmarCoordenadasYDentroDe200(etq3L.zpl, '3 líneas');
        console.log('✅ [3/4] Layouts 1/2/3 líneas y copias=2 (BULTO 1/2, BULTO 2/2) dentro de 200 dots verificados.');
        console.log('✅ [4/4] Cero ^LL280, cero ^BQ, cero "LAMDA".');
    } finally {
        if (pulphaId && pulphaPerfilOriginal !== null) {
            await db.query(
                `UPDATE public.nodos_maestro SET config_perfil_publico = $2::jsonb WHERE id = $1`,
                [pulphaId, JSON.stringify(pulphaPerfilOriginal)]
            ).catch(() => {});
        }
        if (createdPedidos.length > 0) {
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`, [TEL_CLIENTE_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = $1`, [TEL_CLIENTE_TEST]).catch(() => {});
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-ZEBRA-CALIB] FALLÓ:', err);
    process.exit(1);
});
