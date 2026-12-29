/**
 * Verificación Integral de Recepción, Cero Pérdidas (@lid), Rescate Quirúrgico
 * y Asistente Vivo de Triage de Primer Contacto (WhatsApp CRM LAMDA).
 *
 * - Bloque 1: Cero contactos entrantes invisibles + reconciliación @lid -> @c.us + visibilidad en APIs
 * - Bloque 2: Rescate quirúrgico real en etiquetas_pruebas (preserva chats personales/familiares)
 * - Bloque 3: Pruebas reales con Gemini Flash (recepción inmediata, demora 2d, turno 2 B2B y proveedor)
 * - Bloque 4: Encauce 1-clic (PROSPECTO_B2B, PROSPECTO_NODO, PROVEEDOR, CONSULTA_MINORISTA, PERSONAL)
 *             y limpieza total de datos sintéticos en finally.
 *
 * Uso: node scripts/verificarRecepcionTriageContactosWa.js
 */

'use strict';

require('dotenv').config();
const assert = require('assert');
const express = require('express');
const http = require('http');

const pool = require('../src/usuarios/pool');
const crmWhatsappDb = require('../src/services/crmWhatsappDbService');
const agenteHibridoLlm = require('../src/services/whatsappAgenteHibridoLlmService');
const crmRouter = require('../src/app-etiquetas/routes/crmWhatsappHub');

let okCount = 0;
function check(label, cond, extra = '') {
    if (!cond) {
        console.error(`❌ FALLO: ${label}${extra ? ` -> ${extra}` : ''}`);
        throw new Error(`Assertion failed: ${label}`);
    }
    okCount++;
    console.log(`✅ [${okCount}] ${label}${extra ? ` (${extra})` : ''}`);
}

