#!/usr/bin/env node
'use strict';

/**
 * Importación única, idempotente y 100% silenciosa de consultas web históricas
 * verificadas (17/12, 19/12 y pruebas del 20/12) hacia `public.web_consultas_contacto`.
 *
 * Garantías:
 * - NO envía WhatsApp, NO envía Meta OTP, NO envía emails SMTP.
 * - NO crea ni modifica filas en `public.crm_whatsapp_chats` ni `crm_whatsapp_mensajes`.
 * - Marca `estado_entrega_wa = 'HISTORICO'`, `estado_entrega_email = 'HISTORICO'`,
 *   `carpeta = 'RECIBIDOS'` y `despejado_pizarra = TRUE` (cero alertas retroactivas).
 * - `ON CONFLICT (codigo_consulta) DO NOTHING` (safe re-run).
 *
 * Uso:
 *   node scripts/importarConsultasWebHistoricas.js --dry-run   (default seguro)
 *   node scripts/importarConsultasWebHistoricas.js --apply
 *   node scripts/importarConsultasWebHistoricas.js --apply --solo-reales
 */

require('dotenv').config();
const defaultPool = require('../src/usuarios/pool');
const { asegurarEsquemaWebConsultas } = require('../src/logistica/services/webContactoPublicoService');

const REGISTROS_HISTORICOS = [
    {
        es_real: true,
        codigo_consulta: 'HIST-WA-29571',
        canal_preferido: 'whatsapp',
        perfil: 'mayorista',
        subgrupo_comercial: 'EMPRENDER_NODO',
        calificado_manual: true,
        calificado_por: 'Importación histórica',
        calificado_at: '2026-12-19T22:18:14.869Z',
        pagina_origen: '/',
        origen_cta: 'boton_web_historico',
        nombre: 'Karina (Barrio Jardín)',
        telefono_raw: '+54 9 221 536-6544',
        telefono_canonico: '5492215366544',
        email: null,
        mensaje: 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.\n\n[Seguimiento 19/12 19:18]: Hola buenas tardes , estoy armando un emprendimiento para reparto a domicilio y me interesa saber lista de precios y como trabajan ustedes?!!',
        crm_registrado: true,
        crm_categoria: 'PROSPECTO_NODO',
        estado_gestion: 'SEGUIMIENTO',
        carpeta: 'RECIBIDOS',
        destacado: true,
        leido: true,
        despejado_pizarra: true,
        notas_internas: 'Importado de crm_whatsapp_mensajes #29571/#29580 (chat 73237). Zona Barrio Jardín, La Plata. Se le preparó PDF de Tienda Online propia.',
        otp_verificado_at: null,
        created_at: '2026-12-19T18:57:56.039Z'
    },
    {
        es_real: true,
        codigo_consulta: 'HIST-WA-29212',
        canal_preferido: 'whatsapp',
        perfil: 'mayorista',
        subgrupo_comercial: 'MAYORISTA_B2B',
        calificado_manual: false,
        calificado_por: null,
        calificado_at: null,
        pagina_origen: '/',
        origen_cta: 'boton_web_historico',
        nombre: '.Lucas Gorchs',
        telefono_raw: '+54 9 221 661-3635',
        telefono_canonico: '5492216613635',
        email: null,
        mensaje: 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.',
        crm_registrado: true,
        crm_categoria: 'PROSPECTO',
        estado_gestion: 'PENDIENTE',
        carpeta: 'RECIBIDOS',
        destacado: false,
        leido: false, // Sin respuesta aún
        despejado_pizarra: true,
        notas_internas: 'Importado de crm_whatsapp_mensajes #29212 (chat 70773). Consulta web del 17/12 01:48 AR aún sin respuesta.',
        otp_verificado_at: null,
        created_at: '2026-12-17T04:48:27.800Z'
    },
    {
        es_real: false,
        codigo_consulta: 'WEB-20261220-E261',
        canal_preferido: 'whatsapp',
        perfil: 'mayorista',
        subgrupo_comercial: 'MAYORISTA_B2B',
        calificado_manual: false,
        calificado_por: null,
        calificado_at: null,
        pagina_origen: '/',
        origen_cta: 'footer_email',
        nombre: 'Martín Serrano',
        telefono_raw: '+54 9 221 661-5746',
        telefono_canonico: '5492216615746',
        email: null,
        mensaje: 'que onda',
        crm_registrado: true,
        crm_categoria: 'CLIENTE_BUNKER',
        estado_gestion: 'PENDIENTE',
        carpeta: 'RECIBIDOS',
        destacado: false,
        leido: true,
        despejado_pizarra: true,
        notas_internas: 'Registro histórico de prueba interna (20/12 11:48 AR). Recuperado de crm_whatsapp_mensajes #29632/#29633.',
        otp_verificado_at: null,
        created_at: '2026-12-20T14:48:23.169Z'
    },
    {
        es_real: false,
        codigo_consulta: 'WEB-20261220-BBE8',
        canal_preferido: 'whatsapp',
        perfil: 'emprender',
        subgrupo_comercial: 'EMPRENDER_NODO',
        calificado_manual: false,
        calificado_por: null,
        calificado_at: null,
        pagina_origen: '/emprender',
        origen_cta: 'hero_emprender',
        nombre: 'Roberto',
        telefono_raw: '+54 9 221 259-6324',
        telefono_canonico: '5492212596324',
        email: null,
        mensaje: 'hola que tal que onda?',
        // Número ficticio: solo en web_consultas_contacto, jamás recrear chat en crm_whatsapp_chats
        crm_registrado: false,
        crm_categoria: null,
        estado_gestion: 'PENDIENTE',
        carpeta: 'RECIBIDOS',
        destacado: false,
        leido: true,
        despejado_pizarra: true,
        notas_internas: 'Registro histórico de prueba interna (20/12 11:51 AR). Recuperado de crm_whatsapp_mensajes #29635. Número ficticio: sin chat CRM.',
        otp_verificado_at: null,
        created_at: '2026-12-20T14:51:56.839Z'
    },
    {
        es_real: false,
        codigo_consulta: 'WEB-20261220-9AE2',
        canal_preferido: 'whatsapp',
        perfil: 'emprender',
        subgrupo_comercial: 'EMPRENDER_NODO',
        calificado_manual: false,
        calificado_por: null,
        calificado_at: null,
        pagina_origen: '/emprender',
        origen_cta: 'hero_emprender',
        nombre: 'Ana Garcia',
        telefono_raw: '+54 9 221 661-5746',
        telefono_canonico: '5492216615746',
        email: null,
        mensaje: 'Quiero ser tienda Tipo Nodo Que tengo que hacer?',
        crm_registrado: true,
        crm_categoria: 'CLIENTE_BUNKER',
        estado_gestion: 'PENDIENTE',
        carpeta: 'RECIBIDOS',
        destacado: false,
        leido: true,
        despejado_pizarra: true,
        notas_internas: 'Registro histórico de prueba OTP Meta real (20/12 13:17 AR). Recuperado de crm_whatsapp_mensajes #29646 y telemetría #10349.',
        otp_verificado_at: '2026-12-20T16:17:30.843Z',
        created_at: '2026-12-20T16:17:31.794Z'
    }
];

