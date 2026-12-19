#!/usr/bin/env node
/**
 * Saneamiento idempotente de leads web (`lamdaser.com`) mal clasificados en CRM WhatsApp.
 * --------------------------------------------------------------------------------------
 * Busca chats sin `bunker_cliente_id` y con `categoria_manual = false` que tengan mensajes
 * entrantes de plantillas web de `lamdaser.com` (nuevas o viejas) y que hayan quedado en
 * `PERSONAL`, `PROVEEDOR` o `modo_privacidad = 'OCULTO'`.
 *
 * Uso:
 *   node scripts/sanearProspectosWebCrm.js              (solo lectura / --dry-run)
 *   node scripts/sanearProspectosWebCrm.js --apply      (aplica UPDATEs idempotentes)
 */

require('dotenv').config();
const pool = require('../src/usuarios/pool');
const crmWhatsappDb = require('../src/services/crmWhatsappDbService');
const nodosCaptacionCrm = require('../src/services/nodosCaptacionCrmService');

async function main() {
    const aplicar = process.argv.includes('--apply');
    console.log('===================================================================');
    console.log(`🔎 SANEAMIENTO DE PROSPECTOS WEB CRM (${aplicar ? 'APLICAR CAMBIOS' : 'DRY-RUN / SOLO LECTURA'})`);
    console.log(`   Base destino: ${process.env.DB_NAME || '(sin definir)'} @ ${process.env.DB_HOST || 'localhost'}`);
    console.log('===================================================================');

    const res = await pool.query(`
        SELECT c.id,
               c.chat_id,
               c.telefono_normalizado,
               c.pushname_wa,
               c.contacto_nombre,
               c.categoria_contacto,
               c.modo_privacidad,
               c.esperando_respuesta,
               c.ultimo_mensaje_from_me,
               c.ultimo_mensaje_at,
               c.nodo_captacion_json,
               (
                   SELECT STRING_AGG(m.cuerpo, E'\n---\n' ORDER BY m.id ASC)
                   FROM public.crm_whatsapp_mensajes m
                   WHERE m.chat_id = c.chat_id
                     AND m.from_me = false
               ) AS cuerpos_entrantes
        FROM public.crm_whatsapp_chats c
        WHERE c.bunker_cliente_id IS NULL
          AND COALESCE(c.categoria_manual, false) = false
          AND EXISTS (
              SELECT 1
              FROM public.crm_whatsapp_mensajes m
              WHERE m.chat_id = c.chat_id
                AND m.from_me = false
                AND (
                    LOWER(COALESCE(m.cuerpo, '')) ~ '(vi su p.gina web|establecer contacto comercial|p.gina oficial|lamdaser\\.com|abastecimiento mayorista|compra minorista|consumo personal|pool de compras|compra conjunta|marca blanca|modelo de nodos)'
                )
          )
        ORDER BY c.ultimo_mensaje_at DESC NULLS LAST
    `);

    const candidatos = [];
    for (const ch of res.rows) {
        const textos = String(ch.cuerpos_entrantes || '');
        const esWeb = crmWhatsappDb.esMensajeConsultaWebLamda(textos);
        const esNodo = nodosCaptacionCrm.esTextoSenalNodosParaCategoria(textos, '');
        if (!esWeb && !esNodo) continue;

        const catDestino = esNodo ? 'PROSPECTO_NODO' : 'PROSPECTO';
        const modoDestino = 'ACTIVO';
        const esperandoDestino = ch.ultimo_mensaje_from_me ? Boolean(ch.esperando_respuesta) : true;

        const necesitaCambio =
            ch.categoria_contacto !== catDestino
            || ch.modo_privacidad !== modoDestino
            || (ch.modo_privacidad === 'OCULTO' && !ch.ultimo_mensaje_from_me && !ch.esperando_respuesta);

        if (!necesitaCambio) continue;

        candidatos.push({
            id: ch.id,
            chat_id: ch.chat_id,
            telefono: ch.telefono_normalizado,
            pushname: ch.pushname_wa || ch.contacto_nombre || '',
            antes: `${ch.categoria_contacto} / ${ch.modo_privacidad} / esp=${ch.esperando_respuesta}`,
            despues: `${catDestino} / ${modoDestino} / esp=${esperandoDestino}`,
            catDestino,
            modoDestino,
            esperandoDestino,
            esNodo,
            ultimo_mensaje_at: ch.ultimo_mensaje_at,
            nodo_captacion_json: ch.nodo_captacion_json
        });
    }

    if (candidatos.length === 0) {
        console.log('✅ No se encontraron leads web mal clasificados pendientes de saneamiento.');
        await pool.end();
        return;
    }

    console.table(candidatos.map((c) => ({
        id: c.id,
        telefono: c.telefono,
        pushname: c.pushname,
        antes: c.antes,
        despues: c.despues,
        ultimo_msg: c.ultimo_mensaje_at ? new Date(c.ultimo_mensaje_at).toISOString().slice(0, 16) : ''
    })));

    if (!aplicar) {
        console.log(`\nℹ️ Modo DRY-RUN: ${candidatos.length} chat(s) detectado(s). Ejecutá con --apply para actualizar.`);
        await pool.end();
        return;
    }

    let actualizados = 0;
    for (const c of candidatos) {
        const nodoJson = (c.nodo_captacion_json && typeof c.nodo_captacion_json === 'object')
            ? { ...c.nodo_captacion_json }
            : {};
        if (c.esNodo && !nodoJson.activo) {
            nodoJson.activo = true;
            nodoJson.origen = nodoJson.origen || 'auto_web_saneamiento';
            nodoJson.etapa = nodoJson.etapa || 'INVITACION_INICIAL';
            nodoJson.actualizado_en = new Date().toISOString();
        }
        await pool.query(`
            UPDATE public.crm_whatsapp_chats
            SET categoria_contacto = $2,
                modo_privacidad = $3,
                esperando_respuesta = $4,
                nodo_captacion_json = $5::jsonb,
                updated_at = NOW()
            WHERE id = $1
        `, [c.id, c.catDestino, c.modoDestino, c.esperandoDestino, JSON.stringify(nodoJson)]);
        actualizados++;
    }

    console.log(`✅ Saneamiento completado: ${actualizados} chat(s) reclasificado(s) a PROSPECTO/PROSPECTO_NODO ACTIVO.`);
    await pool.end();
}

main().catch((err) => {
    console.error('❌ Error en saneamiento de prospectos web:', err);
    process.exit(1);
});