function requestJson(baseUrl, method, pathUrl, body = null) {
    return new Promise((resolve, reject) => {
        const u = new URL(pathUrl, baseUrl);
        const payload = body ? JSON.stringify(body) : null;
        const req = http.request({
            hostname: u.hostname,
            port: u.port,
            path: u.pathname + u.search,
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {})
            }
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf8');
                try {
                    resolve({ status: res.statusCode, json: JSON.parse(raw) });
                } catch (_) {
                    resolve({ status: res.statusCode, text: raw });
                }
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

async function main() {
    console.log('🚀 Iniciando verificación integral: Recepción, @lid, Rescate Quirúrgico y Triage IA...\n');

    await crmWhatsappDb.asegurarTablasCrmWhatsapp();

    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api', crmRouter);
    const server = await new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const TEST_TAG = `triage_test_${Date.now()}`;
    const chatIdsCreados = new Set();
    const prospIdsCreados = new Set();
    const provIdsCreados = new Set();

    try {
        // =====================================================================
        // BLOQUE 1: Cero Contactos Invisibles + @lid + Visibilidad en APIs
        // =====================================================================
        console.log('--- BLOQUE 1: Cero Contactos Entrantes Invisibles & Reconciliación @lid ---');

        check(
            'esConsultaComercialEntranteTexto reconoce plural "mayoristas de frutos secos"',
            crmWhatsappDb.esConsultaComercialEntranteTexto('hola, ¿ustedes son mayoristas de frutos secos?') === true
        );

        const infoLid = crmWhatsappDb.analizarTelefono('998877665544332@lid');
        check(
            'analizarTelefono NO inventa prefijo 549 ni cola8/cola10 para @lid puro',
            infoLid.esLid === true && infoLid.cola10 === '' && infoLid.cola8 === '' && !infoLid.limpio.startsWith('549'),
            JSON.stringify(infoLid)
        );

        const telCaso1 = '5492219910001@c.us';
        const telCaso2 = '5492219910002@c.us';
        const telCaso3 = '5492219910003@c.us';
        const telCaso4 = '5492219910004@c.us';
        const lidTemp = '998877665544332@lid';
        const telHidratado = '5492219910005@c.us';

        [telCaso1, telCaso2, telCaso3, telCaso4, lidTemp, telHidratado].forEach(c => chatIdsCreados.add(c));

        // 1.a Consulta real de hoy ("mayoristas de frutos secos")
        const r1 = await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_m1`,
            chatId: telCaso1,
            telefono: telCaso1,
            fromMe: false,
            cuerpo: 'hola, ¿ustedes son mayoristas de frutos secos?',
            tipoMensaje: 'chat',
            pushnameWa: '+54 9 2219 91-0001',
            timestampMs: Date.now() - 2 * 60 * 1000
        });
        check('Consulta "mayoristas de frutos secos" nace como NUEVO_SIN_CLASIFICAR + ACTIVO',
            r1?.categoria_contacto === 'NUEVO_SIN_CLASIFICAR' && r1?.modo_privacidad === 'ACTIVO',
            JSON.stringify(r1));

        // 1.b Simple saludo en frío ("Hola buen día")
        const r2 = await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_m2`,
            chatId: telCaso2,
            telefono: telCaso2,
            fromMe: false,
            cuerpo: 'Hola buen día',
            tipoMensaje: 'chat',
            pushnameWa: 'Consultas Varias',
            timestampMs: Date.now() - 60 * 1000
        });
        check('Saludo simple "Hola buen día" nace VISIBLE en NUEVO_SIN_CLASIFICAR',
            r2?.categoria_contacto === 'NUEVO_SIN_CLASIFICAR' && r2?.modo_privacidad === 'ACTIVO');

        // 1.c Audio entrante
        const r3 = await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_m3`,
            chatId: telCaso3,
            telefono: telCaso3,
            fromMe: false,
            cuerpo: '',
            tipoMensaje: 'ptt',
            pushnameWa: '+54 9 2219 91-0003',
            timestampMs: Date.now() - 45 * 1000
        });
        check('Audio entrante desconocido nace VISIBLE en NUEVO_SIN_CLASIFICAR',
            r3?.categoria_contacto === 'NUEVO_SIN_CLASIFICAR' && r3?.modo_privacidad === 'ACTIVO');

        // 1.d Archivo adjunto entrante
        const r4 = await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_m4`,
            chatId: telCaso4,
            telefono: telCaso4,
            fromMe: false,
            cuerpo: '',
            tipoMensaje: 'document',
            mediaFilename: 'catalogo_prueba.pdf',
            mediaMimetype: 'application/pdf',
            pushnameWa: '+54 9 2219 91-0004',
            timestampMs: Date.now() - 30 * 1000
        });
        check('Archivo adjunto entrante desconocido nace VISIBLE en NUEVO_SIN_CLASIFICAR',
            r4?.categoria_contacto === 'NUEVO_SIN_CLASIFICAR' && r4?.modo_privacidad === 'ACTIVO');

        // 1.e Ingreso inicial como @lid y posterior hidratación/reconciliación a @c.us
        const rLid = await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_mlid1`,
            chatId: lidTemp,
            telefono: lidTemp,
            fromMe: false,
            cuerpo: 'Hola! Hacen envíos por mayor?',
            tipoMensaje: 'chat',
            pushnameWa: 'LidTestPersona',
            timestampMs: Date.now() - 120 * 1000
        });
        check('Chat @lid sin @c.us NO se descarta y nace en NUEVO_SIN_CLASIFICAR',
            rLid?.categoria_contacto === 'NUEVO_SIN_CLASIFICAR' && rLid?.chatId === lidTemp);

        await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_mlid2`,
            chatId: telHidratado,
            telefono: telHidratado,
            rawLidChatId: lidTemp,
            fromMe: false,
            cuerpo: 'Soy de Berisso',
            tipoMensaje: 'chat',
            pushnameWa: 'LidTestPersona',
            timestampMs: Date.now() - 60 * 1000
        });

        const checkLidGone = await pool.query('SELECT id FROM public.crm_whatsapp_chats WHERE chat_id = $1', [lidTemp]);
        const checkCusMsgs = await pool.query('SELECT COUNT(*)::int AS cnt FROM public.crm_whatsapp_mensajes WHERE chat_id = $1', [telHidratado]);
        check('Reconciliación @lid -> @c.us fusionó mensajes y eliminó cabecera @lid huérfana',
            checkLidGone.rowCount === 0 && checkCusMsgs.rows[0].cnt === 2,
            `lidGone=${checkLidGone.rowCount === 0}, msgs=${checkCusMsgs.rows[0].cnt}`);

        // Verificar visibilidad en todos los endpoints de la consola
        const resAlertas = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/alertas-pizarra');
        check('alertas-pizarra incluye NUEVO_SIN_CLASIFICAR y entorno_wa',
            resAlertas.status === 200
            && resAlertas.json.alertas.some(a => a.chat_id === telCaso1)
            && typeof resAlertas.json.entorno_wa?.modo_laboratorio === 'boolean',
            `modo_lab=${resAlertas.json.entorno_wa?.modo_laboratorio}, nuevos=${resAlertas.json.contadores?.nuevos_sin_clasificar}`);

        const resBandeja = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/bandeja-hoy');
        check('bandeja-hoy incluye telCaso1 y contador nuevos_sin_clasificar',
            resBandeja.status === 200
            && resBandeja.json.entrantes.some(e => e.chat_id === telCaso1)
            && Number(resBandeja.json.contadores_tabs?.nuevos_sin_clasificar || 0) >= 5);

        const resSinResp = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/chats?filtro=SIN_RESPONDER');
        check('filtro=SIN_RESPONDER muestra telCaso1 y telCaso2',
            resSinResp.json.data.some(c => c.chat_id === telCaso1) && resSinResp.json.data.some(c => c.chat_id === telCaso2));

        const resNuevos = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/chats?filtro=OTROS&subfiltro=NUEVO_SIN_CLASIFICAR');
        check('filtro=OTROS&subfiltro=NUEVO_SIN_CLASIFICAR lista los 5 contactos nuevos',
            [telCaso1, telCaso2, telCaso3, telCaso4, telHidratado].every(cid => resNuevos.json.data.some(c => c.chat_id === cid)));

        const resBusqueda = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/chats?filtro=CLIENTES&q=mayoristas');
        check('búsqueda global desde CLIENTES encuentra "mayoristas" en NUEVO_SIN_CLASIFICAR',
            resBusqueda.json.data.some(c => c.chat_id === telCaso1));

        // =====================================================================
        // BLOQUE 2: Auditoría real del Rescate Quirúrgico en etiquetas_pruebas
        // =====================================================================
        console.log('\n--- BLOQUE 2: Rescate Quirúrgico en etiquetas_pruebas (preservando personales) ---');

        const resc = await crmWhatsappDb.rescatarOportunidadesComercialesSepultadasIdempotente();
        console.log('ℹ️ Resultado rescate quirúrgico (2da pasada si ya corrió al asegurarTablas):', JSON.stringify(resc.resumen || {}));
        const clasRes = await crmWhatsappDb.clasificarChatsExistentesIdempotente();
        console.log('ℹ️ Resultado clasificarChatsExistentesIdempotente:', JSON.stringify({ actualizados: clasRes.actualizados, resumen: clasRes.resumen }));
        const remRes = await crmWhatsappDb.rematchearChatsConBunker();
        console.log('ℹ️ Resultado rematchearChatsConBunker:', JSON.stringify(remRes));

        const checkCats = async (ids) => {
            const { rows } = await pool.query(
                `SELECT id, cliente_nombre, contacto_nombre, pushname_wa, categoria_contacto, modo_privacidad, esperando_respuesta
                 FROM public.crm_whatsapp_chats WHERE id = ANY($1::int[]) ORDER BY id`,
                [ids]
            );
            return new Map(rows.map(r => [r.id, r]));
        };

        const mapCom = await checkCats([66690, 20, 56015, 27, 38592, 38591, 312, 6188, 33607, 324, 329, 301, 54670, 51420, 51419]);
        for (const idB of [66690, 20, 56015, 27, 38592, 38591]) {
            const row = mapCom.get(idB);
            if (row) {
                check(`Cliente Búnker comercial rescatado #${idB} (${row.cliente_nombre || row.contacto_nombre})`,
                    row.categoria_contacto === 'CLIENTE_BUNKER' && row.modo_privacidad === 'ACTIVO',
                    `${row.categoria_contacto}/${row.modo_privacidad}`);
            }
        }
        for (const idP of [312, 6188, 33607, 324, 329, 301, 54670]) {
            const row = mapP(mapCom, idP);
            if (row) {
                check(`Proveedor real rescatado #${idP} (${row.contacto_nombre || row.pushname_wa})`,
                    row.categoria_contacto === 'PROVEEDOR',
                    `${row.categoria_contacto}/${row.modo_privacidad}`);
            }
        }
        for (const idN of [51420, 51419]) {
            const row = mapCom.get(idN);
            if (row) {
                check(`Hilo de Nodos rescatado #${idN} (${row.contacto_nombre})`,
                    row.categoria_contacto === 'PROSPECTO_NODO' && row.modo_privacidad === 'ACTIVO',
                    `${row.categoria_contacto}/${row.modo_privacidad}`);
            }
        }

        const mapProsp = await checkCats([302, 308, 339, 35029, 48696]);
        for (const idPr of [302, 308, 339, 35029, 48696]) {
            const row = mapProsp.get(idPr);
            if (row) {
                check(`PROSPECTO preservado sin degradación ni alerta falsa #${idPr} (${row.contacto_nombre || row.pushname_wa})`,
                    row.categoria_contacto === 'PROSPECTO' && row.esperando_respuesta === false,
                    `${row.categoria_contacto}/${row.modo_privacidad}/esp=${row.esperando_respuesta}`);
            }
        }

        const mapPers = await checkCats([23, 48, 36, 6, 46814, 316, 39224, 4852]);
        for (const [idPer, row] of mapPers.entries()) {
            check(`Chat personal/familiar intacto #${idPer} (${row.contacto_nombre || row.pushname_wa})`,
                row.categoria_contacto === 'PERSONAL' && row.modo_privacidad === 'OCULTO',
                `${row.categoria_contacto}/${row.modo_privacidad}`);
        }

        // =====================================================================
        // BLOQUE 3: Pruebas reales con Gemini Flash — Recepción Viva & Triage
        // =====================================================================
        console.log('\n--- BLOQUE 3: Pruebas Reales con Gemini Flash (Recepción Viva) ---');

        const c1Row = (await pool.query('SELECT id FROM public.crm_whatsapp_chats WHERE chat_id = $1', [telCaso1])).rows[0];
        const cred = agenteHibridoLlm.obtenerModoCredencialGemini();
        if (!cred.disponible) {
            console.warn('⚠️ Sin credencial Gemini configurada — omitiendo llamadas en vivo del Bloque 3.');
        } else {
            // Caso A: mensaje recién llegado
            const resA = await requestJson(baseUrl, 'POST', '/api/crm/whatsapp/asistente-hibrido/razonar', {
                chatId: c1Row.id,
                agenteObjetivo: 'AUTO',
                mensajesRecientes: [
                    { id: 1, from_me: false, cuerpo: 'hola, ¿ustedes son mayoristas de frutos secos?', fecha_mensaje: new Date(Date.now() - 3 * 60 * 1000).toISOString() }
                ],
                forzarRecalculo: true
            });
            check('Caso A: usa especialista RECEPCION_TRIAGE_INICIAL',
                resA.status === 200 && resA.json.razonamiento?.agente_utilizado === 'RECEPCION_TRIAGE_INICIAL',
                `HTTP ${resA.status}, agente=${resA.json.razonamiento?.agente_utilizado}`);
            const b1A = String(resA.json.razonamiento?.burbuja1_dialogo || '');
            console.log('   📝 Caso A (en vivo):', b1A);
            console.log('   🧭 Triage A:', JSON.stringify(resA.json.razonamiento?.triage_detectado));
            check('Caso A: sin signos ¿/¡, sin dos puntos ":" artificiales y sin URLs en frío',
                !/[¿¡]/.test(b1A) && !/:/.test(b1A) && !/https?:\/\//i.test(b1A));
            check('Caso A: devuelve 2-3 opciones tácticas',
                Array.isArray(resA.json.razonamiento?.opciones_respuesta) && resA.json.razonamiento.opciones_respuesta.length >= 2,
                `opciones=${resA.json.razonamiento?.opciones_respuesta?.length}`);

            // Caso B: mensaje con 2 días de demora
            const resB = await requestJson(baseUrl, 'POST', '/api/crm/whatsapp/asistente-hibrido/razonar', {
                chatId: c1Row.id,
                agenteObjetivo: 'RECEPCION_TRIAGE_INICIAL',
                mensajesRecientes: [
                    { id: 1, from_me: false, cuerpo: 'Hola, me pasaron tu teléfono para hacerte una consulta', fecha_mensaje: new Date(Date.now() - 50 * 3600 * 1000).toISOString() }
                ],
                forzarRecalculo: true
            });
            const b1B = String(resB.json.razonamiento?.burbuja1_dialogo || '');
            console.log('   📝 Caso B (demora 2d):', b1B);
            check('Caso B: tramo_demora=DEMORA_VARIOS_DIAS y respeta estilo Martín',
                resB.json.razonamiento?.contexto_temporal_recepcion?.tramo_demora === 'DEMORA_VARIOS_DIAS'
                && !/[¿¡]/.test(b1B) && !/:/.test(b1B));

            // Caso C: turno 2 -> Dietética B2B
            const resC = await requestJson(baseUrl, 'POST', '/api/crm/whatsapp/asistente-hibrido/razonar', {
                chatId: c1Row.id,
                agenteObjetivo: 'RECEPCION_TRIAGE_INICIAL',
                mensajesRecientes: [
                    { id: 1, from_me: false, cuerpo: 'hola, ¿ustedes son mayoristas de frutos secos?', fecha_mensaje: new Date(Date.now() - 20 * 60 * 1000).toISOString() },
                    { id: 2, from_me: true, cuerpo: 'Buenas noches, cómo estás? Sí, vendo frutos secos por mayor. Con quién hablo y contame quién te pasó mi número y qué andás buscando', fecha_mensaje: new Date(Date.now() - 10 * 60 * 1000).toISOString() },
                    { id: 3, from_me: false, cuerpo: 'Hola Martín! Soy Laura, me pasó tu número Ceci de Gorina. Tengo una dietética en City Bell y busco frutos secos por 5kg', fecha_mensaje: new Date(Date.now() - 2 * 60 * 1000).toISOString() }
                ],
                forzarRecalculo: true
            });
            const triC = resC.json.razonamiento?.triage_detectado || {};
            console.log('   📝 Caso C (B2B turno 2):', resC.json.razonamiento?.burbuja1_dialogo);
            console.log('   🧭 Triage C:', JSON.stringify(triC));
            check('Caso C: extrae Laura, origen Ceci y circuito PROSPECTO_B2B ALTA',
                triC.nombre_interlocutor === 'Laura'
                && /ceci/i.test(triC.origen_contacto || '')
                && triC.circuito_sugerido === 'PROSPECTO_B2B'
                && triC.confianza_encauce === 'ALTA');

            // Caso D: turno 2 -> Proveedor / Productor
            const resD = await requestJson(baseUrl, 'POST', '/api/crm/whatsapp/asistente-hibrido/razonar', {
                chatId: c1Row.id,
                agenteObjetivo: 'RECEPCION_TRIAGE_INICIAL',
                mensajesRecientes: [
                    { id: 1, from_me: false, cuerpo: 'Hola, trabajamos nueces de Mendoza directo de finca y queremos ofrecerte nuestra producción por mayor en cajas de 10kg', fecha_mensaje: new Date(Date.now() - 3 * 60 * 1000).toISOString() }
                ],
                forzarRecalculo: true
            });
            const triD = resD.json.razonamiento?.triage_detectado || {};
            console.log('   📝 Caso D (Proveedor):', resD.json.razonamiento?.burbuja1_dialogo);
            console.log('   🧭 Triage D:', JSON.stringify(triD));
            check('Caso D: detecta circuito PROVEEDOR',
                triD.circuito_sugerido === 'PROVEEDOR');
        }

        // =====================================================================
        // BLOQUE 4: Encauce 1-clic en Backend (con creación real y limpieza)
        // =====================================================================
        console.log('\n--- BLOQUE 4: Encauce 1-clic a cada circuito ---');
        const cRow = async (cid) => (await pool.query('SELECT id FROM public.crm_whatsapp_chats WHERE chat_id = $1', [cid])).rows[0].id;

        const eB2b = await requestJson(baseUrl, 'POST', `/api/crm/whatsapp/chats/${await cRow(telCaso1)}/encauzar-triage`, {
            circuito: 'PROSPECTO_B2B',
            nombre_interlocutor: 'Laura Test',
            comercio_o_empresa: 'Dietética Prueba Triage',
            origen_contacto: 'Recomendado por Ceci de Gorina',
            zona_o_localidad: 'City Bell',
            nota: 'Busca frutos secos por 5kg',
            crear_ficha_externa: true
        });
        if (eB2b.json?.prospecto_bunker?.id) prospIdsCreados.add(eB2b.json.prospecto_bunker.id);
        check('Encauce PROSPECTO_B2B creó ficha en bunker_prospectos y pasó a PROSPECTO',
            eB2b.status === 200
            && eB2b.json.chat.categoria_contacto === 'PROSPECTO'
            && eB2b.json.prospecto_bunker?.codigo_prospecto?.startsWith('PROSP-'),
            `codigo=${eB2b.json.prospecto_bunker?.codigo_prospecto}`);

        const eNodo = await requestJson(baseUrl, 'POST', `/api/crm/whatsapp/chats/${await cRow(telCaso2)}/encauzar-triage`, {
            circuito: 'PROSPECTO_NODO',
            nombre_interlocutor: 'Lucas Nodo Test',
            origen_contacto: 'Instagram',
            crear_ficha_externa: true
        });
        check('Encauce PROSPECTO_NODO activa frente NODOS y etapa inicial',
            eNodo.status === 200
            && eNodo.json.chat.categoria_contacto === 'PROSPECTO_NODO'
            && eNodo.json.chat.frente_activo === 'NODOS'
            && eNodo.json.chat.nodo_captacion_json?.activo === true);

        const eProv = await requestJson(baseUrl, 'POST', `/api/crm/whatsapp/chats/${await cRow(telCaso3)}/encauzar-triage`, {
            circuito: 'PROVEEDOR',
            nombre_interlocutor: 'Mario',
            comercio_o_empresa: 'Finca Prueba Triage SA',
            origen_contacto: 'Mendoza',
            crear_ficha_externa: true
        });
        if (eProv.json?.proveedor?.id) provIdsCreados.add(eProv.json.proveedor.id);
        check('Encauce PROVEEDOR creó registro en public.proveedores y silenció Pizarra',
            eProv.status === 200
            && eProv.json.chat.categoria_contacto === 'PROVEEDOR'
            && eProv.json.chat.modo_privacidad === 'SILENCIADO_PIZARRA'
            && eProv.json.proveedor?.nombre === 'Finca Prueba Triage SA');

        const eMin = await requestJson(baseUrl, 'POST', `/api/crm/whatsapp/chats/${await cRow(telCaso4)}/encauzar-triage`, {
            circuito: 'CONSULTA_MINORISTA',
            nombre_interlocutor: 'Sofía Minorista Test',
            nota: 'Quiere 1/2 kg de almendras para casa',
            crear_ficha_externa: false
        });
        check('Encauce CONSULTA_MINORISTA separa del PERSONAL y silencia Pizarra',
            eMin.status === 200
            && eMin.json.chat.categoria_contacto === 'CONSULTA_MINORISTA'
            && eMin.json.chat.modo_privacidad === 'SILENCIADO_PIZARRA');

        const ePers = await requestJson(baseUrl, 'POST', `/api/crm/whatsapp/chats/${await cRow(telHidratado)}/encauzar-triage`, {
            circuito: 'PERSONAL',
            crear_ficha_externa: false
        });
        check('Encauce PERSONAL oculta y apaga esperando_respuesta',
            ePers.status === 200
            && ePers.json.chat.categoria_contacto === 'PERSONAL'
            && ePers.json.chat.modo_privacidad === 'OCULTO'
            && ePers.json.chat.esperando_respuesta === false);

        // =====================================================================
        // BLOQUE 5: Caso real 2213034408 — Primer contacto leído en celular
        // =====================================================================
        console.log('\n--- BLOQUE 5: Resguardo de Primer Contacto leído en celular (caso 2213034408) ---');
        const telCaso5 = '5492219910006@c.us';
        chatIdsCreados.add(telCaso5);

        await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_web_otp`,
            chatId: telCaso5,
            telefono: telCaso5,
            fromMe: false,
            cuerpo: '✅ [WhatsApp verificado OTP] [Consulta web lamdaser.com · WEB-TEST-001] Consulta por abastecimiento mayorista (B2B).\nMensaje: Hola me voy abrir un local de dietéticas necesito lista de precios',
            tipoMensaje: 'chat',
            pushnameWa: 'Matias TestWeb',
            origenEnvio: 'web_lamdaser_modal_verificado',
            timestampMs: Date.now() - 4 * 60 * 1000
        });
        await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_web_q`,
            chatId: telCaso5,
            telefono: telCaso5,
            fromMe: false,
            cuerpo: 'Hola ustedes son mayorista de frutos secos?',
            tipoMensaje: 'chat',
            pushnameWa: 'Matias TestWeb',
            origenEnvio: 'sincronizacion',
            timestampMs: Date.now() - 2 * 60 * 1000,
            unreadCountWa: 0
        });

        // Simular que WhatsApp Web reporta unreadCount === 0 (Martín ya leyó el mensaje en el celular)
        await crmWhatsappDb.sincronizarEstadoNoLeidosDesdeWa([]);

        const c5PostSync = (await pool.query(
            'SELECT id, categoria_contacto, modo_privacidad, esperando_respuesta, no_leidos FROM public.crm_whatsapp_chats WHERE chat_id = $1',
            [telCaso5]
        )).rows[0];
        check('Bloque 5a: tras unreadCount=0 en celular, PROSPECTO sin respuesta sigue esperando_respuesta=true',
            c5PostSync.categoria_contacto === 'PROSPECTO'
            && c5PostSync.modo_privacidad === 'ACTIVO'
            && c5PostSync.esperando_respuesta === true
            && Number(c5PostSync.no_leidos) === 0,
            JSON.stringify(c5PostSync));

        const resAl5 = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/alertas-pizarra');
        check('Bloque 5b: alertas-pizarra incluye el primer contacto leído en celular',
            resAl5.json.alertas.some(a => a.chat_id === telCaso5));

        const resBh5 = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/bandeja-hoy');
        const hitBh5 = (resBh5.json.entrantes || []).find(e => e.chat_id === telCaso5);
        check('Bloque 5c: bandeja-hoy.entrantes incluye telCaso5 con out_total=0 y telefono_normalizado',
            Boolean(hitBh5) && Number(hitBh5.out_total) === 0 && hitBh5.telefono_normalizado === '5492219910006',
            JSON.stringify(hitBh5 ? { id: hitBh5.id, out_total: hitBh5.out_total, tel: hitBh5.telefono_normalizado } : null));

        const resSr5 = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/chats?filtro=SIN_RESPONDER');
        check('Bloque 5d: filtro=SIN_RESPONDER incluye telCaso5',
            resSr5.json.data.some(c => c.chat_id === telCaso5));

        // Simular que Martín abre el chat en LAMDA para ver el borrador IA (marcar_leido=1) SIN responder todavía
        const resDet5 = await requestJson(baseUrl, 'GET', `/api/crm/whatsapp/chats/${c5PostSync.id}/detalle?marcar_leido=1`);
        check('Bloque 5e: abrir /detalle?marcar_leido=1 NO apaga esperando_respuesta de un primer contacto',
            resDet5.status === 200
            && resDet5.json.marcado_leido_auto === false
            && resDet5.json.chat.esperando_respuesta === true);

        // Ahora Martín responde efectivamente desde LAMDA o celular
        await crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `${TEST_TAG}_web_reply`,
            chatId: telCaso5,
            telefono: telCaso5,
            fromMe: true,
            cuerpo: 'Buenas noches Matias, sí, vendo frutos secos por mayor. De qué zona sos?',
            tipoMensaje: 'chat',
            origenEnvio: 'lamda_manual',
            timestampMs: Date.now()
        });
        const c5PostReply = (await pool.query(
            'SELECT esperando_respuesta, no_leidos FROM public.crm_whatsapp_chats WHERE id = $1',
            [c5PostSync.id]
        )).rows[0];
        const resBh5After = await requestJson(baseUrl, 'GET', '/api/crm/whatsapp/bandeja-hoy');
        check('Bloque 5f: tras responder (fromMe=true), apaga esperando_respuesta y pasa a primeros_contactos_recientes',
            c5PostReply.esperando_respuesta === false
            && !(resBh5After.json.entrantes || []).some(e => e.chat_id === telCaso5)
            && (resBh5After.json.primeros_contactos_recientes || []).some(e => e.chat_id === telCaso5));

        console.log(`\n🎉 VERIFICACIÓN COMPLETA EXITOSA (${okCount} checks OK).`);
    } finally {
        // Limpieza total de registros sintéticos de prueba
        for (const idPr of prospIdsCreados) {
            await pool.query('DELETE FROM public.bunker_prospectos WHERE id = $1', [idPr]).catch(() => {});
        }
        for (const idPv of provIdsCreados) {
            await pool.query('DELETE FROM public.proveedores WHERE id = $1', [idPv]).catch(() => {});
        }
        const cids = Array.from(chatIdsCreados);
        if (cids.length > 0) {
            await pool.query('DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = ANY($1::text[])', [cids]).catch(() => {});
            await pool.query('DELETE FROM public.crm_whatsapp_chats WHERE chat_id = ANY($1::text[])', [cids]).catch(() => {});
        }
        crmWhatsappDb.invalidarCacheCategoriasCrm();
        server.close();
        await pool.end();
    }
}

function mapP(map, id) {
    return map.get(id);
}

main().catch((err) => {
    console.error('❌ ERROR EN VERIFICACIÓN:', err);
    process.exit(1);
});