async function ejecutarImportacionHistorica({ dbPool = defaultPool, apply = false, soloReales = false } = {}) {
    await asegurarEsquemaWebConsultas(dbPool);

    const seleccion = soloReales
        ? REGISTROS_HISTORICOS.filter((r) => r.es_real)
        : REGISTROS_HISTORICOS;

    let insertados = 0;
    let existentes = 0;
    const detalle = [];

    for (const r of seleccion) {
        if (!apply) {
            const chk = await dbPool.query(
                `SELECT id FROM public.web_consultas_contacto WHERE codigo_consulta = $1 LIMIT 1`,
                [r.codigo_consulta]
            );
            const existe = chk.rowCount > 0;
            if (existe) existentes += 1;
            else insertados += 1;
            detalle.push({ codigo: r.codigo_consulta, nombre: r.nombre, subgrupo: r.subgrupo_comercial, accion: existe ? 'YA_EXISTE' : 'A_INSERTAR' });
            continue;
        }

        const ins = await dbPool.query(
            `INSERT INTO public.web_consultas_contacto (
                codigo_consulta, canal_preferido, perfil, subgrupo_comercial,
                calificado_manual, calificado_por, calificado_at,
                pagina_origen, origen_cta, nombre, telefono_raw, telefono_canonico, email,
                mensaje, crm_registrado, crm_categoria,
                estado_verificacion, estado_entrega_wa, estado_entrega_email,
                estado_gestion, carpeta, destacado, leido, despejado_pizarra,
                notas_internas, otp_verificado_at, created_at
            ) VALUES (
                $1::text, $2::text, $3::text, $4::text,
                $5::boolean, $6::text, $7::timestamptz,
                $8::text, $9::text, $10::text, $11::text, $12::text, $13::text,
                $14::text, $15::boolean, $16::text,
                'VERIFICADO', 'HISTORICO', 'HISTORICO',
                $17::text, $18::text, $19::boolean, $20::boolean, $21::boolean,
                $22::text, $23::timestamptz, $24::timestamptz
            )
            ON CONFLICT (codigo_consulta) DO NOTHING
            RETURNING id`,
            [
                r.codigo_consulta,
                r.canal_preferido,
                r.perfil,
                r.subgrupo_comercial,
                r.calificado_manual,
                r.calificado_por,
                r.calificado_at,
                r.pagina_origen,
                r.origen_cta,
                r.nombre,
                r.telefono_raw,
                r.telefono_canonico,
                r.email,
                r.mensaje,
                r.crm_registrado,
                r.crm_categoria,
                r.estado_gestion,
                r.carpeta,
                r.destacado,
                r.leido,
                r.despejado_pizarra,
                r.notas_internas,
                r.otp_verificado_at,
                r.created_at
            ]
        );
        if (ins.rowCount > 0) {
            insertados += 1;
            detalle.push({ codigo: r.codigo_consulta, id: ins.rows[0].id, nombre: r.nombre, subgrupo: r.subgrupo_comercial, accion: 'INSERTADO' });
        } else {
            existentes += 1;
            detalle.push({ codigo: r.codigo_consulta, nombre: r.nombre, subgrupo: r.subgrupo_comercial, accion: 'YA_EXISTE' });
        }
    }

    return {
        modo: apply ? 'APPLY' : 'DRY_RUN',
        base: process.env.DB_NAME || 'desconocida',
        solo_reales: Boolean(soloReales),
        total: seleccion.length,
        insertados,
        existentes,
        detalle
    };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const soloReales = args.includes('--solo-reales');

    ejecutarImportacionHistorica({ dbPool: defaultPool, apply, soloReales })
        .then((res) => {
            console.log(`\n📦 Importación histórica de Consultas Web (${res.modo} · DB=${res.base})`);
            console.log(`   Total evaluados: ${res.total} | ${apply ? 'Insertados' : 'A insertar'}: ${res.insertados} | Ya existentes: ${res.existentes}`);
            res.detalle.forEach((d) => {
                console.log(`   - [${d.accion}] ${d.codigo} · ${d.nombre} · ${d.subgrupo}${d.id ? ` (id=${d.id})` : ''}`);
            });
            return defaultPool.end();
        })
        .then(() => process.exit(0))
        .catch(async (err) => {
            console.error('❌ Error en importación histórica:', err);
            await defaultPool.end().catch(() => {});
            process.exit(1);
        });
}

module.exports = {
    REGISTROS_HISTORICOS,
    ejecutarImportacionHistorica
};
