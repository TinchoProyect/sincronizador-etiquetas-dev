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

async function generarImagenDemoLoteBuffer(marca, titulo, subtitulo, colorA = '#3b2314', colorB = '#5c3a21') {
    const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${colorA}"/>
          <stop offset="60%" stop-color="${colorB}"/>
          <stop offset="100%" stop-color="#0f172a"/>
        </linearGradient>
      </defs>
      <rect width="960" height="540" fill="url(#bg)"/>
      <rect x="44" y="44" width="872" height="452" rx="22" fill="rgba(15,23,42,0.58)" stroke="#10b981" stroke-width="3"/>
      <text x="86" y="150" font-family="sans-serif" font-size="24" font-weight="800" fill="#fbbf24">${marca}</text>
      <text x="86" y="230" font-family="sans-serif" font-size="44" font-weight="800" fill="#f8fafc">${titulo}</text>
      <text x="86" y="290" font-family="sans-serif" font-size="25" fill="#cbd5e1">${subtitulo}</text>
      <rect x="86" y="346" width="520" height="68" rx="12" fill="rgba(16,185,129,0.2)" stroke="#10b981" stroke-width="2"/>
      <text x="112" y="388" font-family="sans-serif" font-size="22" font-weight="700" fill="#6ee7b7">Salida confirmada · Venta directa a La Plata</text>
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
                `SELECT id FROM public.pool_campanas WHERE codigo = ANY($1::text[]) OR codigo LIKE 'POOL-V2TEST-%'`,
                [CODIGOS_DEMO]
            );
            const oldIds = oldCamps.rows.map(r => Number(r.id));
            if (oldIds.length > 0) {
                const liqFacts = await client.query(
                    `SELECT factura_lamda_id FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[]) AND factura_lamda_id IS NOT NULL`,
                    [oldIds]
                );
                const factIds = liqFacts.rows.map(r => Number(r.factura_lamda_id)).filter(Boolean);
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
            await client.query(`DELETE FROM public.bunker_prospectos WHERE origen_contacto = 'POOL_MAYORISTA'`);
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
            titular_cuenta: 'JAHN S.A.S.'
        });
        await PoolV2.actualizarAcuerdoMarcoProductor(client, helnuts.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 5000,
            cupo_max_cajas_por_viaje: 300,
            porcentaje_sena_default: 30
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

        // 2. Transportistas
        const upsertTransp = async (nombre, razon, cuit, tel, zonas) => {
            const found = await client.query(`SELECT * FROM public.pool_transportistas WHERE nombre_comercial = $1 LIMIT 1`, [nombre]);
            if (found.rowCount > 0) return found.rows[0];
            return PoolSvc.crearTransportista(client, {
                nombre_comercial: nombre,
                razon_social: razon,
                cuit,
                contacto_nombre: `Tráfico ${nombre}`,
                telefono_whatsapp: tel,
                email: `${nombre.toLowerCase().replace(/\s+/g, '.')}@transporte.demo.ar`,
                zonas_cobertura: zonas
            });
        };
        const mostto = await upsertTransp('Transporte Mostto', 'Transporte Mostto S.R.L.', '30689123457', '5493446000002', 'Gualeguaychú ↔ La Plata');
        const andes = await upsertTransp('Expreso Cuyo Sur', 'Expreso Cuyo Sur S.A.', '30709111223', '5492640000099', 'San Juan / Mendoza ↔ La Plata');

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

        const fotoPecan = await generarImagenDemoLoteBuffer("HELNUT'S · GUALEGUAYCHÚ", 'Nuez Pecán Mariposa', 'Caja 10 kg (2×5 kg al vacío) · Cosecha 2026');
        const fotoPasas = await generarImagenDemoLoteBuffer('FINCA DEL VALLE · SAN JUAN', 'Pasas de Uva Flame s/semilla', 'Caja 10 kg · Calidad Exportación', '#31102f', '#581c87');
        const wavAudio = generarWavSilencioDemoBuffer(1);

        // ====================================================================
        // VIAJE 1: Helnut's Pecán Mariposa 10 kg — PUBLICADA_PREVENTA (NIVEL_2)
        // ====================================================================
        const camp1 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Nuez Pecán Mariposa Extra Light — Salida Confirmada Helnut's",
            producto_nombre: 'Nuez Pecán Pelada Mariposa Extra Light',
            calibre_categoria: 'Mariposa Grande · Cosecha 2026',
            tipo_envase: 'Caja lisa 10 kg (2 × 5 kg al vacío)',
            peso_neto_caja_kg: 10,
            cupo_maximo_cajas: 15,
            fecha_salida_comprometida: new Date(Date.now() + 4 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 6 * 86400000),
            fecha_limite_pago_anticipado: new Date(Date.now() + 3 * 86400000),
            porcentaje_sena: 30
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp1.id, COD_PECAN_ACTIVA, 'helnuts-nuez-pecan-mariposa']);

        await guardarPngOWeBpBufferEnPool({ db: client, buffer: fotoPecan, nombreOriginal: 'pecan-mariposa.webp', categoria: 'FOTO_LOTE', campanaId: camp1.id, actorTipo: 'PRODUCTOR', actorLabel: "Helnut's" });
        const audioIntro = await guardarArchivoPool({ db: client, file: { buffer: wavAudio, originalname: 'presentacion-bruno-cosecha.wav', mimetype: 'audio/wav' }, categoria: 'AUDIO_PRODUCTOR', campanaId: camp1.id, actorTipo: 'PRODUCTOR', actorLabel: 'Bruno Jahn', duracionSegundos: 1 });

        const pub1 = await PoolV2.publicarViajeAutonomoProductor(client, camp1.id, helnuts.id, {
            transportista_id: mostto.id,
            nombre_transporte_acordado: mostto.nombre_comercial,
            flete_total_neto: 90000,
            precio_prod_anticipado_neto: 150000,
            precio_prod_sena_neto: 156000,
            precio_prod_arribo_neto: 162000,
            alicuota_iva_producto: 21,
            porcentaje_sena: 30
        });

        // 1 reserva B2B ya tomada con Seña + comprobante subido para validar en Portal
        if (cli1) {
            const ord1 = await PoolSvc.crearReservaOrden(client, {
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
            const hSena = ord1.orden.hitos_pago.find(h => h.tipo_hito === 'SENA');
            if (hSena) {
                const compArch = await guardarPngOWeBpBufferEnPool({ db: client, buffer: fotoPecan, nombreOriginal: 'comprobante-sena.webp', categoria: 'COMPROBANTE_PAGO', campanaId: camp1.id, actorTipo: 'CLIENTE_B2B', actorLabel: cli1.cliente_nombre });
                await PoolV2.registrarComprobanteHitoPago(client, { ordenId: ord1.orden.id, hitoId: hSena.id, archivoId: compArch.id, referencia: 'TRF-2026-88412', actorTipo: 'CLIENTE_B2B', actorNombre: cli1.cliente_nombre });
            }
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
            textoRespuesta: 'Viene arriba del 90% mariposa entera extra light, secado a baja temperatura y envasada al vacío de a 5 kg para que conserve aroma.',
            mediaArchivosIds: [audioIntro.id]
        });
        await PoolV2.fijarConsultaProductor(client, { campanaId: camp1.id, consultaId: q1.id, fijada: true });

        await PoolV2.crearConsultaPublica(client, {
            campanaId: camp1.id,
            autorTipo: 'PROSPECTO',
            autorAlias: 'Heladería artesanal · City Bell',
            preguntaTexto: '¿Emiten Factura A directa a nuestro CUIT cuando pagamos la seña o el total?'
        });

        const tokInvPecan = await crearTokenAcceso(client, {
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
        const camp2 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Helnut's Retail 60 g Sin TACC (Caja × 36 u.)",
            producto_nombre: 'Nuez Pecán Retail 60 g Sin TACC · Caja × 36 u.',
            tipo_envase: 'Display cerrado × 36 sobres de 60 g (2,16 kg)',
            peso_neto_caja_kg: 2.16,
            cupo_maximo_cajas: 25,
            fecha_salida_comprometida: new Date(Date.now() + 7 * 86400000),
            fecha_llegada_estimada: new Date(Date.now() + 9 * 86400000)
        });
        await client.query(`UPDATE public.pool_campanas SET codigo = $2, slug = $3 WHERE id = $1`, [camp2.id, COD_RETAIL_FLETE, 'helnuts-retail-60g-sintacc']);
        const solMosttoRetail = await PoolSvc.solicitarCotizacionFlete(client, camp2.id, {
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
        const camp3 = await PoolV2.crearBorradorViajeProductor(client, helnuts.id, {
            titulo_comercial: "Nuez Pecán Partida Helnut's — En Depósito La Plata (con Sobrante)",
            producto_nombre: 'Nuez Pecán Pelada Partida (Cuartos)',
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

        const red = detectarIpLanYTailscale();
        const ipMovil = red.lan || red.tailscale || 'localhost';
        const portLog = Number(process.env.LOGISTICA_PORT || 3005);
        const baseLog = `http://localhost:${portLog}`;
        const baseMovil = `http://${ipMovil}:${portLog}`;
        const codB2b = cli1?.codigo_bunker_cliente || 'CB-0001';

        console.log('\n======================================================================');
        console.log('🌰 SEED POOL MAYORISTA B2B V2 — LABORATORIO (etiquetas_pruebas)');
        console.log('======================================================================');
        console.log(`Viaje 1 (Activa N2) : ${COD_PECAN_ACTIVA} (id=${camp1.id}) · PUBLICADA_PREVENTA · Ant $${pub1.calculo.escalon_anticipado.cliente_final_caja}`);
        console.log(`Viaje 2 (Flete)     : ${COD_RETAIL_FLETE} (id=${camp2.id}) · EN_COTIZACION_FLETE (Transporte Mostto)`);
        console.log(`Viaje 3 (Sobrante)  : ${COD_DEPOSITO_SOB} (id=${camp3.id}) · EN_DEPOSITO_LAMDA (6 Pool + 4 sobrantes p/ Compras)`);
        console.log(`Viaje 4 (Nivel 1)   : ${COD_PASAS_NIVEL1} (id=${camp4.id}) · PUBLICADA_PREVENTA (orden en ESPERANDO_CARGA_TRANSPORTE)`);
        console.log('----------------------------------------------------------------------');
        console.log(`1. Torre de Control PC        : ${baseLog}/pages/pool-mayorista.html`);
        console.log(`2. Cliente B2B Auto-Login     : ${baseLog}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2b}`);
        console.log(`3. Celular Wi-Fi / LAN        : ${baseMovil}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2b}`);
        console.log(`4. Portal Productor Helnut's  : ${tokPortalHelnuts.url_portal}`);
        console.log(`5. Portal Productor Finca V.  : ${tokPortalFinca.url_portal}`);
        console.log(`6. Link Transporte Mostto     : ${solMosttoRetail.acceso_transporte.url_portal}`);
        console.log(`7. Link Expreso Cuyo (Nivel1) : ${solAndes.acceso_transporte.url_portal}`);
        console.log(`8. Invitación Prospecto V2    : ${tokInvPecan.url_portal}`);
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
