'use strict';

/**
 * Batería E2E de Conciencia Omnicanal y Línea de Tiempo Unificada del Asistente WA
 * Corre EXCLUSIVAMENTE contra `etiquetas_pruebas` con llamadas reales a Gemini
 * y limpia todos los registros temporales en bloque `finally`.
 */

require('dotenv').config();
process.env.DB_NAME = 'etiquetas_pruebas';
process.env.LAMDA_MODO_LABORATORIO = 'true';

const assert = require('assert');
const { Client } = require('pg');
const pool = require('../src/usuarios/pool');
const { construirContextoOmnicanalChatWa } = require('../src/services/whatsappContextoOmnicanalService');
const agenteHibridoLlm = require('../src/services/whatsappAgenteHibridoLlmService');
const b2bAltaSrv = require('../src/logistica/services/b2bSolicitudAltaService');

if (String(process.env.DB_NAME || '').trim() !== 'etiquetas_pruebas') {
    console.error('❌ Candado de seguridad: este script solo puede ejecutarse en etiquetas_pruebas.');
    process.exit(1);
}

let passed = 0;
function ok(label, cond, extra = '') {
    if (!cond) {
        console.error(`❌ FAIL: ${label}${extra ? ` -> ${extra}` : ''}`);
        process.exitCode = 1;
        throw new Error(`ASSERT_FAIL: ${label}`);
    }
    passed++;
    console.log(`✅ [${passed}] ${label}${extra ? ` · ${extra}` : ''}`);
}

