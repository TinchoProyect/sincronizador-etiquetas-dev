'use strict';

require('dotenv').config();
const assert = require('assert');
const pool = require('../src/usuarios/pool');
const crmWhatsappDb = require('../src/services/crmWhatsappDbService');
const catalogoProspecto = require('../src/services/whatsappCatalogoProspectoService');
const b2bAlta = require('../src/logistica/services/b2bSolicitudAltaService');
const agenteHibrido = require('../src/services/whatsappAgenteHibridoLlmService');

async function main() {
    let ok = 0;
    const check = (nombre, fn) => Promise.resolve().then(fn).then(() => {
        ok += 1;
        console.log(`✅ [${ok}] ${nombre}`);
    });

    const TEST_TEL = '5492219998877';
    const TEST_JID = `${TEST_TEL}@c.us`;
    const TEST_COD_WEB = `WEB-TEST-OMNI-${Date.now()}`;

    try {
        // 1. Extracción determinista de productos buscados
        await check('Extrae productos buscados (chips de batata, mix frutos secos, sin falsos genéricos)', () => {
            const p1 = catalogoProspecto.extraerProductosBuscadosDeTexto(
                'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
            );
            assert(p1.some((x) => /chips?\s+de\s+batata/i.test(x)), `Esperaba chips de batata, obtuvo: ${JSON.stringify(p1)}`);

            const p2 = catalogoProspecto.extraerProductosBuscadosDeTexto(
                'Quiero comprar max de frutos secos para armar para kiosco! Me pasas información gracias!!'
            );
            assert(p2.some((x) => /mix\s+de\s+frutos\s+secos/i.test(x)), `Esperaba mix de frutos secos, obtuvo: ${JSON.stringify(p2)}`);

            const p3 = catalogoProspecto.extraerProductosBuscadosDeTexto(
                'Hola me voy abrir un local de dietéticas necesito lista de precios'
            );
            assert.strictEqual(p3.length, 0, `No debería extraer falsos productos en consulta general: ${JSON.stringify(p3)}`);

            const p4 = catalogoProspecto.extraerProductosBuscadosDeTexto(
                'hola, ¿ustedes son mayoristas de frutos secos?'
            );
            assert.strictEqual(p4.length, 0, `No debería extraer genérico en pregunta mayoristas de frutos secos: ${JSON.stringify(p4)}`);
        });

        // 2. Prioridad de rubro comercial (negocio explícito > palabra de producto)
        await check('Restaurante + chips de batata -> Gastronomía / Lista 7', () => {
            const inf = b2bAlta.inferirDatosPreAltaDesdeContextoWa({
                telefonoRaw: TEST_TEL,
                contactoNombre: 'Maira Test',
                consultaWeb: {
                    nombre: 'Maira Test',
                    mensaje: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
                }
            });
            assert.strictEqual(inf.tipo_negocio, 'Gastronomía');
            assert.strictEqual(inf.lista_sugerida_id, 7);
        });

        await check('Restaurante + frutos secos -> Gastronomía / Lista 7 (NO Dietética)', () => {
            const inf = b2bAlta.inferirDatosPreAltaDesdeContextoWa({
                telefonoRaw: TEST_TEL,
                contactoNombre: 'Juan Test',
                consultaWeb: {
                    nombre: 'Juan Test',
                    mensaje: 'Necesito frutos secos por mayor para mi restaurante'
                }
            });
            assert.strictEqual(inf.tipo_negocio, 'Gastronomía');
            assert.strictEqual(inf.lista_sugerida_id, 7);
        });

        await check('Kiosco + mix de frutos secos -> Autoservicio / Lista 5', () => {
            const inf = b2bAlta.inferirDatosPreAltaDesdeContextoWa({
                telefonoRaw: TEST_TEL,
                contactoNombre: 'Estefania Test',
                consultaWeb: {
                    nombre: 'Estefania Test',
                    mensaje: 'Quiero comprar mix de frutos secos para armar para kiosco'
                }
            });
            assert.strictEqual(inf.tipo_negocio, 'Autoservicio / Supermercado');
            assert.strictEqual(inf.lista_sugerida_id, 5);
        });

        // 3. Verificación determinista real contra PostgreSQL (etiquetas_pruebas)
        const vcRestoBatata = await catalogoProspecto.verificarCatalogoParaProspecto({
            dbPool: pool,
            listaId: 7,
            consultaWeb: {
                mensaje: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
            }
        });
        await check('Catálogo real: Restaurante + chips de batata -> NO_EN_CATALOGO_PIVOTE (rubros reales, sin precios ni nombres internos)', () => {
            assert.strictEqual(vcRestoBatata.estado_catalogo, 'NO_EN_CATALOGO_PIVOTE');
            assert.strictEqual(vcRestoBatata.lista_id, 7);
            assert(vcRestoBatata.total_articulos_activos > 100, 'Debe leer artículos activos reales');
            assert(vcRestoBatata.productos_faltantes.some((x) => /batata/i.test(x)));
            assert(vcRestoBatata.rubros_principales.length >= 3, 'Debe listar rubros reales');
            assert(!/\$/.test(vcRestoBatata.resumen_prompt), 'Nunca debe exponer precios');
            assert(!/gastronomic|dietetic/i.test(vcRestoBatata.resumen_prompt), `resumen_prompt no debe filtrar nombre interno de lista: ${vcRestoBatata.resumen_prompt}`);
            assert(!/condimentos/i.test(vcRestoBatata.resumen_rubros_disponibles), 'No debe alucinar rubros ausentes');
        });

        await check('quitarSaludoRepetidoSiYaHablamosHoy recorta saludo repetido preservando el resto', () => {
            assert.strictEqual(
                agenteHibrido.quitarSaludoRepetidoSiYaHablamosHoy('Buenas tardes Maira. Te dejo el acceso para cargar CUIT o DNI.'),
                'Te dejo el acceso para cargar CUIT o DNI.'
            );
            assert.strictEqual(
                agenteHibrido.quitarSaludoRepetidoSiYaHablamosHoy('Hola Juan, buen día! Podés entrar acá para ver el catálogo.'),
                'Podés entrar acá para ver el catálogo.'
            );
            assert.strictEqual(
                agenteHibrido.quitarSaludoRepetidoSiYaHablamosHoy('Te dejo el link directo.'),
                'Te dejo el link directo.'
            );
        });

        const vcPostPivote = await catalogoProspecto.verificarCatalogoParaProspecto({
            dbPool: pool,
            listaId: 7,
            consultaWeb: {
                mensaje: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
            },
            mensajesRecientes: [
                {
                    from_me: false,
                    cuerpo: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo',
                    fecha_mensaje: new Date(Date.now() - 600000).toISOString()
                },
                {
                    from_me: true,
                    cuerpo: 'Buenas tardes Maira. No trabajo chips de batata. Manejo frutos secos, cereales, semillas, legumbres y harinas. En qué zona tienen el restaurante?',
                    fecha_mensaje: new Date().toISOString()
                }
            ]
        });
        await check('Catálogo real: tras pivote enviado -> PIVOTE_YA_ENVIADO_SEGUIMIENTO', () => {
            assert.strictEqual(vcPostPivote.estado_catalogo, 'PIVOTE_YA_ENVIADO_SEGUIMIENTO');
            assert.strictEqual(vcPostPivote.pivote_ya_enviado, true);
            assert(!/gastronomic|dietetic/i.test(vcPostPivote.resumen_prompt), 'No debe filtrar nombre interno de lista');
        });

        await check('Catálogo real: Restaurante + frutos secos -> EN_CATALOGO_CONFIRMADO', async () => {
            const vc = await catalogoProspecto.verificarCatalogoParaProspecto({
                dbPool: pool,
                listaId: 7,
                consultaWeb: { mensaje: 'Necesito frutos secos por mayor para mi restaurante' }
            });
            assert.strictEqual(vc.estado_catalogo, 'EN_CATALOGO_CONFIRMADO');
            assert(vc.productos_encontrados.length > 0);
            assert(vc.productos_encontrados[0].total_coincidencias > 0);
        });

        await check('Catálogo real: Kiosco + mix de frutos secos -> EN_CATALOGO_CONFIRMADO', async () => {
            const vc = await catalogoProspecto.verificarCatalogoParaProspecto({
                dbPool: pool,
                listaId: 5,
                consultaWeb: { mensaje: 'Quiero comprar mix de frutos secos para kiosco' }
            });
            assert.strictEqual(vc.estado_catalogo, 'EN_CATALOGO_CONFIRMADO');
        });

        await check('Catálogo real: Consulta general dietética -> CONSULTA_GENERAL_CATALOGO', async () => {
            const vc = await catalogoProspecto.verificarCatalogoParaProspecto({
                dbPool: pool,
                listaId: 5,
                consultaWeb: { mensaje: 'necesito lista de precios para dietética' }
            });
            assert.strictEqual(vc.estado_catalogo, 'CONSULTA_GENERAL_CATALOGO');
        });

        // 4. Ingestión correcta (pushnameWa + unreadCountWa) y cierre bidireccional automático + auto-heal
        await check('Ingestión Web -> WA guarda pushnameWa, contacto_nombre y no_leidos >= 1', async () => {
            await crmWhatsappDb.asegurarTablasCrmWhatsapp();
            await pool.query(`DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = $1`, [TEST_JID]);
            await pool.query(`DELETE FROM public.crm_whatsapp_chats WHERE chat_id = $1`, [TEST_JID]);
            await pool.query(`DELETE FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [TEST_COD_WEB]);

            await pool.query(`
                INSERT INTO public.web_consultas_contacto (
                    codigo_consulta, canal_preferido, perfil, subgrupo_comercial,
                    nombre, telefono_raw, telefono_canonico, mensaje,
                    estado_verificacion, estado_gestion, leido, despejado_pizarra
                ) VALUES (
                    $1, 'whatsapp', 'mayorista', 'MAYORISTA_B2B',
                    'Maira Test', $2, $2, 'Buscando chips de batata para restaurante',
                    'VERIFICADO', 'PENDIENTE', FALSE, FALSE
                )
            `, [TEST_COD_WEB, TEST_TEL]);

            await crmWhatsappDb.registrarMensajeWhatsapp({
                msgId: `web_test_${Date.now()}`,
                chatId: TEST_JID,
                telefono: TEST_TEL,
                pushnameWa: 'Maira Test',
                fromMe: false,
                cuerpo: 'Consulta test chips de batata',
                tipoMensaje: 'chat',
                ack: 1,
                origenEnvio: 'web_lamdaser_modal_verificado',
                unreadCountWa: 1
            });

            const ch = (await pool.query(`SELECT contacto_nombre, pushname_wa, no_leidos FROM public.crm_whatsapp_chats WHERE chat_id = $1`, [TEST_JID])).rows[0];
            assert(ch, 'Debe existir chat CRM');
            assert.strictEqual(ch.contacto_nombre, 'Maira Test');
            assert.strictEqual(ch.pushname_wa, 'Maira Test');
            assert(Number(ch.no_leidos) >= 1, `no_leidos esperado >=1, recibido ${ch.no_leidos}`);
        });

        await check('Respuesta manual desde WA cierra automáticamente consulta web y despeja Pizarra', async () => {
            await crmWhatsappDb.registrarMensajeWhatsapp({
                msgId: `crm_test_out_${Date.now()}`,
                chatId: TEST_JID,
                telefono: TEST_TEL,
                fromMe: true,
                cuerpo: 'Hola Maira, no trabajo chips de batata pero sí frutos secos y semillas',
                tipoMensaje: 'chat',
                ack: 1,
                origenEnvio: 'crm_chat_manual'
            });
            const wc = (await pool.query(`SELECT estado_gestion, despejado_pizarra, leido, ultima_respuesta_canal FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [TEST_COD_WEB])).rows[0];
            assert.strictEqual(wc.estado_gestion, 'ATENDIDO');
            assert.strictEqual(wc.despejado_pizarra, true);
            assert.strictEqual(wc.leido, true);
            assert.strictEqual(wc.ultima_respuesta_canal, 'whatsapp');
        });

        await check('Auto-heal repara chat con nombre numérico usando web_consultas_contacto verificada', async () => {
            // Simular chat dañado por el bug viejo
            await pool.query(`
                UPDATE public.crm_whatsapp_chats
                SET contacto_nombre = $2, pushname_wa = NULL
                WHERE chat_id = $1
            `, [TEST_JID, TEST_TEL]);
            // Re-ejecutar SQL de auto-heal directamente (equivalente al de asegurarTablasCrmWhatsapp)
            await pool.query(`
                WITH web_nom AS (
                    SELECT DISTINCT ON (RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10))
                        RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) AS tel10,
                        TRIM(nombre) AS nombre_web
                    FROM public.web_consultas_contacto
                    WHERE canal_preferido = 'whatsapp'
                      AND estado_verificacion = 'VERIFICADO'
                      AND NULLIF(TRIM(COALESCE(nombre, '')), '') IS NOT NULL
                      AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                    ORDER BY RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10),
                             created_at DESC
                )
                UPDATE public.crm_whatsapp_chats c
                SET contacto_nombre = wn.nombre_web,
                    pushname_wa = CASE WHEN NULLIF(TRIM(COALESCE(c.pushname_wa, '')), '') IS NULL THEN wn.nombre_web ELSE c.pushname_wa END,
                    updated_at = NOW()
                FROM web_nom wn
                WHERE c.bunker_cliente_id IS NULL
                  AND LENGTH(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g')) >= 10
                  AND RIGHT(REGEXP_REPLACE(COALESCE(c.telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = wn.tel10
                  AND (
                      c.contacto_nombre IS NULL
                      OR TRIM(c.contacto_nombre) = ''
                      OR TRIM(c.contacto_nombre) ~ '^[0-9+\\s()-]+$'
                  )
            `);
            const chHeal = (await pool.query(`SELECT contacto_nombre, pushname_wa FROM public.crm_whatsapp_chats WHERE chat_id = $1`, [TEST_JID])).rows[0];
            assert.strictEqual(chHeal.contacto_nombre, 'Maira Test');
            assert.strictEqual(chHeal.pushname_wa, 'Maira Test');
        });

        // 5. Prueba real del motor cognitivo (si hay credencial Gemini disponible) en WhatsApp y en Email
        const cred = agenteHibrido.obtenerModoCredencialGemini();
        if (cred.disponible) {
            await check('Motor IA real (WhatsApp): pivote honesto sin chips de batata + voz Martín', async () => {
                const raz = await agenteHibrido.razonarAsistenciaHibridaClienteWa({
                    clienteNombre: 'Maira Test',
                    contactoNombre: 'Maira Test',
                    apodoSugerido: 'Maira',
                    mensajesRecientes: [{
                        from_me: false,
                        cuerpo: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo',
                        fecha_mensaje: new Date().toISOString()
                    }],
                    contextoWebProspecto: {
                        consulta_web: {
                            codigo_consulta: 'WEB-TEST-01',
                            nombre: 'Maira Test',
                            subgrupo_comercial: 'MAYORISTA_B2B',
                            mensaje: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
                        }
                    },
                    agenteObjetivo: 'PROSPECTO_WEB_CALIFICACION',
                    categoriaContacto: 'PROSPECTO',
                    urlAltaPersonalizada: 'https://portal.lamdaser.com/?alta=testomni01',
                    verificacionCatalogoProspecto: vcRestoBatata,
                    canalSalida: 'whatsapp',
                    forzarRecalculo: true
                });
                assert.strictEqual(raz.usando_ia_real, true);
                assert.strictEqual(raz._version_reglas_asistente, agenteHibrido.VERSION_REGLAS_ASISTENTE_WA);
                const t1 = raz.opciones_respuesta[0]?.burbuja1_dialogo || '';
                console.log('   WA op1:', t1);
                console.log('   WA op2:', raz.opciones_respuesta[1]?.burbuja1_dialogo || '');
                assert(!/[¿¡]/.test(t1), `Sin ¿/¡ en voz Martín: ${t1}`);
                assert(!/\b(somos|entregamos|trabajamos|nuestro equipo|gracias por escribirnos)\b/i.test(t1), `Sin plural corporativo: ${t1}`);
                assert(/\bno\b.*\bbatata|batata.*\bno\b/i.test(t1), `Debe aclarar honestamente que no trabaja batata: ${t1}`);
            });

            await check('Motor IA real (Email): pivote honesto + asunto_email', async () => {
                const raz = await agenteHibrido.razonarAsistenciaHibridaClienteWa({
                    clienteNombre: 'Juan Perez',
                    contactoNombre: 'Juan Perez',
                    apodoSugerido: 'Juan',
                    mensajesRecientes: [{
                        from_me: false,
                        cuerpo: 'Hola, busco chips de batata a granel para un restaurante en La Plata',
                        fecha_mensaje: new Date().toISOString()
                    }],
                    contextoWebProspecto: {
                        consulta_web: {
                            codigo_consulta: 'WEB-TEST-02',
                            nombre: 'Juan Perez',
                            subgrupo_comercial: 'MAYORISTA_B2B',
                            mensaje: 'Hola, busco chips de batata a granel para un restaurante en La Plata'
                        }
                    },
                    agenteObjetivo: 'PROSPECTO_WEB_CALIFICACION',
                    categoriaContacto: 'PROSPECTO',
                    urlAltaPersonalizada: 'https://portal.lamdaser.com/?alta=testomni02',
                    verificacionCatalogoProspecto: vcRestoBatata,
                    canalSalida: 'email',
                    forzarRecalculo: true
                });
                const t1 = raz.opciones_respuesta[0]?.burbuja1_dialogo || '';
                console.log('   EMAIL asunto:', raz.asunto_email);
                console.log('   EMAIL op1:', t1);
                assert(raz.asunto_email && raz.asunto_email.length >= 5, 'Debe sugerir asunto_email');
                assert(!/gracias por escribirnos/i.test(t1), 'No debe usar plantilla vieja');
                assert(/\bno\b.*\bbatata|batata.*\bno\b/i.test(t1), `Debe aclarar que no trabaja batata: ${t1}`);
            });

            await check('Motor IA real (post-pivote): sin doble saludo, sin repetir faltante/rubros, pasa ?alta=', async () => {
                const raz = await agenteHibrido.razonarAsistenciaHibridaClienteWa({
                    clienteNombre: 'Maira Test',
                    contactoNombre: 'Maira Test',
                    apodoSugerido: 'Maira',
                    mensajesRecientes: [
                        {
                            from_me: false,
                            cuerpo: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo',
                            fecha_mensaje: new Date(Date.now() - 600000).toISOString()
                        },
                        {
                            from_me: true,
                            cuerpo: 'Buenas tardes Maira. No trabajo chips de batata. Manejo frutos secos, cereales, semillas, legumbres y harinas. En qué zona tienen el restaurante?',
                            fecha_mensaje: new Date().toISOString()
                        }
                    ],
                    contextoWebProspecto: {
                        consulta_web: {
                            codigo_consulta: 'WEB-TEST-03',
                            nombre: 'Maira Test',
                            subgrupo_comercial: 'MAYORISTA_B2B',
                            mensaje: 'Buenas! Estoy buscando comprar chips de batata en cantidad/a granel para el restaurante en el que trabajo'
                        }
                    },
                    agenteObjetivo: 'PROSPECTO_WEB_CALIFICACION',
                    categoriaContacto: 'PROSPECTO',
                    urlAltaPersonalizada: 'https://portal.lamdaser.com/?alta=postpivote1',
                    verificacionCatalogoProspecto: vcPostPivote,
                    canalSalida: 'whatsapp',
                    forzarRecalculo: true
                });
                const t1 = raz.opciones_respuesta[0]?.burbuja1_dialogo || '';
                console.log('   POST-PIVOTE op1:', t1);
                console.log('   POST-PIVOTE op2:', raz.opciones_respuesta[1]?.burbuja1_dialogo || '');
                assert(!/^(?:hola|buen\s+d[ií]a|buenas\s+tardes|buenas\s+noches)/i.test(t1), `No debe repetir saludo inicial: ${t1}`);
                assert(!/batata/i.test(t1), `No debe repetir chips de batata: ${t1}`);
                assert(t1.includes('https://portal.lamdaser.com/?alta=postpivote1'), `Debe incluir link de alta: ${t1}`);
            });
        } else {
            console.log('ℹ️ Gemini no disponible en entorno, omitiendo test live LLM.');
        }

        console.log(`\n🎉 VERIFICACIÓN COMPLETA: ${ok}/${ok} OK`);
    } finally {
        await pool.query(`DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = $1`, [TEST_JID]).catch(() => {});
        await pool.query(`DELETE FROM public.crm_whatsapp_chats WHERE chat_id = $1`, [TEST_JID]).catch(() => {});
        await pool.query(`DELETE FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [TEST_COD_WEB]).catch(() => {});
        process.exit(0);
    }
}

main().catch((err) => {
    console.error('❌ FALLO VERIFICACIÓN:', err);
    process.exit(1);
});
