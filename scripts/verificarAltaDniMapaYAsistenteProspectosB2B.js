'use strict';

require('dotenv').config();
const assert = require('assert');

if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test SOLO puede correr contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/logistica/config/database');
const b2bAlta = require('../src/logistica/services/b2bSolicitudAltaService');
const b2bWa = require('../src/logistica/services/b2bWhatsappAuthService');
const geoService = require('../src/logistica/services/geocoderArService');
const waLlm = require('../src/services/whatsappAgenteHibridoLlmService');

async function run() {
    let okCount = 0;
    const pass = (msg) => { okCount++; console.log(`  ✅ ${msg}`); };

    const testDni = '38444555';
    const testPhoneRaw = '2218887744';
    const testPhoneCanon = '5492218887744';
    const testIp = '10.250.250.77';

    let createdProspectoId = null;
    let createdBunkerId = null;
    let createdLomasId = null;
    let createdDomicilioId = null;

    try {
        console.log('🧪 Verificación integral: Alta DNI + Mapa/Horario Opcional + Asistente WA Podado...');
        b2bAlta._resetRateLimitParaTests();

        // 1. Esquema extendido en bunker_prospectos
        await b2bAlta.asegurarEsquemaSolicitudesAltaB2B(pool);
        const colsRes = await pool.query(`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'bunker_prospectos'
              AND column_name IN ('cuit_cuil', 'dni', 'tipo_documento', 'razon_social', 'condicion_iva', 'entre_calles', 'horario_recepcion_desde', 'horario_recepcion_hasta', 'instrucciones_entrega')
        `);
        assert.strictEqual(colsRes.rowCount, 9, `Esperaba 9 columnas, encontré ${colsRes.rowCount}`);
        pass('Columnas extendidas de bunker_prospectos aseguradas (9/9)');

        // 2. Validador flexible CUIT/CUIL/DNI
        assert.strictEqual(b2bAlta.validarDocumentoFiscalAlta('38.444.555').tipo, 'DNI');
        assert.strictEqual(b2bAlta.validarDocumentoFiscalAlta('38444555').valido, true);
        assert.strictEqual(b2bAlta.validarDocumentoFiscalAlta('00000000').valido, false);
        assert.strictEqual(b2bAlta.validarDocumentoFiscalAlta('20123456780').valido, false);
        assert.strictEqual(b2bAlta.validarDocumentoFiscalAlta('12345').valido, false);
        pass('Validador fiscal flexible CUIT/CUIL/DNI verificado');

        // 3. Lookup público DNI (sin llamar a ARCA)
        const lkDni = await b2bAlta.consultarCuitParaAltaB2B({ dbPool: pool, cuit: testDni, ipOrigen: testIp });
        assert.strictEqual(lkDni.success, true);
        assert.strictEqual(lkDni.es_cliente_b2b_existente, false);
        assert.strictEqual(lkDni.tipo_documento, 'DNI');
        assert.strictEqual(lkDni.arca, null);
        pass('lookup-cuit acepta DNI válido sin contactar ARCA');

        // 4. Alta con DNI (sin CUIT) + coordenadas mapa + ventana horaria
        const altaRes = await b2bAlta.recibirSolicitudAltaProspecto({
            dbPool: pool,
            payload: {
                documento: testDni,
                tipo_negocio: 'Dietética',
                nombre_fantasia: 'Dietética Test Los Hornos',
                contacto_nombre: 'Matías Test',
                telefono_whatsapp: testPhoneRaw,
                localidad: 'La Plata',
                direccion_entrega: '155 y 60',
                entre_calles: '59 y 61',
                latitud: -34.9654,
                longitud: -57.9942,
                horario_recepcion_desde: '08:00',
                horario_recepcion_hasta: '13:00',
                instrucciones_entrega: 'Portón verde'
            },
            ipOrigen: testIp
        });
        assert.strictEqual(altaRes.success, true);
        assert.strictEqual(altaRes.tipo_documento, 'DNI');
        assert.strictEqual(altaRes.mapa_guardado, true);
        assert.strictEqual(altaRes.horario_guardado, true);

        const pRow = (await pool.query(
            `SELECT * FROM public.bunker_prospectos WHERE dni = $1 ORDER BY id DESC LIMIT 1`,
            [testDni]
        )).rows[0];
        assert.ok(pRow, 'No se guardó el prospecto con DNI');
        createdProspectoId = pRow.id;
        assert.strictEqual(pRow.tipo_documento, 'DNI');
        assert.strictEqual(pRow.horario_recepcion_desde, '08:00');
        assert.strictEqual(pRow.horario_recepcion_hasta, '13:00');
        assert.ok(Math.abs(Number(pRow.latitud) - (-34.9654)) < 0.0001);
        pass('Solicitud con DNI + mapa + ventana horaria persistida en bunker_prospectos');

        // 5. Bloqueo 409 PROSPECTO_PENDIENTE por DNI
        await assert.rejects(
            () => b2bWa.solicitarAccesoWhatsapp({ dbPool: pool, supabaseAdmin: null, identificador: testDni, ipOrigen: testIp }),
            (e) => e.statusCode === 409 && e.code === 'PROSPECTO_PENDIENTE'
        );
        pass('Login bloquea con 409 PROSPECTO_PENDIENTE al consultar por DNI');

        // 6. Aprobación en 1 clic -> bunker_clientes (dni) + public.clientes + clientes_domicilios geolocalizado
        const aprobRes = await b2bAlta.aprobarYHabilitarPortalProspecto({
            dbPool: pool,
            prospectoId: createdProspectoId,
            listaPrecioId: 5,
            usuarioAprobador: 'test_e2e_dni'
        });
        assert.strictEqual(aprobRes.success, true);
        createdBunkerId = aprobRes.cliente.id;
        createdLomasId = aprobRes.cliente.lomas_soft_id;
        createdDomicilioId = aprobRes.domicilio_creado_id;
        assert.strictEqual(aprobRes.cliente.dni, testDni);
        assert.strictEqual(aprobRes.cliente.condicion_iva, 'Consumidor Final');
        assert.ok(createdDomicilioId, 'Debió crear automáticamente el Punto de Entrega en clientes_domicilios');

        const domRow = (await pool.query(`SELECT * FROM public.clientes_domicilios WHERE id = $1`, [createdDomicilioId])).rows[0];
        assert.ok(domRow, 'No se encontró domicilio creado');
        assert.strictEqual(domRow.origen_carga, 'PORTAL_B2B_ALTA');
        assert.strictEqual(domRow.es_predeterminado, true);
        assert.strictEqual(domRow.coordenadas_validadas, true);
        assert.ok(String(domRow.horario_atencion_desde || '').startsWith('08:00'));
        assert.ok(String(domRow.horario_atencion_hasta || '').startsWith('13:00'));
        assert.ok(String(domRow.direccion || '').includes('155 y 60'));
        pass('Aprobación en 1 clic crea cliente (DNI) + clientes_domicilios predeterminado con mapa y horario');

        // 7. lookup-cuit privado para DNI ya registrado
        const lkExist = await b2bAlta.consultarCuitParaAltaB2B({ dbPool: pool, cuit: testDni, ipOrigen: '10.250.250.78' });
        assert.strictEqual(Object.keys(lkExist).sort().join(','), 'es_cliente_b2b_existente,success');
        assert.strictEqual(lkExist.es_cliente_b2b_existente, true);
        pass('Privacidad estricta de lookup-cuit mantenida para DNI existente');

        // 8. Login OTP encuentra al cliente por DNI y teléfono
        const loginDniRes = await b2bWa.solicitarAccesoWhatsapp({
            dbPool: pool,
            supabaseAdmin: null,
            identificador: testDni,
            ipOrigen: testIp
        });
        assert.strictEqual(loginDniRes.success, true);
        assert.strictEqual(loginDniRes.enviado, true);
        pass('Login sin clave por WhatsApp reconoce DNI habilitado');

        // 9. Geocodificación Argentina (directa e inversa)
        const geoRes = await geoService.geocodificarDireccionArgentina('155 y 60, La Plata');
        assert.ok(geoRes && (geoRes.lat || (Array.isArray(geoRes.resultados) && geoRes.resultados.length > 0)), 'Geocodificación no devolvió coordenadas');
        const gLat = geoRes.lat || geoRes.resultados[0].lat;
        const gLng = geoRes.lng || geoRes.resultados[0].lng;
        const revRes = await geoService.geocodificarInversoArgentina(gLat, gLng);
        assert.ok(revRes && revRes.display_name, 'Geocodificación inversa no devolvió dirección');
        pass(`Geocodificación directa e inversa operativas (${revRes.resumen_corto || revRes.display_name})`);

        // 10. Helper determinista de zonas y feriados de jueves
        const ctxMatias = waLlm.construirContextoPoliticaProspectoB2B({
            ahoraMs: new Date('2026-12-28T23:55:00-03:00').getTime(),
            historialTexto: 'Hola me voy abrir un local de dietéticas necesito lista de precios\nAcá en la plata\n155 y 60',
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } },
            triagePrevio: { zona_o_localidad: 'La Plata (155 y 60)', circuito_sugerido: 'PROSPECTO_B2B' }
        });
        assert.strictEqual(ctxMatias.zona_detectada, 'LOS_HORNOS');
        assert.strictEqual(ctxMatias.esquina_los_hornos, '155 y 60');
        assert.strictEqual(ctxMatias.etapa_calificacion, 'B2B_CALIFICADO_CON_ZONA');
        assert.ok(ctxMatias.nota_calendario_jueves && /fin de año/i.test(ctxMatias.nota_calendario_jueves), `Esperaba alerta fin de año para jueves 31/12/2026, obtuve: ${ctxMatias.nota_calendario_jueves}`);

        const ctxMatias0101 = waLlm.construirContextoPoliticaProspectoB2B({
            ahoraMs: new Date('2026-01-01T10:00:00-03:00').getTime(),
            historialTexto: '155 y 60 La Plata dietética',
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.ok(/año nuevo/i.test(ctxMatias0101.nota_calendario_jueves || ''), 'Debió detectar Año Nuevo para jueves 01/01');

        const ctxTolosa = waLlm.construirContextoPoliticaProspectoB2B({
            historialTexto: 'Estoy abriendo una dietética en Tolosa',
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.strictEqual(ctxTolosa.zona_detectada, 'GRAN_LA_PLATA');
        assert.strictEqual(ctxTolosa.etapa_calificacion, 'B2B_CALIFICADO_CON_ZONA');

        const ctxSinCuit = waLlm.construirContextoPoliticaProspectoB2B({
            historialTexto: 'Todavía no tengo CUIT, estoy armando el local en Los Hornos',
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.strictEqual(ctxSinCuit.etapa_calificacion, 'B2B_SIN_CUIT_OBJECION');
        pass('Detección determinista de Los Hornos (155 y 60), feriados jueves, Tolosa y sin CUIT OK');

        // 10b. Clavijas deterministas anti-"cerrado" y anti-"viaje en vano / al pedo"
        const limpio1 = waLlm.aplicarClavijasTextoDeterministaWa('En 19 y 40 funciona nuestro depósito logístico cerrado, así te evitamos un viaje en vano.');
        assert.ok(!/cerrado/i.test(limpio1), `No debe quedar "cerrado": ${limpio1}`);
        assert.ok(!/viaje\s+en\s+vano/i.test(limpio1), `No debe quedar "viaje en vano": ${limpio1}`);
        assert.ok(/dep[oó]sito\s+log[ií]stico/i.test(limpio1), `Debe conservar "depósito logístico": ${limpio1}`);
        const limpio2 = waLlm.aplicarClavijasTextoDeterministaWa('En 19 y 40 solo tenemos depósito cerrado sin venta al público, así no te hacés un viaje al pedo.');
        assert.ok(!/cerrado/i.test(limpio2) && !/al\s+pedo/i.test(limpio2) && !/viaje/i.test(limpio2), `Sanitización falló: ${limpio2}`);
        pass('Clavijas deterministas limpian "cerrado", "viaje en vano" y "al pedo"');

        // 10c. Link personalizado (?alta=<token>) + prefill sin exponer lista + auto-nombre comercio vacío
        const preAlta = await b2bAlta.prepararLinkAltaPersonalizadoProspecto({
            dbPool: pool,
            telefonoRaw: '5492218887799',
            contactoNombre: 'Matias Ferrara- Web',
            mensajes: [
                { from_me: false, cuerpo: 'Hola me voy abrir un local de dietéticas necesito lista de precios' },
                { from_me: true, cuerpo: 'Buenas noches Matias. En que zona vas a abrir?' },
                { from_me: false, cuerpo: 'Acá en la plata' },
                { from_me: false, cuerpo: '155 y 60' },
                { from_me: true, cuerpo: 'Dame un minuto Matias' }
            ],
            triage: { nombre_interlocutor: 'Matias', zona_o_localidad: 'La Plata (155 y 60)', comercio_o_empresa: 'Dietética' }
        });
        assert.ok(preAlta.token_alta_rapida && preAlta.url_alta.includes(`?alta=${preAlta.token_alta_rapida}`));
        assert.strictEqual(preAlta.rubro, 'Dietética');
        assert.strictEqual(Number(preAlta.lista_sugerida_id), 5);
        assert.strictEqual(preAlta.direccion, '155 y 60');
        assert.strictEqual(preAlta.contacto_nombre, 'Matias Ferrara');

        const pfRes = await b2bAlta.obtenerPrefillAltaPorToken({ dbPool: pool, token: preAlta.token_alta_rapida, ipOrigen: '10.250.250.79' });
        assert.strictEqual(pfRes.success, true);
        assert.strictEqual(pfRes.ya_convertido, false);
        assert.strictEqual(pfRes.prefill.telefono_whatsapp, '2218887799');
        assert.strictEqual(pfRes.prefill.direccion_entrega, '155 y 60');
        assert.strictEqual(pfRes.prefill.nombre_fantasia, '', 'No debe precargar el nombre tentativo interno en el input del comercio');
        assert.ok(!JSON.stringify(pfRes).toLowerCase().includes('lista_precios') && !JSON.stringify(pfRes).toLowerCase().includes('lista 5'), 'Prefill público no debe filtrar lista sugerida');

        // Enviar formulario usando token_alta + DNI + nombre de fantasía VACÍO
        const altaSinNomRes = await b2bAlta.recibirSolicitudAltaProspecto({
            dbPool: pool,
            payload: {
                token_alta: preAlta.token_alta_rapida,
                documento: '39555666',
                tipo_negocio: 'Dietética',
                nombre_fantasia: '',
                contacto_nombre: 'Matias Ferrara',
                telefono_whatsapp: '2218887799',
                localidad: 'La Plata',
                email: 'matias-test@example.org',
                direccion_entrega: '155 y 60'
            },
            ipOrigen: '10.250.250.79'
        });
        assert.strictEqual(altaSinNomRes.success, true);
        assert.strictEqual(altaSinNomRes.codigo_prospecto, preAlta.codigo_prospecto, 'Debe actualizar la misma ficha del token sin duplicar');
        await pool.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [preAlta.prospecto_id]);

        // Persistencia de modo Prospecto tras "Dame un minuto Matias" (carril SALIENTE)
        const enrSal = waLlm.resolverCarrilYAgenteEspecialista({
            carrilSolicitado: 'SALIENTE',
            agenteObjetivo: 'AUTO',
            bunkerClienteId: null,
            categoriaContacto: 'PROSPECTO',
            mensajesRecientes: [
                { from_me: false, cuerpo: '155 y 60' },
                { from_me: true, cuerpo: 'Dame un minuto Matias' }
            ]
        });
        assert.strictEqual(enrSal.agente, 'PROSPECTO_WEB_CALIFICACION', `Debió mantener PROSPECTO_WEB_CALIFICACION incluso en SALIENTE, obtuve ${enrSal.agente}`);
        pass('Pre-alta ?alta=<token>, prefill privado, auto-nombre sin fantasía y persistencia SALIENTE OK');

        // 11. Pruebas en vivo con Gemini Flash sobre políticas y poda extrema
        const modoCred = waLlm.obtenerModoCredencialGemini();
        if (modoCred && modoCred.disponible) {
            const r1 = await waLlm.razonarAsistenciaHibridaClienteWa({
                clienteNombre: 'Matias Ferrara- Web',
                contactoNombre: 'Matias',
                categoriaContacto: 'PROSPECTO',
                contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B', nombre: 'Matias Ferrara', mensaje: 'Hola me voy abrir un local de dietéticas necesito lista de precios' } },
                triagePrevio: { nombre_interlocutor: 'Matias', zona_o_localidad: 'La Plata (155 y 60)', circuito_sugerido: 'PROSPECTO_B2B', comercio_o_empresa: 'Dietética (apertura)' },
                mensajesRecientes: [
                    { from_me: false, cuerpo: 'Hola me voy abrir un local de dietéticas necesito lista de precios', fecha_mensaje: '2026-12-28T22:47:55Z' },
                    { from_me: true, cuerpo: 'Buenas noches Matias. Si, somos mayoristas de frutos secos y legumbres. En que zona vas a abrir la dietetica?', fecha_mensaje: '2026-12-29T00:24:31Z' },
                    { from_me: false, cuerpo: 'Acá en la plata', fecha_mensaje: '2026-12-29T00:30:49Z' },
                    { from_me: false, cuerpo: '155 y 60', fecha_mensaje: '2026-12-29T00:31:00Z' },
                    { from_me: true, cuerpo: 'Dame un minuto Matias', fecha_mensaje: '2026-12-29T00:52:40Z' }
                ],
                urlAltaPersonalizada: 'https://portal.lamdaser.com/?alta=abc123def4',
                forzarRecalculo: true
            });
            const b1 = String(r1.burbuja1_dialogo || '');
            console.log(`    [IA Matías #1]: "${b1}"`);
            console.log(`    [IA Matías #2]: "${r1.opciones_respuesta?.[1]?.burbuja1_dialogo || ''}"`);
            assert.ok(b1.includes('portal.lamdaser.com/?alta=abc123def4'), 'Debe incluir el link personalizado ?alta=<token>');
            assert.ok(!/[¿¡]/.test(b1), 'No debe tener ¿ ni ¡');
            assert.ok(!/cerrado|al\s+pedo|viaje\s+en\s+vano/i.test(b1), `No debe tener palabras prohibidas: ${b1}`);
            assert.ok(/jueves/i.test(b1), 'Debe mencionar jueves para Los Hornos');
            assert.ok(/dni/i.test(b1), 'Debe mencionar DNI');
            assert.ok(!/compra\s+m[ií]nima/i.test(b1), 'No debe mencionar compra mínima');
            assert.ok(b1.length <= 290, `Respuesta demasiado larga (${b1.length} chars): ${b1}`);
            pass('Gemini Flash: Caso Matías tras "Dame un minuto" con link ?alta=<token>, tono fino y sin repetición');

            const r2 = await waLlm.razonarAsistenciaHibridaClienteWa({
                clienteNombre: 'Matias Ferrara- Web',
                contactoNombre: 'Matias',
                categoriaContacto: 'PROSPECTO',
                contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } },
                mensajesRecientes: [
                    { from_me: false, cuerpo: 'Hola voy a abrir una dietética en Los Hornos', fecha_mensaje: '2026-12-29T00:30:00Z' },
                    { from_me: false, cuerpo: 'Todavía no tengo CUIT', fecha_mensaje: '2026-12-29T00:32:00Z' }
                ],
                forzarRecalculo: true
            });
            const b2 = String(r2.burbuja1_dialogo || '');
            console.log(`    [IA Sin CUIT]: "${b2}"`);
            assert.ok(/dni/i.test(b2), 'Debe indicar que puede darse de alta con DNI');
            assert.ok(b2.includes('portal.lamdaser.com/?alta=1'), 'Debe incluir ?alta=1');
            assert.ok(!/[¿¡]/.test(b2), 'No debe tener ¿ ni ¡');
            assert.ok(b2.length <= 240, `Respuesta sin CUIT demasiado larga (${b2.length} chars): ${b2}`);
            pass('Gemini Flash: Caso "todavía no tengo CUIT" indica DNI + ?alta=1 en corto');

            const r3 = await waLlm.razonarAsistenciaHibridaClienteWa({
                clienteNombre: 'Lucía - Web',
                contactoNombre: 'Lucía',
                categoriaContacto: 'PROSPECTO',
                contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } },
                mensajesRecientes: [
                    { from_me: false, cuerpo: 'Hola estoy abriendo una dietética en Tolosa', fecha_mensaje: '2026-12-29T00:35:00Z' }
                ],
                forzarRecalculo: true
            });
            const b3 = String(r3.burbuja1_dialogo || '');
            console.log(`    [IA Tolosa]: "${b3}"`);
            assert.ok(/semana/i.test(b3), 'Debe mencionar entrega semanal en Tolosa/GLP');
            assert.ok(!/jueves/i.test(b3), 'No debe fijar jueves para Tolosa (solo Los Hornos)');
            assert.ok(b3.includes('portal.lamdaser.com/?alta=1'), 'Debe incluir ?alta=1');
            pass('Gemini Flash: Caso Tolosa (Gran La Plata) ofrece entrega semanal sin fijar día');
        } else {
            console.log('  ℹ️ Gemini no configurado en este entorno; se omiten llamadas LLM en vivo.');
        }

        console.log(`\n🎉 VERIFICACIÓN COMPLETADA: ${okCount}/${okCount} checks OK.`);
    } finally {
        try {
            if (createdDomicilioId) {
                await pool.query(`DELETE FROM public.clientes_domicilios WHERE id = $1`, [createdDomicilioId]);
            }
            if (createdBunkerId) {
                await pool.query(`DELETE FROM public.portal_b2b_otp WHERE telefono_canonico = $1`, [testPhoneCanon]);
                await pool.query(`DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`, [createdBunkerId]);
                await pool.query(`DELETE FROM public.bunker_clientes WHERE id = $1`, [createdBunkerId]);
            }
            if (createdLomasId) {
                await pool.query(`DELETE FROM public.clientes WHERE cliente_id = $1`, [parseInt(createdLomasId, 10)]);
            }
            if (createdProspectoId) {
                await pool.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [createdProspectoId]);
            }
            await pool.query(`DELETE FROM public.portal_b2b_intentos_no_cliente WHERE identificador_normalizado IN ($1, $2)`, [testDni, testPhoneCanon]);
        } catch (cleanErr) {
            console.warn('⚠️ Aviso limpieza test:', cleanErr.message);
        }
        await pool.end();
    }
}

run().catch((err) => {
    console.error('❌ FALLÓ VERIFICACIÓN:', err);
    process.exit(1);
});
