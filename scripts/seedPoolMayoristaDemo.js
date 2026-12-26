#!/usr/bin/env node
'use strict';

/**
 * Seed idempotente de demostración V2 en Laboratorio (etiquetas_pruebas)
 * para Pool Mayorista B2B ("Cartelera de Salidas Confirmadas"):
 *  - Productor 1: JAHN S.A.S. / Helnut's (Entre Ríos) — NIVEL_2_INMEDIATO (3 viajes: Activa, Previa Flete, Depósito con Sobrante)
 *  - Productor 2: Finca del Valle S.R.L. (San Juan) — NIVEL_1_CONTRA_GUIA (Pasas Flame en espera de guía de transporte)
 *
 * Uso:
 *   node scripts/seedPoolMayoristaDemo.js
 *   node scripts/seedPoolMayoristaDemo.js --reset
 */

require('dotenv').config();
const os = require('os');
const sharp = require('sharp');
const { pool } = require('../src/logistica/config/database');

const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { guardarArchivoPool, guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const { crearTokenAcceso } = require('../src/logistica/services/poolAuthService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolModo = require('../src/logistica/services/poolModoService');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');

const COD_PECAN_ACTIVA = 'POOL-2026-PECAN-01';
const COD_RETAIL_FLETE = 'POOL-2026-RETAIL-02';
const COD_DEPOSITO_SOB = 'POOL-2026-SOB-03';
const COD_PASAS_NIVEL1 = 'POOL-2026-PASAS-04';
const CODIGOS_DEMO = [COD_PECAN_ACTIVA, COD_RETAIL_FLETE, COD_DEPOSITO_SOB, COD_PASAS_NIVEL1, 'POOL-2026-PECAN-SIM', 'POOL-2026-PECAN-LOG'];

function detectarIpLanYTailscale() {
    const nets = os.networkInterfaces();
    let lan = null;
    let tailscale = null;
    for (const [iface, addrs] of Object.entries(nets || {})) {
        for (const a of (addrs || [])) {
            if (a.family !== 'IPv4' || a.internal) continue;
            if (a.address.startsWith('100.') || /tailscale/i.test(iface)) {
                tailscale = tailscale || a.address;
            } else if (a.address.startsWith('192.168.') || a.address.startsWith('10.')) {
                lan = lan || a.address;
            }
        }
    }
    return { lan, tailscale };
}

function validarEntornoLaboratorioEstricto() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas' && flagLab !== 'true' && flagLab !== '1') {
        console.error('❌ BLOQUEADO: Este script solo puede ejecutarse en Modo Laboratorio (etiquetas_pruebas).');
        process.exit(1);
    }
}

