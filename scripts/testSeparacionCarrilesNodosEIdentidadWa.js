#!/usr/bin/env node
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');

if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test SOLO puede correr contra etiquetas_pruebas.');
    process.exit(1);
}

const pool = require('../src/usuarios/pool');
const identidadHelper = require('../src/shared/whatsappIdentidadHelper');
const nodosCaptacion = require('../src/services/nodosCaptacionCrmService');
const agenteHibrido = require('../src/services/whatsappAgenteHibridoLlmService');

const ROOT = path.resolve(__dirname, '..');

async function run() {
    let ok = 0;
    const pass = (m) => { ok++; console.log(`  ✅ ${m}`); };

    try {
        console.log('🧪 Tests Caso #82131 (Separación de carriles Tienda Online/Mayorista + Identidad real sin "Soy")...');

        // 1. Perfil / pushname ruidoso -> vacío "" (jamás "Soy")
        for (const ruido of ['Soy...', 'Soy', '~Soy...', 'Soy Emprendedora', 'Soy mayorista', 'Somos tienda', 'Tienda Saludable', 'Dietética El Sol', 'Distribuidora del Valle', 'Info LAMDA', '   ']) {
            const res = identidadHelper.resolverIdentidadInterlocutorWa({
                contactoNombre: ruido,
                pushnameWa: ruido,
                mensajes: [{ from_me: false, cuerpo: 'Buenas tardes no me pasaste la lista de precios que manejas' }]
            });
            assert.strictEqual(res.nombre, '', `Perfil "${ruido}" debía devolver "", devolvió "${res.nombre}" (${res.origen})`);
        }
        // Incluso si apodo_preferido viniera sucio con "Soy" o "Soy..."
        const rApodoSucio = identidadHelper.resolverIdentidadInterlocutorWa({
            apodoPreferido: 'Soy',
            pushnameWa: 'Soy...',
            mensajes: [{ from_me: false, cuerpo: 'Hola!' }]
        });
        assert.strictEqual(rApodoSucio.nombre, '', 'apodo_preferido="Soy" jamás debe aceptarse');
        pass('Perfiles ruidosos ("Soy...", "Soy Emprendedora", comercios, apodo="Soy") devuelven ""');

        // 2. Caso real #82131: pushname="Soy..." + "Lorena es mi nombre" + vocativo saliente "Lorena"
        const hiloLorena = [
            { id: 1, from_me: false, cuerpo: 'Hola, vi lamdaser.com/emprender y quiero armar mi propia tienda online', fecha_mensaje: '2026-12-24T13:00:00Z' },
            { id: 2, from_me: true, cuerpo: 'Buen día! Cómo es tu nombre así te paso el ejemplo?', origen_envio: 'crm_chat_manual', fecha_mensaje: '2026-12-24T13:05:00Z' },
            { id: 3, from_me: false, cuerpo: 'Lorena es mi nombre', fecha_mensaje: '2026-12-24T13:07:00Z' },
            { id: 4, from_me: true, cuerpo: 'Hola Lorena, acá tenés el simulador https://lamdaser.com/emprender#simulador-ganancias y tu propuesta en PDF.', media_filename: 'Propuesta_Tienda_Online_Lorena.pdf', origen_envio: 'crm_chat_manual', fecha_mensaje: '2026-12-24T13:15:00Z' },
            { id: 5, from_me: false, cuerpo: 'Buenas tardes no me pasaste la lista de precios que manejas', fecha_mensaje: '2026-12-24T20:10:00Z' }
        ];
        const rLorena = identidadHelper.resolverIdentidadInterlocutorWa({
            contactoNombre: 'Soy...',
            pushnameWa: 'Soy...',
            mensajes: hiloLorena
        });
        assert.strictEqual(rLorena.nombre, 'Lorena');
        assert.strictEqual(rLorena.origen, 'autoidentificacion_chat');
        assert.strictEqual(rLorena.confiableParaPersistir, true);

        // Si solo existe el vocativo nuestro en el hilo (sin autoidentificación entrante)
        const rVoc = identidadHelper.resolverIdentidadInterlocutorWa({
            contactoNombre: 'Soy...',
            pushnameWa: 'Soy...',
            mensajes: [
                { id: 1, from_me: false, cuerpo: 'Hola, me interesa la tienda online' },
                { id: 2, from_me: true, cuerpo: 'Buenas tardes, Lorena. Te mando la propuesta.', origen_envio: 'crm_chat_manual' },
                { id: 3, from_me: false, cuerpo: 'Buenas tardes no me pasaste la lista de precios que manejas' }
            ]
        });
        assert.strictEqual(rVoc.nombre, 'Lorena');
        assert.strictEqual(rVoc.origen, 'vocativo_saliente_nuestro');
        assert.strictEqual(rVoc.confiableParaPersistir, true);

        // Ficha verificada en consultas web / prospectos (cuando no hay nombre en chat)
        const rWeb = identidadHelper.resolverIdentidadInterlocutorWa({
            contactoNombre: 'Soy...',
            pushnameWa: 'Soy...',
            nombreConsultaWeb: 'Valeria Rossi',
            mensajes: [{ from_me: false, cuerpo: 'Hola buenas tardes' }]
        });
        assert.strictEqual(rWeb.nombre, 'Valeria');
        assert.strictEqual(rWeb.origen, 'ficha_verificada');
        pass('Escalera de identidad #82131 verificada (autoidentificación, vocativo nuestro, ficha web)');

        // 3. Falsos positivos de autoidentificación bloqueados
        for (const frase of [
            'Hola, soy emprendedora',
            'Soy mayorista',
            'Soy de La Plata',
            'Soy cliente nueva',
            'Soy repostera de Berisso',
            'Buenas, soy nutricionista'
        ]) {
            const det = identidadHelper.extraerNombreAutoidentificadoEnHiloWa([{ from_me: false, cuerpo: frase }]);
            assert.strictEqual(det, null, `Frase "${frase}" no debe detectarse como nombre propio: ${JSON.stringify(det)}`);
        }
        pass('Falsos positivos de autoidentificación bloqueados (emprendedora, mayorista, de La Plata, cliente, repostera, nutricionista)');

        // 4. Casos válidos rescatados
        assert.strictEqual(identidadHelper.extraerNombreSeguroDePerfilWa('Soy Lorena'), 'Lorena');
        assert.strictEqual(identidadHelper.extraerNombreSeguroDePerfilWa('Soy Lorena de Berisso'), 'Lorena');
        assert.strictEqual(identidadHelper.extraerNombreSeguroDePerfilWa('055 Lorena'), 'Lorena');
        assert.strictEqual(identidadHelper.extraerNombreSeguroDePerfilWa('034 María - Sopresatta'), 'María');
        assert.strictEqual(identidadHelper.extraerNombreAutoidentificadoEnHiloWa([{ from_me: false, cuerpo: 'Mi nombre es Lorena Gómez' }]).nombre, 'Lorena');
        assert.strictEqual(identidadHelper.extraerNombreAutoidentificadoEnHiloWa([{ from_me: false, cuerpo: 'Me llamo Lorena' }]).nombre, 'Lorena');
        assert.strictEqual(identidadHelper.extraerNombreAutoidentificadoEnHiloWa([{ from_me: false, cuerpo: 'Hola, soy Lorena' }]).nombre, 'Lorena');
        pass('Casos válidos rescatados (Soy Lorena, 055 Lorena, 034 María - Sopresatta, Mi nombre es, Me llamo)');

        // 5. Separación tajante de carriles en PROPUESTA_ENVIADA (pedido de lista en Nodos)
        const detNodos = nodosCaptacion.detectarContextoHiloNodosWa({
            mensajesRecientes: hiloLorena,
            categoriaContacto: 'PROSPECTO_NODO',
            frenteActivo: 'NODOS',
            nodoCaptacionJson: { activo: true, etapa: 'PROPUESTA_ENVIADA' },
            contactoNombre: 'Soy...',
            bunkerClienteId: null,
            subgrupoWeb: 'EMPRENDER_NODO'
        });
        assert.strictEqual(detNodos.esFrenteNodos, true);
        assert.strictEqual(detNodos.etapaInferida, 'PROPUESTA_ENVIADA');
        assert.strictEqual(detNodos.pideListaPreciosEnNodos, true);

        const refs = await nodosCaptacion.obtenerReferenciasNodosActivos({ forceRefresh: false });
        const promptBif = agenteHibrido.construirPromptEspecialistaWa({
            carril: 'ENTRANTE',
            agente: 'NODOS_RESPUESTA',
            apodoSugerido: 'Lorena',
            apodoConfirmadoMartin: 'Lorena',
            yaHablamosHoy: true,
            nodosReferencia: refs,
            pideListaPreciosEnNodos: true,
            detNodos
        });
        assert.ok(promptBif.includes('no comprás stock por adelantado ni administrás costos'));
        assert.ok(promptBif.includes('solo elegís tu % de ganancia'));
        assert.ok(promptBif.includes('mala mía'));
        assert.ok(promptBif.includes('https://portal.lamdaser.com'));
        assert.ok(promptBif.includes('Aclarar y definir carril'));
        assert.ok(promptBif.includes('Derivar a Mayorista B2B'));
        assert.ok(promptBif.includes('Lorena'));
        pass('Detección pideListaPreciosEnNodos y prompt de bifurcación llano en PROPUESTA_ENVIADA OK');

        // 6. Corte limpio Tienda Online -> Mayorista en contacto externo sin ficha Búnker (aunque subgrupoWeb=EMPRENDER_NODO)
        const antesCorte = agenteHibrido.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: hiloLorena,
            categoriaContacto: 'PROSPECTO_NODO',
            frenteActivo: 'NODOS',
            nodoCaptacionJson: { activo: true, etapa: 'PROPUESTA_ENVIADA' },
            bunkerClienteId: null,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'EMPRENDER_NODO' } }
        });
        assert.strictEqual(antesCorte.agente, 'NODOS_RESPUESTA');

        const despuesCorte = agenteHibrido.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'ENTRANTE',
            agenteObjetivo: 'AUTO',
            mensajesRecientes: hiloLorena,
            categoriaContacto: 'PROSPECTO',
            frenteActivo: 'MAYORISTA',
            nodoCaptacionJson: { activo: false, etapa: 'PROPUESTA_ENVIADA' },
            bunkerClienteId: null,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'EMPRENDER_NODO' } }
        });
        assert.notStrictEqual(despuesCorte.agente, 'NODOS_RESPUESTA', 'Tras cortar a Mayorista jamás debe quedar encerrado en NODOS_RESPUESTA');
        assert.ok(['PROSPECTO_WEB_CALIFICACION', 'VENTAS_COTIZADOR'].includes(despuesCorte.agente), `Agente inesperado tras corte: ${despuesCorte.agente}`);
        pass(`Corte limpio Tienda Online -> Mayorista sin ficha Búnker OK (${antesCorte.agente} → ${despuesCorte.agente})`);

        // 7. Paridad de módulo navegador (crm-whatsapp-mesa-agentes.js) y cero wa.me/mailto:
        const filesToCheck = [
            'src/shared/whatsappIdentidadHelper.js',
            'src/services/nodosCaptacionCrmService.js',
            'src/services/whatsappAgenteHibridoLlmService.js',
            'src/services/crmWhatsappDbService.js',
            'src/app-etiquetas/routes/crmWhatsappHub.js',
            'src/app-etiquetas/js/crm-whatsapp-mesa-agentes.js',
            'src/app-etiquetas/js/crm-whatsapp-hub.js'
        ];
        for (const rel of filesToCheck) {
            const full = path.join(ROOT, rel);
            const src = fs.readFileSync(full, 'utf8');
            if (!rel.includes('crm-whatsapp-hub.js')) {
                assert.ok(!/(?:https?:\/\/|\b)wa\.me\/|\bapi\.whatsapp\.com\b|mailto:/i.test(src), `No debe haber wa.me/mailto: en ${rel}`);
            } else {
                // Confirmar que no agregamos wa.me/mailto: en el bloque nuevo ni existen
                assert.ok(!/(?:https?:\/\/|\b)wa\.me\/|\bapi\.whatsapp\.com\b|mailto:/i.test(src), `No debe haber wa.me/mailto: en ${rel}`);
            }
        }
        const hubSrc = fs.readFileSync(path.join(ROOT, 'src/app-etiquetas/js/crm-whatsapp-hub.js'), 'utf8');
        assert.ok(hubSrc.includes('cortarTiendaOnlineAPasarMayoristaWa'));
        assert.ok(hubSrc.includes('btn-wa-cortar-a-mayorista'));
        assert.ok(hubSrc.includes('wa-copilot-nodos-lista-banner'));
        assert.ok(hubSrc.includes('Pasar a Mayorista tradicional (cortar Tienda Online)'));
        pass('Auditoría estática de UI (botón corte, banner lista, modal sin candado Búnker) y cero wa.me/mailto: OK');

        // 8. Prueba real con Gemini (si hay credencial activa en Laboratorio)
        const cred = agenteHibrido.obtenerModoCredencialGemini();
        if (cred.disponible) {
            console.log('  ⏳ Ejecutando 1 corrida real Gemini sobre simulación #82131 (Lorena)...');
            const resIa = await agenteHibrido.razonarAsistenciaHibridaClienteWa({
                clienteNombre: 'Soy...',
                contactoNombre: 'Soy...',
                apodoSugerido: rLorena.nombre,
                apodoConfirmadoMartin: rLorena.nombre,
                mensajesRecientes: hiloLorena,
                categoriaContacto: 'PROSPECTO_NODO',
                frenteActivo: 'NODOS',
                nodoCaptacionJson: { activo: true, etapa: 'PROPUESTA_ENVIADA' },
                bunkerClienteId: null,
                nodosReferencia: refs,
                contextoNodosPrecalculado: detNodos,
                contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'EMPRENDER_NODO' } },
                forzarRecalculo: true
            });
            assert.strictEqual(resIa._version_reglas_asistente, agenteHibrido.VERSION_REGLAS_ASISTENTE_WA);
            assert.strictEqual(resIa.agente_utilizado, 'NODOS_RESPUESTA');
            assert.strictEqual(resIa.contexto_nodos_detectado.pide_lista_precios_en_nodos, true);
            assert.ok(Array.isArray(resIa.opciones_respuesta) && resIa.opciones_respuesta.length >= 2);
            for (const op of resIa.opciones_respuesta) {
                const txt = String(op.burbuja1_dialogo || '');
                assert.ok(!/\bSoy\b/.test(txt), `No debe llamar "Soy" en opción: ${txt}`);
                assert.ok(!/\b(mala\s+m[ií]a|ten[eé]s\s+raz[oó]n|te\s+adjunto\s+(?:la\s+)?lista|ah[ií]\s+te\s+adjunto)\b/i.test(txt), `No debe disculparse ni prometer adjuntar lista: ${txt}`);
                assert.strictEqual(op.sugerir_adjuntar_pdf, false, 'sugerir_adjuntar_pdf debe ser false en Tienda Online');
            }
            const textoCombinado = resIa.opciones_respuesta.map(o => o.burbuja1_dialogo).join(' \n ');
            assert.ok(/portal\.lamdaser\.com|frutos\s+secos|harinas|semillas|mayorista/i.test(textoCombinado), `Debe ofrecer derivación al carril mayorista: ${textoCombinado}`);
            console.log('     📋 Tarjetas generadas por Gemini (#82131):');
            resIa.opciones_respuesta.forEach((op, idx) => {
                console.log(`       [${idx + 1}] ${op.etiqueta_corta}: ${op.burbuja1_dialogo}`);
            });
            pass('Corrida real Gemini #82131 validada (usa Lorena, cero "Soy", cero disculpas/listas, bifurca a Mayorista)');
        } else {
            console.log('  ⚠️ GEMINI_API_KEY no configurada en este entorno; prueba LLM real omitida.');
        }

        console.log(`\n🎉 TODOS LOS TESTS DE CASO #82131 PASARON (${ok}/${ok}).`);
    } finally {
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ [FAIL]', err);
    process.exit(1);
});