async function main() {
    const db = pool;
    const tag = Date.now().toString().slice(-6);
    const telProspecto = `54922199${tag.slice(0, 4)}`;
    const telHabitual = `54922188${tag.slice(0, 4)}`;
    const telProveedor = `54922177${tag.slice(0, 4)}`;
    const dniTest = `3${tag.slice(-6)}9`.slice(0, 8);
    const mailTest = `omni_${tag}@example.com`;
    const mailHabTest = `hab_${tag}@example.com`;

    const cleanup = {
        chatIds: [],
        chatJids: [],
        prospectoIds: [],
        bunkerClienteIds: [],
        lomasSoftIds: [],
        domicilioIds: [],
        domSolIds: [],
        sobreIds: [],
        otpIds: [],
        proveedorIds: [],
        ocIds: [],
        artProvIds: []
    };

    try {
        await b2bAltaSrv.asegurarEsquemaSolicitudesAltaB2B(db);

        // =========================================================================
        // CASO 1: SOLICITUD_ALTA_RECIBIDA_FALTA_APROBAR (reacción 👍🏻 + formulario web sin WA nuevo)
        // =========================================================================
        console.log('\n--- CASO 1: Solicitud de alta completada en web sin nuevo mensaje WA ---');
        const ch1Res = await db.query(`
            INSERT INTO public.crm_whatsapp_chats (
                chat_id, telefono_normalizado, ultimos_digitos, contacto_nombre, pushname_wa,
                es_cliente_bunker, categoria_contacto, modo_privacidad,
                ultimo_mensaje_texto, ultimo_mensaje_from_me, ultimo_mensaje_at,
                triage_recepcion_json
            ) VALUES (
                $1, $2, $3, 'Matias Test Omni', 'Matias Test Omni',
                false, 'PROSPECTO', 'ACTIVO',
                'A Los Hornos voy todas las semanas (los jueves; esta semana coordinamos por fin de año). Para habilitarte la lista completá CUIT, CUIL o DNI acá https://portal.lamdaser.com/?alta=omni123456 y opcional podés marcar mapa y horario del local',
                true, NOW() - INTERVAL '1 hour',
                $4::jsonb
            ) RETURNING *
        `, [
            `${telProspecto}@c.us`,
            telProspecto,
            telProspecto.slice(-8),
            JSON.stringify({
                nombre_interlocutor: 'Matias',
                comercio_o_empresa: 'Dietética',
                zona_o_localidad: 'Los Hornos (155 y 60)',
                circuito_sugerido: 'PROSPECTO_B2B',
                confianza_encauce: 'ALTA'
            })
        ]);
        const ch1 = ch1Res.rows[0];
        cleanup.chatIds.push(ch1.id);
        cleanup.chatJids.push(ch1.chat_id);

        const m1a = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje)
            VALUES ($1, $2, false, 'Hola voy a abrir una dietetica en 155 y 60, La Plata', 'chat', NOW() - INTERVAL '2 hours')
            RETURNING *
        `, [ch1.chat_id, `omni_m1a_${tag}`]);
        const m1b = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje, reacciones_json)
            VALUES ($1, $2, true, 'A Los Hornos voy todas las semanas (los jueves; esta semana coordinamos por fin de año). Para habilitarte la lista completá CUIT, CUIL o DNI acá https://portal.lamdaser.com/?alta=omni123456', 'chat', NOW() - INTERVAL '1 hour', $3::jsonb)
            RETURNING *
        `, [ch1.chat_id, `omni_m1b_${tag}`, JSON.stringify({ cliente: '👍🏻', cliente_at: new Date(Date.now() - 45 * 60000).toISOString() })]);

        const preAlta = await b2bAltaSrv.prepararLinkAltaPersonalizadoProspecto({
            dbPool: db,
            chatWaId: ch1.id,
            telefonoRaw: telProspecto,
            contactoNombre: 'Matias Test Omni',
            mensajes: [m1a.rows[0], m1b.rows[0]],
            triage: ch1.triage_recepcion_json
        });
        cleanup.prospectoIds.push(preAlta.prospecto_id);

        // El contacto envía el formulario en el portal sin volver a escribir por WhatsApp
        await b2bAltaSrv.recibirSolicitudAltaProspecto({
            dbPool: db,
            payload: {
                token_alta: preAlta.token_alta_rapida,
                cuit: dniTest,
                tipo_negocio: 'Dietética',
                nombre_fantasia: '',
                contacto_nombre: 'Matias Test Omni',
                telefono_whatsapp: telProspecto,
                localidad: 'La Plata',
                email: mailTest,
                direccion_entrega: '155 y 60',
                horario_recepcion_desde: '13:00',
                horario_recepcion_hasta: '18:00',
                instrucciones_entrega: 'Portón negro'
            },
            ipOrigen: '127.0.0.1'
        });

        const msgs1 = [m1a.rows[0], m1b.rows[0]];
        const omni1 = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: ch1,
            cliRow: null,
            mensajesRecientes: msgs1
        });
        ok('Caso 1: detecta SOLICITUD_ALTA_RECIBIDA_FALTA_APROBAR', omni1.delta_operativo.codigo === 'SOLICITUD_ALTA_RECIBIDA_FALTA_APROBAR', omni1.delta_operativo.codigo);
        ok('Caso 1: alta_b2b_pendiente_aprobar === true', omni1.alta_b2b_pendiente_aprobar === true);
        ok('Caso 1: incluye reacción 👍🏻 y formulario en hitos', omni1.hitos_sistema_ui.some(h => h.tipo === 'REACCION_WHATSAPP_CONTACTO') && omni1.hitos_sistema_ui.some(h => h.tipo === 'SOLICITUD_ALTA_B2B_COMPLETADA'));

        const ia1 = await agenteHibridoLlm.razonarAsistenciaHibridaClienteWa({
            contactoNombre: 'Matias Test Omni',
            mensajesRecientes: msgs1,
            categoriaContacto: 'PROSPECTO',
            urlAltaPersonalizada: preAlta.url_alta,
            contextoOmnicanal: omni1,
            forzarRecalculo: true
        });
        const txtIa1 = String(ia1.opciones_respuesta?.[0]?.burbuja1_dialogo || ia1.burbuja1_dialogo || '');
        console.log('   [IA Caso 1]:', txtIa1);
        ok('Caso 1: IA NO vuelve a pasar link ?alta= ni pregunta si pudo cargar', !/alta=|pudiste cargar|pudiste ingresar al link/i.test(txtIa1), txtIa1);

        // =========================================================================
        // CASO 2: ALTA_APROBADA_FALTA_AVISAR_CLIENTE (aprobación nocturna -> abrir a la mañana)
        // =========================================================================
        console.log('\n--- CASO 2: Alta aprobada en Búnker sin aviso todavía al cliente ---');
        const resAprob = await b2bAltaSrv.aprobarYHabilitarPortalProspecto({
            dbPool: db,
            prospectoId: preAlta.prospecto_id,
            listaPrecioId: 5,
            usuarioAprobador: 'test_omni'
        });
        const cliNuevo = resAprob.cliente;
        cleanup.bunkerClienteIds.push(cliNuevo.id);
        cleanup.lomasSoftIds.push(cliNuevo.lomas_soft_id);
        if (resAprob.domicilio_creado_id) cleanup.domicilioIds.push(resAprob.domicilio_creado_id);

        const ch1PostAprobRes = await db.query(`SELECT * FROM public.crm_whatsapp_chats WHERE id = $1`, [ch1.id]);
        const ch1PostAprob = ch1PostAprobRes.rows[0];
        ok('Caso 2: categoría quedó CLIENTE_BUNKER (NO CLIENTE_B2B)', ch1PostAprob.categoria_contacto === 'CLIENTE_BUNKER', ch1PostAprob.categoria_contacto);
        ok('Caso 2: chat vinculado a nuevo bunker_cliente_id', Number(ch1PostAprob.bunker_cliente_id) === Number(cliNuevo.id));

        const omni2 = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: ch1PostAprob,
            cliRow: cliNuevo,
            mensajesRecientes: msgs1
        });
        ok('Caso 2: detecta ALTA_APROBADA_FALTA_AVISAR_CLIENTE', omni2.delta_operativo.codigo === 'ALTA_APROBADA_FALTA_AVISAR_CLIENTE', omni2.delta_operativo.codigo);
        ok('Caso 2: alta_b2b_aprobada_sin_avisar === true', omni2.alta_b2b_aprobada_sin_avisar === true);
        ok('Caso 2: preserva dossier_origen_prospecto (Portón negro / 13:00 a 18:00)', omni2.dossier_origen_prospecto?.instrucciones_entrega === 'Portón negro' && omni2.dossier_origen_prospecto?.horario_recepcion === '13:00 a 18:00');

        const ia2 = await agenteHibridoLlm.razonarAsistenciaHibridaClienteWa({
            bunkerClienteId: cliNuevo.id,
            clienteNombre: cliNuevo.cliente_nombre,
            contactoNombre: 'Matias Test Omni',
            mensajesRecientes: msgs1,
            categoriaContacto: 'CLIENTE_BUNKER',
            tipoAccesoPortal: 'TITULAR_INVITACION_INICIAL',
            yaIngresoPortal: false,
            contextoOmnicanal: omni2,
            forzarRecalculo: true
        });
        const txtIa2 = String(ia2.opciones_respuesta?.[0]?.burbuja1_dialogo || ia2.burbuja1_dialogo || '');
        console.log('   [IA Caso 2]:', txtIa2);
        ok('Caso 2: IA avisa cuenta habilitada / portal SIN frases ciegas', /habilit|portal\.lamdaser\.com/i.test(txtIa2) && !/pudiste ingresar|pudiste cargar|datos de la invitaci[oó]n|alta=/i.test(txtIa2), txtIa2);

        // =========================================================================
        // CASO 3: CLIENTE_PRIMER_INGRESO_PORTAL_RECIENTE (ya se avisó y ya entró con OTP)
        // =========================================================================
        console.log('\n--- CASO 3: Primer ingreso OTP exitoso al Portal B2B ---');
        const m1c = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje)
            VALUES ($1, $2, true, 'Listo Matias, ya te habilite la cuenta mayorista. Entra a https://portal.lamdaser.com con tu celular o DNI', 'chat', NOW() + INTERVAL '2 seconds')
            RETURNING *
        `, [ch1.chat_id, `omni_m1c_${tag}`]);
        const otpIns = await db.query(`
            INSERT INTO public.portal_b2b_otp (cliente_id, telefono_canonico, contacto_nombre, otp_hash, salt, canal, usado, usado_en, expires_at)
            VALUES ($1, $2, 'Matias', 'dummyhash', 'dummysalt', 'whatsapp', true, NOW() + INTERVAL '3 minutes', NOW() + INTERVAL '10 minutes')
            RETURNING id
        `, [cliNuevo.codigo_bunker_cliente, telProspecto]);
        cleanup.otpIds.push(otpIns.rows[0].id);

        const msgs3 = [...msgs1, m1c.rows[0]];
        const omni3 = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: ch1PostAprob,
            cliRow: cliNuevo,
            mensajesRecientes: msgs3
        });
        ok('Caso 3: alta_b2b_aprobada_sin_avisar ahora es false', omni3.alta_b2b_aprobada_sin_avisar === false);
        ok('Caso 3: detecta CLIENTE_PRIMER_INGRESO_PORTAL_RECIENTE', omni3.delta_operativo.codigo === 'CLIENTE_PRIMER_INGRESO_PORTAL_RECIENTE', omni3.delta_operativo.codigo);
        ok('Caso 3: incluye hito PORTAL_LOGIN_EXITOSO', omni3.hitos_sistema_ui.some(h => h.tipo === 'PORTAL_LOGIN_EXITOSO'));

        // =========================================================================
        // CASO 4: Cliente habitual completa Punto de Entrega + Sobre de Efectivo post-chat
        // =========================================================================
        console.log('\n--- CASO 4: Cliente habitual (Punto de Entrega y Sobre post-chat) ---');
        const bcHabRes = await db.query(`
            INSERT INTO public.bunker_clientes (codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, email_portal, whatsapp_facturas)
            VALUES ($1, 'Dietetica Habitual Test', 'Dietetica Habitual Test', $2, $3, $4)
            RETURNING *
        `, [`CB-T${tag.slice(-3)}`, `98${tag.slice(-4)}`, mailHabTest, JSON.stringify([{ numero: telHabitual, nombre: 'Laura' }])]);
        const bcHab = bcHabRes.rows[0];
        cleanup.bunkerClienteIds.push(bcHab.id);
        cleanup.lomasSoftIds.push(bcHab.lomas_soft_id);

        const chHabRes = await db.query(`
            INSERT INTO public.crm_whatsapp_chats (
                chat_id, telefono_normalizado, ultimos_digitos, bunker_cliente_id, cliente_nombre,
                codigo_bunker_cliente, contacto_nombre, es_cliente_bunker, categoria_contacto, modo_privacidad,
                ultimo_mensaje_texto, ultimo_mensaje_from_me, ultimo_mensaje_at
            ) VALUES ($1, $2, $3, $4, $5, $6, 'Laura', true, 'CLIENTE_BUNKER', 'ACTIVO', 'Cuando puedas pasame la direccion del deposito nuevo', true, NOW() - INTERVAL '3 hours')
            RETURNING *
        `, [`${telHabitual}@c.us`, telHabitual, telHabitual.slice(-8), bcHab.id, bcHab.cliente_nombre, bcHab.codigo_bunker_cliente]);
        const chHab = chHabRes.rows[0];
        cleanup.chatIds.push(chHab.id);
        cleanup.chatJids.push(chHab.chat_id);

        const mHab = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje)
            VALUES ($1, $2, true, 'Cuando puedas cargame el punto de entrega por el link', 'chat', NOW() - INTERVAL '3 hours')
            RETURNING *
        `, [chHab.chat_id, `omni_mhab_${tag}`]);

        const dsRes = await db.query(`
            INSERT INTO public.clientes_domicilios_solicitudes (
                token_publico, bunker_cliente_id, codigo_bunker_cliente, cliente_nombre_snapshot,
                modo, estado, usado_at, payload_recibido, expires_at
            ) VALUES ($1, $2, $3, $4, 'NUEVO', 'COMPLETADA', NOW() - INTERVAL '30 minutes', $5::jsonb, NOW() + INTERVAL '2 days')
            RETURNING id
        `, [`tokomni${tag}`, bcHab.id, bcHab.codigo_bunker_cliente, bcHab.cliente_nombre, JSON.stringify({ direccion: 'Av 44 1234', localidad: 'La Plata' })]);
        cleanup.domSolIds.push(dsRes.rows[0].id);

        const omni4a = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: chHab,
            cliRow: bcHab,
            mensajesRecientes: [mHab.rows[0]]
        });
        ok('Caso 4a: detecta PUNTO_ENTREGA_COMPLETADO_POST_CHAT', omni4a.delta_operativo.codigo === 'PUNTO_ENTREGA_COMPLETADO_POST_CHAT', omni4a.delta_operativo.codigo);

        // Ahora sumamos un sobre de efectivo aún más reciente y simulamos que el domicilio ya fue respondido
        const mHab2 = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje)
            VALUES ($1, $2, true, 'Gracias, ya vi la direccion nueva', 'chat', NOW() - INTERVAL '20 minutes')
            RETURNING *
        `, [chHab.chat_id, `omni_mhab2_${tag}`]);
        const sbRes = await db.query(`
            INSERT INTO public.factura_pagos_efectivo (codigo_sobre, cliente_id, monto_declarado, modalidad_entrega, estado, fecha_creacion)
            VALUES ($1, $2, 185000, 'REPARTO', 'PREPARADO', NOW() - INTERVAL '5 minutes')
            RETURNING id
        `, [`SOB-T${tag.slice(-4)}`, bcHab.codigo_bunker_cliente]);
        cleanup.sobreIds.push(sbRes.rows[0].id);

        const omni4b = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: chHab,
            cliRow: bcHab,
            mensajesRecientes: [mHab.rows[0], mHab2.rows[0]]
        });
        ok('Caso 4b: detecta SOBRE_EFECTIVO_CARGADO_POST_CHAT', omni4b.delta_operativo.codigo === 'SOBRE_EFECTIVO_CARGADO_POST_CHAT', omni4b.delta_operativo.codigo);

        // =========================================================================
        // CASO 5: Proveedor registrado con OC activa (aislamiento estricto B2B)
        // =========================================================================
        console.log('\n--- CASO 5: Proveedor registrado con Orden de Compra activa ---');
        const provRes = await db.query(`
            INSERT INTO public.proveedores (nombre, cuit, contacto, telefono, email)
            VALUES ($1, '30712345678', 'Esteban', $2, 'prov@example.com')
            RETURNING *
        `, [`Finca Norte Test ${tag}`, telProveedor]);
        const prov = provRes.rows[0];
        cleanup.proveedorIds.push(prov.id);

        const ocRes = await db.query(`
            INSERT INTO public.ordenes_compra (proveedor_id, estado, fecha_emision, total_estimado, observaciones)
            VALUES ($1, 'EMITIDA', CURRENT_DATE, 950000, 'Nuez mariposa extra light x 10 cajas')
            RETURNING id
        `, [prov.id]);
        cleanup.ocIds.push(ocRes.rows[0].id);

        const chProvRes = await db.query(`
            INSERT INTO public.crm_whatsapp_chats (
                chat_id, telefono_normalizado, ultimos_digitos, contacto_nombre, pushname_wa,
                es_cliente_bunker, categoria_contacto, modo_privacidad,
                ultimo_mensaje_texto, ultimo_mensaje_from_me, ultimo_mensaje_at
            ) VALUES ($1, $2, $3, 'Esteban Finca Norte', 'Esteban', false, 'PROVEEDOR', 'ACTIVO', 'Buenas, ya tengo listo el pedido para despacho', false, NOW() - INTERVAL '10 minutes')
            RETURNING *
        `, [`${telProveedor}@c.us`, telProveedor, telProveedor.slice(-8)]);
        const chProv = chProvRes.rows[0];
        cleanup.chatIds.push(chProv.id);
        cleanup.chatJids.push(chProv.chat_id);

        const mProv = await db.query(`
            INSERT INTO public.crm_whatsapp_mensajes (chat_id, msg_id, from_me, cuerpo, tipo_mensaje, fecha_mensaje)
            VALUES ($1, $2, false, 'Buenas, ya tengo listo el pedido para despacho', 'chat', NOW() - INTERVAL '10 minutes')
            RETURNING *
        `, [chProv.chat_id, `omni_mprov_${tag}`]);

        const omni5 = await construirContextoOmnicanalChatWa({
            dbPool: db,
            chatRow: chProv,
            cliRow: null,
            mensajesRecientes: [mProv.rows[0]]
        });
        ok('Caso 5: detecta dossier_proveedor y OC activa', Boolean(omni5.dossier_proveedor?.es_proveedor_registrado && omni5.dossier_proveedor?.tiene_oc_activa));
        ok('Caso 5: delta ORDEN_COMPRA_PROVEEDOR_ACTIVA', omni5.delta_operativo.codigo === 'ORDEN_COMPRA_PROVEEDOR_ACTIVA', omni5.delta_operativo.codigo);

        const ia5 = await agenteHibridoLlm.razonarAsistenciaHibridaClienteWa({
            contactoNombre: 'Esteban Finca Norte',
            mensajesRecientes: [mProv.rows[0]],
            categoriaContacto: 'PROVEEDOR',
            contextoOmnicanal: omni5,
            forzarRecalculo: true
        });
        const txtIa5 = String(ia5.opciones_respuesta?.[0]?.burbuja1_dialogo || ia5.burbuja1_dialogo || '');
        console.log('   [IA Caso 5]:', txtIa5);
        ok('Caso 5: aislamiento estricto proveedor (sin portal ni cuenta corriente)', ia5.agente_utilizado === 'PROVEEDOR_COMPRAS' && !/portal\.lamdaser\.com|cuenta corriente/i.test(txtIa5), txtIa5);

        // =========================================================================
        // CASO 6: Invalidación de caché
        // =========================================================================
        const borrados = agenteHibridoLlm.invalidarCacheRazonamientoWa();
        ok('Caso 6: invalidarCacheRazonamientoWa limpia caché activa', typeof borrados === 'number' && borrados >= 1, `borrados=${borrados}`);

        console.log(`\n🎉 BATERÍA OMNICANAL COMPLETA: ${passed}/${passed} OK`);
    } finally {
        // Limpieza integral en etiquetas_pruebas
        for (const id of cleanup.domSolIds) await db.query(`DELETE FROM public.clientes_domicilios_solicitudes WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.sobreIds) await db.query(`DELETE FROM public.factura_pagos_efectivo WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.otpIds) await db.query(`DELETE FROM public.portal_b2b_otp WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.domicilioIds) await db.query(`DELETE FROM public.clientes_domicilios WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.ocIds) await db.query(`DELETE FROM public.ordenes_compra WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.proveedorIds) await db.query(`DELETE FROM public.proveedores WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.prospectoIds) await db.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [id]).catch(() => {});
        for (const jid of cleanup.chatJids) await db.query(`DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = $1`, [jid]).catch(() => {});
        for (const id of cleanup.chatIds) await db.query(`DELETE FROM public.crm_whatsapp_chats WHERE id = $1`, [id]).catch(() => {});
        for (const id of cleanup.bunkerClienteIds) {
            await db.query(`DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`, [id]).catch(() => {});
            await db.query(`DELETE FROM public.bunker_clientes WHERE id = $1`, [id]).catch(() => {});
        }
        for (const lid of cleanup.lomasSoftIds) {
            if (lid && /^\d+$/.test(String(lid))) {
                await db.query(`DELETE FROM public.clientes WHERE cliente_id = $1`, [Number(lid)]).catch(() => {});
            }
        }
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ Error en verificación omnicanal:', err.message);
    process.exit(1);
});