async function generarImagenDemoLoteBuffer(tipo = 'pecan') {
    const isPasas = tipo === 'pasas';
    const c1 = isPasas ? '#2e1042' : '#4a2511';
    const c2 = isPasas ? '#581c87' : '#78350f';
    const accent = isPasas ? '#c084fc' : '#f59e0b';
    const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="960" height="480" viewBox="0 0 960 480">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${c1}"/>
          <stop offset="55%" stop-color="${c2}"/>
          <stop offset="100%" stop-color="#0f172a"/>
        </linearGradient>
        <radialGradient id="glow" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="${accent}" stop-opacity="0.32"/>
          <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="960" height="480" fill="url(#bg)"/>
      <circle cx="480" cy="240" r="240" fill="url(#glow)"/>
      <g opacity="0.24" stroke="${accent}" stroke-width="2" fill="none">
        <circle cx="480" cy="240" r="140"/>
        <circle cx="480" cy="240" r="195" stroke-dasharray="10 10"/>
      </g>
      <g transform="translate(480 240)">
        ${isPasas ? `
          <circle cx="-38" cy="-34" r="34" fill="#6b21a8" stroke="#d8b4fe" stroke-width="2"/>
          <circle cx="28" cy="-30" r="34" fill="#581c87" stroke="#d8b4fe" stroke-width="2"/>
          <circle cx="-6" cy="22" r="36" fill="#7e22ce" stroke="#d8b4fe" stroke-width="2"/>
          <circle cx="44" cy="30" r="32" fill="#4c1d95" stroke="#d8b4fe" stroke-width="2"/>
          <circle cx="-48" cy="34" r="30" fill="#5b21b6" stroke="#d8b4fe" stroke-width="2"/>
        ` : `
          <ellipse cx="-26" cy="0" rx="44" ry="74" transform="rotate(-14 -26 0)" fill="#92400e" stroke="#fcd34d" stroke-width="2.5"/>
          <ellipse cx="26" cy="0" rx="44" ry="74" transform="rotate(14 26 0)" fill="#b45309" stroke="#fcd34d" stroke-width="2.5"/>
          <path d="M-26,-52 C-14,-20 -14,20 -26,52 M26,-52 C14,-20 14,20 26,52" stroke="#fde68a" stroke-width="3" fill="none" stroke-linecap="round"/>
        `}
      </g>
    </svg>`;
    return sharp(Buffer.from(svg)).webp({ quality: 88 }).toBuffer();
}

function generarWavSilencioDemoBuffer(duracionSeg = 1) {
    const sampleRate = 8000;
    const numSamples = sampleRate * duracionSeg;
    const dataSize = numSamples;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate, 28);
    buf.writeUInt16LE(1, 32);
    buf.writeUInt16LE(8, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    for (let i = 0; i < dataSize; i++) {
        buf[44 + i] = Math.round(128 + 20 * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
    }
    return buf;
}

async function run() {
    validarEntornoLaboratorioEstricto();
    const isReset = process.argv.includes('--reset');
    const conLotesHelnuts = process.argv.includes('--con-lotes-helnuts');
    const client = await pool.connect();

    try {
        const dbCheck = await client.query(`SELECT current_database() AS db`);
        if (dbCheck.rows[0]?.db !== 'etiquetas_pruebas') {
            throw new Error(`Base inesperada: ${dbCheck.rows[0]?.db}. Abortando.`);
        }

        await asegurarEsquemaPoolMayorista(client, { force: true });

        if (!isReset) {
            const exists = await client.query(`SELECT id FROM public.pool_campanas WHERE codigo = $1 LIMIT 1`, [COD_PASAS_NIVEL1]);
            if (exists.rowCount > 0) {
                console.log(`ℹ️ Escenario Pool V2 ya cargado en etiquetas_pruebas. Usá --reset para regenerar.`);
                return;
            }
        }

        if (isReset) {
            await client.query('BEGIN');
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            const oldCamps = await client.query(
                `SELECT id FROM public.pool_campanas
                 WHERE codigo = ANY($1::text[])
                    OR codigo LIKE 'POOL-V2TEST-%'
                    OR codigo LIKE 'POOL-OLA1TEST-%'
                    OR productor_id IN (SELECT id FROM public.pool_productores WHERE codigo = 'PROD-HELNUTS')`,
                [CODIGOS_DEMO]
            );
            const oldIds = oldCamps.rows.map(r => Number(r.id));
            if (oldIds.length > 0) {
                const liqFacts = await client.query(
                    `SELECT factura_lamda_id FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[]) AND factura_lamda_id IS NOT NULL`,
                    [oldIds]
                );
                const factIds = liqFacts.rows.map(r => Number(r.factura_lamda_id)).filter(Boolean);
                await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_remanente_derivaciones WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_consulta_respuestas WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_consultas WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_prospecto_otp WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                if (factIds.length > 0) {
                    await client.query(`DELETE FROM public.factura_factura_items WHERE factura_id = ANY($1::bigint[])`, [factIds]);
                    await client.query(`DELETE FROM public.factura_facturas WHERE id = ANY($1::bigint[]) AND estado = 'BORRADOR'`, [factIds]);
                }
                await client.query(`DELETE FROM public.pool_vistas_campana WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [oldIds]);
                await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [oldIds]);
            }
            await client.query(`DELETE FROM public.pool_tokens_acceso WHERE rol = 'PRODUCTOR_PORTAL'`);
            await client.query(`DELETE FROM public.pool_archivos WHERE campana_id IS NULL AND productor_id IS NOT NULL AND nombre_original IN ('planta-helnuts-demo.webp')`);
            await client.query(`DELETE FROM public.bunker_prospectos WHERE origen_contacto = 'POOL_MAYORISTA'`);

            // Barrido limpio de productores sintéticos residuales dejados por suites E2E
            const testProdsRes = await client.query(
                `SELECT id FROM public.pool_productores
                 WHERE COALESCE(es_prueba_automatizada, FALSE) = TRUE
                    OR UPPER(COALESCE(codigo, '')) ~ '^(P-OLA2-|PROD-V2TEST-|PROD-O3-|PROD-ESP-|PROD-OLA1TEST|PROD-OLA4-|TEST-)'`
            );
            const testProdIds = testProdsRes.rows.map(r => Number(r.id));
            if (testProdIds.length > 0) {
                const testCampsRes = await client.query(`SELECT id FROM public.pool_campanas WHERE productor_id = ANY($1::bigint[])`, [testProdIds]);
                const testCampIds = testCampsRes.rows.map(r => Number(r.id));
                const testCompsRes = await client.query(`SELECT id FROM public.pool_flete_compulsas WHERE productor_id = ANY($1::bigint[])`, [testProdIds]);
                const testCompIds = testCompsRes.rows.map(r => Number(r.id));
                if (testCampIds.length > 0) {
                    await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_remanente_derivaciones WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_consulta_respuestas WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_consultas WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_orden_pagos WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_cajas_rotulos WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_ordenes WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_envios_troncales WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`UPDATE public.pool_campanas SET cotizacion_flete_aprobada_id = NULL, compulsa_flete_activa_id = NULL WHERE id = ANY($1::bigint[])`, [testCampIds]);
                }
                if (testCompIds.length > 0) {
                    await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE compulsa_id = ANY($1::bigint[])`, [testCompIds]);
                    await client.query(`DELETE FROM public.pool_tokens_acceso WHERE compulsa_id = ANY($1::bigint[])`, [testCompIds]);
                    await client.query(`UPDATE public.pool_flete_compulsas SET cotizacion_tramo1_id = NULL, cotizacion_tramo2_id = NULL WHERE id = ANY($1::bigint[])`, [testCompIds]);
                    await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE compulsa_id = ANY($1::bigint[])`, [testCompIds]);
                    await client.query(`DELETE FROM public.pool_flete_compulsas WHERE id = ANY($1::bigint[])`, [testCompIds]);
                }
                if (testCampIds.length > 0) {
                    await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [testCampIds]);
                    await client.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [testCampIds]);
                }
                await client.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = ANY($1::bigint[])`, [testProdIds]);
                await client.query(`DELETE FROM public.pool_archivos WHERE productor_id = ANY($1::bigint[])`, [testProdIds]);
                await client.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [testProdIds]);
            }
            await client.query('COMMIT');
        }

        // 1. Productores con Acuerdo Marco V2
        const helnuts = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-HELNUTS',
            razon_social: 'JAHN S.A.S.',
            nombre_marca: "Helnut's Pecan",
            cuit: '30716984520',
            condicion_iva: 'Responsable Inscripto',
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            direccion_planta: 'Urquiza 2892, Gualeguaychú',
            contacto_nombre: 'Bruno Jahn',
            telefono_whatsapp: '5493446000001',
            email: 'bruno@helnuts.demo.ar',
            banco_nombre: 'Banco de Entre Ríos',
            cbu: '3860001003000012345678',
            alias_bancario: 'HELNUTS.JAHN.PECAN',
            titular_cuenta: 'JAHN S.A.S.',
            planta_lat: -33.0094,
            planta_lng: -58.5172,
            planta_referencia_acceso: "Planta Peladora Helnut's · Acceso camión chasis/acoplado con autoelevador",
            planta_horario_retiro_default: 'Lunes a Viernes de 07:30 a 15:30 hs'
        });
        await PoolV2.actualizarAcuerdoMarcoProductor(client, helnuts.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 5000,
            cupo_max_cajas_por_viaje: 300,
            porcentaje_sena_default: 50
        });
        await PoolOla1.actualizarVidrieraProductor(client, helnuts.id, {
            descripcion_institucional: "Planta peladora y seleccionadora de nuez pecán en Gualeguaychú, Entre Ríos. Venta directa del productor a comercios B2B de La Plata con recepción y garantía operativa de LAMDA.",
            planta_proceso_resumen: "Secado controlado, pelado y calibrado mecánico, selección manual de mitades mariposa y envasado al vacío en bolsas de 5 kg dentro de cajas lisas de 10 kg.",
            rne_numero: '08-004125',
            rnpa_resumen: '08-039811 (Mariposa) · 08-039812 (Partida)',
            certificaciones_badges: ['Sin TACC', 'RNE Vigente', 'Envasado al Vacío', 'Cosecha 2026'],
            sitio_web_instagram: '@helnuts.pecan',
            anos_trayectoria: 11
        });

        const finca = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-FINCA-VALLE',
            razon_social: 'FINCA DEL VALLE SAN JUAN S.R.L.',
            nombre_marca: 'Finca del Valle',
            cuit: '30711223349',
            condicion_iva: 'Responsable Inscripto',
            provincia: 'San Juan',
            localidad: 'Pocito',
            direccion_planta: 'Ruta 40 Km 18, Pocito, San Juan',
            contacto_nombre: 'Laura Gómez',
            telefono_whatsapp: '5492640000011',
            email: 'ventas@fincadelvalle.demo.ar',
            banco_nombre: 'Banco San Juan',
            cbu: '0450001003000099887766',
            alias_bancario: 'FINCA.VALLE.UVAS',
            titular_cuenta: 'FINCA DEL VALLE SAN JUAN S.R.L.'
        });
        await PoolV2.actualizarAcuerdoMarcoProductor(client, finca.id, {
            nivel_confianza_cobro: 'NIVEL_1_CONTRA_GUIA',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 0,
            cupo_max_cajas_por_viaje: 400,
            porcentaje_sena_default: 30
        });

        const tokPortalHelnuts = await crearTokenAcceso(client, {
            rol: 'PRODUCTOR_PORTAL',
            productorId: helnuts.id,
            destinatarioLabel: "Helnut's Pecan",
            destinatarioContacto: helnuts.telefono_whatsapp,
            permisos: ['PORTAL_PRODUCTOR_V2'],
            expiresDays: 180,
            rawTokenOverride: 'demo_helnuts_portal_v2_2026'
        });

        const tokPortalFinca = await crearTokenAcceso(client, {
            rol: 'PRODUCTOR_PORTAL',
            productorId: finca.id,
            destinatarioLabel: 'Finca del Valle',
            destinatarioContacto: finca.telefono_whatsapp,
            permisos: ['PORTAL_PRODUCTOR_V2'],
            expiresDays: 180,
            rawTokenOverride: 'demo_fincavalle_portal_v2_2026'
        });

        // 2. Transportistas (Ola 5: preserva padrón público real de Gualeguaychú sin pisar con .demo.ar ni teléfonos falsos)
        const asegurarTranspReal = async (nombreNorm, fields) => {
            const found = await client.query(
                `SELECT * FROM public.pool_transportistas
                 WHERE COALESCE(es_prueba_automatizada, FALSE) = FALSE
                   AND (nombre_normalizado = $1 OR LOWER(nombre_comercial) LIKE $2)
                 ORDER BY id ASC LIMIT 1`,
                [nombreNorm, `%${nombreNorm}%`]
            );
            if (found.rowCount > 0) return found.rows[0];
            const ins = await client.query(
                `INSERT INTO public.pool_transportistas (
                    razon_social, nombre_comercial, nombre_normalizado, corredor_codigo,
                    provincias_origen, localidades_origen, rol_ruta,
                    opera_retiro_planta_origen, opera_cabecera_intermedia, direccion_cabecera_intermedia,
                    llega_puerta_la_plata, deposito_origen_direccion, telefono_fijo_comercial,
                    telefono_whatsapp, email, sitio_web, fuente_publica_url, horario_publico,
                    frecuencia_habitual_texto, zonas_cobertura, origen_dato, calificacion_base_operativa, activo
                ) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,TRUE)
                RETURNING *`,
                [
                    fields.razon_social, fields.nombre_comercial, nombreNorm, fields.corredor_codigo,
                    JSON.stringify(fields.provincias_origen || []), JSON.stringify(fields.localidades_origen || []),
                    fields.rol_ruta || 'POR_CONFIRMAR', Boolean(fields.opera_retiro_planta_origen),
                    Boolean(fields.opera_cabecera_intermedia), fields.direccion_cabecera_intermedia || null,
                    Boolean(fields.llega_puerta_la_plata), fields.deposito_origen_direccion || null,
                    fields.telefono_fijo_comercial || null, fields.telefono_whatsapp || null,
                    fields.email || null, fields.sitio_web || null, fields.fuente_publica_url || fields.sitio_web || null,
                    fields.horario_publico || null, fields.frecuencia_habitual_texto || null,
                    fields.zonas_cobertura || null, fields.origen_dato || 'CURADO_PUBLICO',
                    fields.calificacion_base_operativa || 4.5
                ]
            );
            return ins.rows[0];
        };

        const mostto = await asegurarTranspReal('mostto', {
            razon_social: 'Central de Cargas Mostto Hijos S.R.L.',
            nombre_comercial: 'MOSTTO Logística y Transporte',
            corredor_codigo: 'LITORAL_ENTRE_RIOS',
            provincias_origen: ['Entre Ríos'],
            localidades_origen: ['Gualeguaychú', 'Concepción del Uruguay', 'Paraná'],
            rol_ruta: 'DIRECTO_A_LA_PLATA',
            opera_retiro_planta_origen: true,
            opera_cabecera_intermedia: true,
            direccion_cabecera_intermedia: 'Centro Operativo CABA / GBA',
            llega_puerta_la_plata: true,
            deposito_origen_direccion: 'Parque Industrial Gualeguaychú (RN 14 Km 56, Parc. 10) y Bvd. Montana 1269',
            telefono_fijo_comercial: '03446-427444 / 03446-423909',
            telefono_whatsapp: null,
            email: 'mosttogchu@transportemostto.com.ar',
            sitio_web: 'https://mostto.ar',
            horario_publico: 'Lun a Vie 08:00 a 12:00 y 16:00 a 20:00 hs',
            frecuencia_habitual_texto: 'Salidas diarias Entre Ríos ↔ CABA / GBA',
            zonas_cobertura: 'Gualeguaychú / Entre Ríos ↔ CABA / GBA / La Plata',
            calificacion_base_operativa: 4.6
        });
        await asegurarTranspReal('bogdan', {
            razon_social: 'Transportes Bogdan S.R.L.',
            nombre_comercial: 'Transportes Bogdan (La Cordial)',
            corredor_codigo: 'LITORAL_ENTRE_RIOS',
            provincias_origen: ['Entre Ríos'],
            localidades_origen: ['Gualeguaychú', 'Gualeguay'],
            rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
            opera_retiro_planta_origen: true,
            opera_cabecera_intermedia: true,
            direccion_cabecera_intermedia: 'CTC Villa Soldati (Pergamino 3751, Nave B, Mód. 43, CABA)',
            llega_puerta_la_plata: false,
            deposito_origen_direccion: 'Bvd. Montana 1120, Gualeguaychú',
            telefono_fijo_comercial: '03446-541270 / Central 03444-425847',
            telefono_whatsapp: '5493444502244',
            sitio_web: 'https://transportesbogdan.com.ar',
            horario_publico: 'Gualeguaychú: Lun-Vie 08-12 y 16-19 hs · CTC Soldati: Lun-Vie 08-16 hs',
            frecuencia_habitual_texto: 'Diaria Gualeguaychú → CTC Villa Soldati (CABA)',
            zonas_cobertura: 'Gualeguaychú / Gualeguay ↔ CTC Villa Soldati (CABA)',
            calificacion_base_operativa: 4.5
        });
        await asegurarTranspReal('cruzdelsur', {
            razon_social: 'Transportes Cruz del Sur S.A.',
            nombre_comercial: 'Transportes Cruz del Sur (Suc. Gualeguaychú)',
            corredor_codigo: 'NACIONAL',
            provincias_origen: ['Entre Ríos', 'Mendoza', 'San Juan', 'Córdoba', 'Río Negro', 'Neuquén'],
            localidades_origen: ['Gualeguaychú'],
            rol_ruta: 'MULTIRUTA_NACIONAL',
            opera_retiro_planta_origen: true,
            opera_cabecera_intermedia: true,
            direccion_cabecera_intermedia: 'Centro Operativo Buenos Aires',
            llega_puerta_la_plata: true,
            deposito_origen_direccion: 'Bvd. Jurado 458, Gualeguaychú',
            sitio_web: 'https://www.cruzdelsur.com',
            frecuencia_habitual_texto: 'Cargas generales y pallets a Buenos Aires y La Plata',
            zonas_cobertura: 'Red Nacional · Suc. Gualeguaychú ↔ Buenos Aires / La Plata',
            calificacion_base_operativa: 4.55
        });
        await asegurarTranspReal('lm', {
            razon_social: 'Expreso LM Logística',
            nombre_comercial: 'Expreso LM',
            corredor_codigo: 'LITORAL_ENTRE_RIOS',
            provincias_origen: ['Entre Ríos'],
            localidades_origen: ['Gualeguaychú'],
            rol_ruta: 'TRONCAL_HASTA_CABECERA_CABA',
            opera_retiro_planta_origen: true,
            opera_cabecera_intermedia: true,
            direccion_cabecera_intermedia: 'Cabecera CABA',
            llega_puerta_la_plata: false,
            deposito_origen_direccion: 'Gral. Artigas y Lisandro de la Torre, Gualeguaychú',
            sitio_web: 'https://expresolm.com.ar',
            frecuencia_habitual_texto: 'Cargas generales y pesadas Entre Ríos ↔ Buenos Aires',
            zonas_cobertura: 'Gualeguaychú / Entre Ríos ↔ Cabecera CABA',
            calificacion_base_operativa: 4.4
        });
        const andes = await asegurarTranspReal('cuyosur', {
            razon_social: 'Expreso Cuyo Sur S.A.',
            nombre_comercial: 'Expreso Cuyo Sur',
            corredor_codigo: 'CUYO',
            provincias_origen: ['San Juan', 'Mendoza'],
            localidades_origen: ['Pocito', 'San Juan', 'Mendoza'],
            rol_ruta: 'DIRECTO_A_LA_PLATA',
            opera_retiro_planta_origen: true,
            llega_puerta_la_plata: true,
            zonas_cobertura: 'San Juan / Mendoza ↔ La Plata',
            origen_dato: 'MANUAL_LAMDA',
            calificacion_base_operativa: 4.5
        });
        // Limpiar eventuales transportistas sintéticos de pruebas E2E
        await client.query(`DELETE FROM public.pool_transportistas WHERE COALESCE(es_prueba_automatizada, FALSE) = TRUE AND id NOT IN (SELECT transportista_id FROM public.pool_flete_cotizaciones WHERE transportista_id IS NOT NULL) AND id NOT IN (SELECT transportista_id FROM public.pool_envios_troncales WHERE transportista_id IS NOT NULL) AND id NOT IN (SELECT transportista_id FROM public.pool_flete_tramos WHERE transportista_id IS NOT NULL)`);

        // Clientes B2B reales de etiquetas_pruebas
        const cliRows = await client.query(
            `SELECT bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva,
                    bc.whatsapp_facturas, bc.email_portal, bc.email_facturas,
                    d.id AS dom_id, d.direccion, d.localidad, d.latitud, d.longitud
             FROM public.bunker_clientes bc
             LEFT JOIN LATERAL (
                 SELECT id, direccion, localidad, latitud, longitud
                 FROM public.clientes_domicilios
                 WHERE bunker_cliente_id = bc.id AND COALESCE(activo, TRUE) = TRUE
                 ORDER BY es_predeterminado DESC, id ASC LIMIT 1
             ) d ON TRUE
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(bc.cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
             ORDER BY bc.id ASC
             LIMIT 3`
        );
        const cli1 = cliRows.rows[0] || null;
        const cli2 = cliRows.rows[1] || cli1;

        const fotoPecan = await generarImagenDemoLoteBuffer('pecan');
        const fotoPasas = await generarImagenDemoLoteBuffer('pasas');
        const wavAudio = generarWavSilencioDemoBuffer(1);

        // Foto institucional persistente en Vidriera de Helnut's
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: fotoPecan,
            nombreOriginal: 'planta-helnuts-demo.webp',
            categoria: 'FOTO_PLANTA_PRODUCTOR',
            productorId: helnuts.id,
            campanaId: null,
            actorTipo: 'PRODUCTOR',
            actorLabel: "Helnut's"
        });

        // También asegurar limpieza de eventuales compulsas sin campaña de Helnut's en --reset
        if (isReset) {
            await client.query(`BEGIN`);
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            const cIdsR = await client.query(`SELECT id FROM public.pool_flete_compulsas WHERE productor_id = $1`, [helnuts.id]);
            const cIds = cIdsR.rows.map(r => Number(r.id));
            if (cIds.length > 0) {
                await client.query(`DELETE FROM public.pool_eventos_auditoria WHERE compulsa_id = ANY($1::bigint[])`, [cIds]);
                await client.query(`DELETE FROM public.pool_tokens_acceso WHERE compulsa_id = ANY($1::bigint[])`, [cIds]);
                await client.query(`DELETE FROM public.pool_flete_cotizaciones WHERE compulsa_id = ANY($1::bigint[])`, [cIds]);
                await client.query(`DELETE FROM public.pool_flete_compulsas WHERE id = ANY($1::bigint[])`, [cIds]);
            }
            await client.query(`COMMIT`);
        }

        let pub1 = null;
        let camp1 = null;
        let camp2 = null;
        let camp3 = null;
        let solMosttoRetail = null;
        let tokInvPecan = null;

        if (conLotesHelnuts) {
        // ====================================================================
        // VIAJE 1: Helnut's Pecán Mariposa 10 kg — Lote Piloto Realista Ola 1
        // ====================================================================
        camp1 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Nuez Pecán Pelada Mariposa (Mitades) — Piloto Helnut's",
            producto_nombre: 'Nuez Pecán Pelada Mariposa (Mitades)',
            calibre_categoria: 'Mitades enteras · Cosecha 2026',
            tipo_envase: 'Caja lisa 10 kg (2 × 5 kg al vacío)',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            fecha_salida_comprometida: new Date(Date.now() + 4 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 6 * 86400000),
            fecha_limite_pago_anticipado: new Date(Date.now() + 3 * 86400000),
            porcentaje_sena: 50,
            alicuota_iva_producto: 10.5,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO'
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp1.id, COD_PECAN_ACTIVA, 'helnuts-nuez-pecan-mariposa']);

        await guardarPngOWeBpBufferEnPool({ db: client, buffer: fotoPecan, nombreOriginal: 'pecan-mariposa.webp', categoria: 'FOTO_LOTE', campanaId: camp1.id, actorTipo: 'PRODUCTOR', actorLabel: "Helnut's" });
        const audioIntro = await guardarArchivoPool({ db: client, file: { buffer: wavAudio, originalname: 'presentacion-bruno-cosecha.wav', mimetype: 'audio/wav' }, categoria: 'AUDIO_PRODUCTOR', campanaId: camp1.id, actorTipo: 'PRODUCTOR', actorLabel: 'Bruno Jahn', duracionSegundos: 1 });

        await PoolOla1.guardarTramosFleteCampana(client, camp1.id, [
            {
                orden_tramo: 1,
                nombre_tramo: 'Gualeguaychú → Cabecera Villa Soldati (CABA)',
                modalidad_operativa: 'EXPRESO_TERCERO',
                transportista_id: mostto.id,
                nombre_transporte: mostto.nombre_comercial,
                origen_texto: 'Urquiza 2892, Gualeguaychú, Entre Ríos',
                destino_texto: 'Villa Soldati, CABA',
                contratante_pagador: 'PRODUCTOR',
                monto_neto: 58000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 4000
            },
            {
                orden_tramo: 2,
                nombre_tramo: 'Cabecera CABA → Depósito LAMDA La Plata',
                modalidad_operativa: 'COMISIONISTA',
                nombre_transporte: 'Conexión CABA → La Plata',
                origen_texto: 'Villa Soldati, CABA',
                destino_texto: 'Depósito LAMDA La Plata',
                contratante_pagador: 'LAMDA_CON_RECUPERO',
                monto_neto: 28000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 0
            }
        ], { id: 1, usuario: 'Seed Demo Ola 1' });

        pub1 = await PoolOla1.guardarConfiguracionEconomicaOla1(client, camp1.id, {
            visibilidad_campana: 'SOLO_PILOTO',
            modo_facturacion_pool: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            plazo_horas_subir_comprobante: 48,
            precio_prod_anticipado_neto: 150000,
            alicuota_iva_producto: 10.5,
            comision_porcentaje: 8,
            comision_minima_por_caja: 5000,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            preventa_primeras_cajas_cupo: 3,
            preventa_primeras_cajas_descuento_pct: 4,
            escala_volumen_json: [{ min_cajas: 3, descuento_pct: 3 }]
        }, { id: 1, usuario: 'Seed Demo Ola 1' });

        await PoolSvc.publicarYCongelarCampana(client, camp1.id, { id: 1, usuario: 'Seed Demo Ola 1' });
        await PoolOla1.darConformidadLoteProductor(client, { campanaId: camp1.id, productorId: helnuts.id }, "Bruno Jahn · Helnut's");

        // 1 reserva piloto firme de 4 cajas (sin transferir aún porque falta completar cupo 4/10)
        if (cli1) {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: camp1.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli1.id,
                domicilioId: cli1.dom_id || null,
                compradorRazonSocial: cli1.razon_social || cli1.cliente_nombre,
                compradorNombreFantasia: cli1.cliente_nombre,
                compradorCuit: cli1.cuit_cuil,
                compradorCondicionIva: cli1.condicion_iva || 'Responsable Inscripto',
                contactoNombre: cli1.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: cli1.direccion || 'Calle 48 N° 730, La Plata',
                entregaLocalidad: cli1.localidad || 'La Plata',
                cantidadCajas: 4,
                modalidadPago: 'RESERVA_CON_SENA'
            });
        }

        // Consultas públicas V2 con respuesta multimedia + fijada
        const q1 = await PoolV2.crearConsultaPublica(client, {
            campanaId: camp1.id,
            autorTipo: 'CLIENTE_B2B',
            bunkerClienteId: cli2?.id || null,
            autorAlias: 'Dietética verificada · La Plata',
            preguntaTexto: '¿Qué porcentaje aproximado de mariposa entera trae esta cosecha 2026 y cómo viene envasada?'
        });
        await PoolV2.responderConsultaPublica(client, {
            consultaId: q1.id,
            campanaId: camp1.id,
            autorTipo: 'PRODUCTOR',
            autorLabel: "Bruno Jahn · Helnut's Pecan",
            textoRespuesta: 'Viene arriba del 90% mariposa (mitades enteras), secado controlado a baja temperatura y envasada al vacío de a 5 kg para que conserve aroma y crocancia.',
            mediaArchivosIds: [audioIntro.id]
        });
        await PoolV2.fijarConsultaProductor(client, { campanaId: camp1.id, consultaId: q1.id, fijada: true });

        await PoolV2.crearConsultaPublica(client, {
            campanaId: camp1.id,
            autorTipo: 'PROSPECTO',
            autorAlias: 'Heladería artesanal · City Bell',
            preguntaTexto: '¿Emiten Factura A directa a nuestro CUIT cuando pagamos la seña o el total?'
        });

        tokInvPecan = await crearTokenAcceso(client, {
            rol: 'PROSPECTO_INVITACION',
            campanaId: camp1.id,
            slug: 'helnuts-nuez-pecan-mariposa',
            destinatarioLabel: 'Dietética Tolosa (Invitado)',
            destinatarioContacto: '5492215550101',
            expiresDays: 30
        });

        // ====================================================================
        // VIAJE 2: Helnut's Retail 60g Sin TACC — EN_COTIZACION_FLETE (Previa Mostto)
        // ====================================================================
        camp2 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Helnut's Retail 60 g Sin TACC (Caja × 36 u.)",
            producto_nombre: 'Nuez Pecán Retail 60 g Sin TACC · Caja × 36 u.',
            tipo_envase: 'Display cerrado × 36 sobres de 60 g (2,16 kg)',
            peso_neto_caja_kg: 2.16,
            cupo_maximo_cajas: 25,
            fecha_salida_comprometida: new Date(Date.now() + 7 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 9 * 86400000)
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp2.id, COD_RETAIL_FLETE, 'helnuts-retail-60g-sintacc']);
        solMosttoRetail = await PoolSvc.solicitarCotizacionFlete(client, camp2.id, {
            transportistaId: mostto.id,
            destinoDireccion: 'Depósito LAMDA La Plata (Calle 137 y 52)',
            notas: 'Retiro 25 cajas display retail en Urquiza 2892, Gualeguaychú.'
        }, { id: helnuts.id, usuario: "Helnut's Portal" });
        await client.query(
            `UPDATE public.pool_flete_cotizaciones
             SET estado = 'COTIZADA', monto_neto = 68000, alicuota_iva = 21, monto_total = 82280, plazo_transito_dias = 2, cotizada_at = NOW()
             WHERE id = $1`,
            [solMosttoRetail.cotizacion.id]
        );

        // ====================================================================
        // VIAJE 3: Helnut's Nuez Pecán Partida — EN_DEPOSITO_LAMDA (6 vendidas + 4 sobrante)
        // ====================================================================
        camp3 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Nuez Pecán Pelada Partida (Pedazos) — Depósito La Plata",
            producto_nombre: 'Nuez Pecán Pelada Partida (Pedazos)',
            tipo_envase: 'Caja lisa 10 kg al vacío',
            peso_neto_caja_kg: 10,
            cupo_maximo_cajas: 10,
            fecha_salida_comprometida: new Date(Date.now() + 2 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 4 * 86400000),
            fecha_limite_pago_anticipado: new Date(Date.now() + 1 * 86400000)
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp3.id, COD_DEPOSITO_SOB, 'helnuts-pecan-partida-deposito']);
        await PoolV2.publicarViajeAutonomoProductor(client, camp3.id, helnuts.id, {
            transportista_id: mostto.id,
            nombre_transporte_acordado: mostto.nombre_comercial,
            flete_total_neto: 70000,
            precio_prod_anticipado_neto: 132000,
            precio_prod_sena_neto: 137000,
            precio_prod_arribo_neto: 142000,
            alicuota_iva_producto: 21
        });
        if (cli1) {
            const ord3 = await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: camp3.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli1.id,
                compradorRazonSocial: cli1.razon_social || cli1.cliente_nombre,
                compradorNombreFantasia: cli1.cliente_nombre,
                compradorCuit: cli1.cuit_cuil,
                contactoNombre: cli1.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: cli1.direccion || 'Diagonal 74 N° 1640, La Plata',
                cantidadCajas: 6,
                modalidadPago: 'PAGO_ANTICIPADO_TOTAL'
            });
            await PoolV2.validarHitoPagoProductor(client, {
                campanaId: camp3.id,
                hitoId: ord3.orden.hitos_pago[0].id,
                accion: 'LIBERAR_PAGO',
                facturaNro: 'FC-A-0002-00000910'
            }, "Helnut's Pecan");
        }
        await PoolSvc.registrarAvanceTransporte(client, camp3.id, {
            accion: 'EN_TRANSITO',
            numeroGuia: 'MOSTTO-7720',
            patente: 'AF812KL',
            choferNombre: 'Carlos Ruiz'
        }, 'Transporte Mostto');
        await PoolSvc.registrarRecepcionDeposito(client, camp3.id, {
            cajasRecibidas: 10,
            montoFleteRealFinal: 70000,
            observaciones: 'Lote íntegro: 6 cajas vendidas en Pool + 4 cajas remanentes para Compras LAMDA.'
        }, { id: 2, usuario: 'Tincho' });
        }

        // ====================================================================
        // VIAJE 4: Finca del Valle (San Juan) — NIVEL_1_CONTRA_GUIA (Pasas Flame)
        // ====================================================================
        const camp4 = await PoolV2.crearBorradorViajeProductor(client, finca.id, {
            titulo_comercial: 'Pasas de Uva Flame Sin Semilla — Finca del Valle (San Juan)',
            producto_nombre: 'Pasas de Uva Flame Sin Semilla',
            calibre_categoria: 'Calibre Seleccionado · Cosecha 2026',
            tipo_envase: 'Caja 10 kg interior polietileno',
            peso_neto_caja_kg: 10,
            cupo_maximo_cajas: 20,
            fecha_salida_comprometida: new Date(Date.now() + 2 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 5 * 86400000)
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp4.id, COD_PASAS_NIVEL1, 'finca-valle-pasas-flame']);
        await guardarPngOWeBpBufferEnPool({ db: client, buffer: fotoPasas, nombreOriginal: 'pasas-flame.webp', categoria: 'FOTO_LOTE', campanaId: camp4.id, actorTipo: 'PRODUCTOR', actorLabel: 'Finca del Valle' });

        const solAndes = await PoolSvc.solicitarCotizacionFlete(client, camp4.id, {
            transportistaId: andes.id,
            destinoDireccion: 'Depósito LAMDA La Plata (Calle 137 y 52)'
        }, { id: finca.id, usuario: 'Finca del Valle' });
        await client.query(
            `UPDATE public.pool_flete_cotizaciones SET estado = 'COTIZADA', monto_neto = 140000, alicuota_iva = 21, monto_total = 169400, cotizada_at = NOW() WHERE id = $1`,
            [solAndes.cotizacion.id]
        );

        await PoolV2.publicarViajeAutonomoProductor(client, camp4.id, finca.id, {
            cotizacion_flete_id: solAndes.cotizacion.id,
            precio_prod_anticipado_neto: 42000,
            precio_prod_sena_neto: 43800,
            precio_prod_arribo_neto: 45500,
            alicuota_iva_producto: 21
        });

        let ordFincaTracking = null;
        if (cli2) {
            ordFincaTracking = await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: camp4.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli2.id,
                compradorRazonSocial: cli2.razon_social || cli2.cliente_nombre,
                compradorNombreFantasia: cli2.cliente_nombre,
                compradorCuit: cli2.cuit_cuil,
                contactoNombre: cli2.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: cli2.direccion || 'Av. 7 N° 1120, La Plata',
                cantidadCajas: 5,
                modalidadPago: 'PAGO_ANTICIPADO_TOTAL'
            });
        }

        // Configurar modo PILOTO_CONTROLADO y habilitar clientes piloto para ensayo en :3005
        await PoolModo.actualizarModoOperacionPool(client, {
            modoOperacion: 'PILOTO_CONTROLADO',
            usuarioNombre: 'Seed Demo Ola 1',
            nota: 'Modo ensayo controlado 3 anillos para piloto Helnut\'s'
        });
        if (cli1) {
            await PoolModo.toggleClientePilotoPool(client, {
                bunkerClienteId: cli1.id,
                habilitado: true,
                origen: 'MANUAL',
                nota: 'Cliente piloto demo 1 (Helnut\'s)'
            });
        }
        if (cli2 && (!cli1 || Number(cli2.id) !== Number(cli1.id))) {
            await PoolModo.toggleClientePilotoPool(client, {
                bunkerClienteId: cli2.id,
                habilitado: true,
                origen: 'MANUAL',
                nota: 'Cliente piloto demo 2 (Helnut\'s)'
            });
        }

        const red = detectarIpLanYTailscale();
        const ipMovil = red.lan || red.tailscale || 'localhost';
        const portLog = Number(process.env.LOGISTICA_PORT || 3005);
        const baseLog = `http://localhost:${portLog}`;
        const baseMovil = `http://${ipMovil}:${portLog}`;
        const codB2b = cli1?.codigo_bunker_cliente || 'CB-0001';

        console.log('\n======================================================================');
        console.log('🌰 SEED POOL MAYORISTA OLA 1 (PILOTO HELNUT\'S) — LABORATORIO');
        console.log('======================================================================');
        console.log(`Modo Pool           : PILOTO_CONTROLADO (3 Anillos)`);
        console.log(`Clientes Piloto     : ${[cli1?.codigo_bunker_cliente, cli2 && Number(cli2.id) !== Number(cli1?.id) ? cli2.codigo_bunker_cliente : null].filter(Boolean).join(', ') || '-'}`);
        if (conLotesHelnuts && camp1 && camp2 && camp3) {
            console.log(`Viaje 1 (Piloto O1) : ${COD_PECAN_ACTIVA} (id=${camp1.id}) · SOLO_PILOTO · Modo B · Ant $${pub1.calculo.escalon_anticipado.cliente_final_caja}`);
            console.log(`Viaje 2 (Flete)     : ${COD_RETAIL_FLETE} (id=${camp2.id}) · EN_COTIZACION_FLETE (Transporte Mostto)`);
            console.log(`Viaje 3 (Sobrante)  : ${COD_DEPOSITO_SOB} (id=${camp3.id}) · EN_DEPOSITO_LAMDA (6 Pool + 4 sobrantes p/ Compras)`);
        } else {
            console.log(`Helnut's (Bruno)    : ESTADO CERO LIMPIO (0 lotes, Vidriera + foto de planta listas)`);
        }
        console.log(`Viaje Finca Valle   : ${COD_PASAS_NIVEL1} (id=${camp4.id}) · PUBLICADA_PREVENTA (orden en ESPERANDO_CARGA_TRANSPORTE)`);
        console.log('----------------------------------------------------------------------');
        console.log(`1. Torre de Control PC        : ${baseLog}/pages/pool-mayorista.html`);
        console.log(`2. Cliente B2B Auto-Login     : ${baseLog}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2b}`);
        console.log(`3. Celular Wi-Fi / LAN        : ${baseMovil}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2b}`);
        console.log(`4. Portal Productor Helnut's  : ${tokPortalHelnuts.url_portal}`);
        console.log(`5. Portal Productor Finca V.  : ${tokPortalFinca.url_portal}`);
        if (solMosttoRetail?.acceso_transporte?.url_portal) {
            console.log(`6. Link Transporte Mostto     : ${solMosttoRetail.acceso_transporte.url_portal}`);
        }
        console.log(`7. Link Expreso Cuyo (Nivel1) : ${solAndes.acceso_transporte.url_portal}`);
        if (tokInvPecan?.url_portal) {
            console.log(`8. Invitación Prospecto V2    : ${tokInvPecan.url_portal}`);
        }
        if (ordFincaTracking?.tracking?.url_portal) {
            console.log(`9. Tracking Orden Nivel 1     : ${ordFincaTracking.tracking.url_portal}`);
        }
        console.log('======================================================================\n');
    } finally {
        client.release();
        await pool.end().catch(() => {});
    }
}

run().catch((err) => {
    console.error('❌ Error ejecutando seedPoolMayoristaDemo:', err);
    process.exit(1);
});
