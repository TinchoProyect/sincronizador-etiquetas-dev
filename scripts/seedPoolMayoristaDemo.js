#!/usr/bin/env node
'use strict';

/**
 * Seed idempotente de demostración en Laboratorio (etiquetas_pruebas)
 * para el Módulo "Pool Mayorista B2B" — Caso Piloto Real: JAHN S.A.S. / Helnut's (Entre Ríos).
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
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const { crearTokenAcceso } = require('../src/logistica/services/poolAuthService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');

const CODIGO_CAMPANA_ACTIVA = 'POOL-2026-PECAN-01';
const SLUG_CAMPANA_ACTIVA = 'helnuts-nuez-pecan-pelada-ronda-1';
const CODIGO_CAMPANA_REVISION = 'POOL-2026-PECAN-SIM';
const SLUG_CAMPANA_REVISION = 'helnuts-simulador-precio-plano';
const CODIGO_CAMPANA_LOGISTICA = 'POOL-2026-PECAN-LOG';
const SLUG_CAMPANA_LOGISTICA = 'helnuts-ronda-0-deposito-y-reparto';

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

async function generarImagenDemoLoteBuffer(titulo, subtitulo) {
    const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#3b2314"/>
          <stop offset="55%" stop-color="#5c3a21"/>
          <stop offset="100%" stop-color="#1e293b"/>
        </linearGradient>
      </defs>
      <rect width="960" height="540" fill="url(#bg)"/>
      <rect x="44" y="44" width="872" height="452" rx="22" fill="rgba(15,23,42,0.55)" stroke="#d97706" stroke-width="3"/>
      <circle cx="170" cy="270" r="88" fill="#92400e" stroke="#fbbf24" stroke-width="4"/>
      <text x="170" y="286" text-anchor="middle" font-family="sans-serif" font-size="68">🌰</text>
      <text x="295" y="185" font-family="sans-serif" font-size="22" font-weight="700" fill="#fbbf24">ORIGEN ENTRE RÍOS · JAHN S.A.S.</text>
      <text x="295" y="245" font-family="sans-serif" font-size="44" font-weight="800" fill="#f8fafc">${titulo}</text>
      <text x="295" y="302" font-family="sans-serif" font-size="24" fill="#cbd5e1">${subtitulo}</text>
      <rect x="295" y="340" width="560" height="72" rx="12" fill="rgba(16,185,129,0.18)" stroke="#10b981" stroke-width="2"/>
      <text x="320" y="384" font-family="sans-serif" font-size="22" font-weight="700" fill="#6ee7b7">Caja Lisa 10 kg · 2 × 5 kg al Vacío · Cosecha 2026</text>
    </svg>`;
    return sharp(Buffer.from(svg)).webp({ quality: 88 }).toBuffer();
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
            const exists = await client.query(`SELECT id FROM public.pool_campanas WHERE codigo = $1 LIMIT 1`, [CODIGO_CAMPANA_LOGISTICA]);
            if (exists.rowCount > 0) {
                console.log(`ℹ️ Campaña demo ${CODIGO_CAMPANA_ACTIVA} + ${CODIGO_CAMPANA_LOGISTICA} ya existen en etiquetas_pruebas. Ejecutá con --reset para regenerarlas.`);
                return;
            }
        }

        if (isReset) {
            await client.query('BEGIN');
            await client.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
            const oldCamps = await client.query(
                `SELECT id FROM public.pool_campanas WHERE codigo IN ($1, $2, $3)`,
                [CODIGO_CAMPANA_ACTIVA, CODIGO_CAMPANA_REVISION, CODIGO_CAMPANA_LOGISTICA]
            );
            const oldIds = oldCamps.rows.map(r => Number(r.id));
            if (oldIds.length > 0) {
                const liqFacts = await client.query(
                    `SELECT factura_lamda_id FROM public.pool_liquidaciones WHERE campana_id = ANY($1::bigint[]) AND factura_lamda_id IS NOT NULL`,
                    [oldIds]
                );
                const factIds = liqFacts.rows.map(r => Number(r.factura_lamda_id)).filter(Boolean);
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
            await client.query(`DELETE FROM public.bunker_prospectos WHERE origen_contacto = 'POOL_MAYORISTA' AND notas LIKE '%POOL-2026-PECAN%'`);
            await client.query(`UPDATE public.pool_productores SET cuit = '30716984520', updated_at = NOW() WHERE codigo = 'PROD-HELNUTS' AND cuit <> '30716984520'`);
            await client.query('COMMIT');
        }

        // 1. Productor real del caso piloto: JAHN S.A.S. / Helnut's (CUIT mod-11 válido: 30716984520)
        const productor = await PoolSvc.crearProductor(client, {
            codigo: 'PROD-HELNUTS',
            razon_social: 'JAHN S.A.S.',
            nombre_marca: "Helnut's",
            cuit: '30716984520',
            condicion_iva: 'Responsable Inscripto',
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            direccion_planta: 'Urquiza 2892, Gualeguaychú, Entre Ríos',
            contacto_nombre: 'Gerencia Comercial JAHN S.A.S.',
            telefono_whatsapp: '5493446000001',
            email: 'comercial@helnuts.demo.ar',
            banco_nombre: 'Banco de Entre Ríos',
            cbu: '3860001003000012345678',
            alias_bancario: 'HELNUTS.JAHN.PECAN',
            titular_cuenta: 'JAHN S.A.S.'
        });

        // 2. Transportistas: Transporte Mostto + Expreso comparativo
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

        const mostto = await upsertTransp(
            'Transporte Mostto',
            'Transporte Mostto S.R.L.',
            '30689123457',
            '5493446000002',
            'Entre Ríos (Gualeguaychú) ↔ CABA / GBA / La Plata'
        );
        const litoral = await upsertTransp(
            'Expreso Litoral Sur',
            'Expreso Litoral Sur S.A.',
            '30709111223',
            '5493446000003',
            'Mesopotamia ↔ Buenos Aires'
        );

        // 3. Crear Campaña Principal (Piloto 100 kg / 10 cajas)
        const corte5Dias = new Date(Date.now() + 5 * 86400000);
        const insCamp = await client.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                calibre_categoria, cosecha, origen_texto, tipo_envase,
                peso_neto_caja_kg, peso_bruto_caja_kg, dimensiones_caja_cm, condiciones_estiba, notas_tecnicas,
                cupo_minimo_cajas, cupo_maximo_cajas, fecha_corte_sugerida, fecha_corte_efectiva,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete,
                comision_tipo, comision_valor, created_by_usuario_id
            ) VALUES (
                $1,$2,$3,'EN_COTIZACION_FLETE',$4,$5,$6,$7,$8,$9,
                10.000,10.600,'{"largo":40,"ancho":30,"alto":25}'::jsonb,$10,$11,
                10,15,$12,$12,165000.00,21.00,'PRODUCTOR','PORCENTAJE',8.0000,2
            ) RETURNING *`,
            [
                CODIGO_CAMPANA_ACTIVA,
                SLUG_CAMPANA_ACTIVA,
                productor.id,
                "Nuez Pecán Pelada Helnut's — Ronda 1 La Plata",
                'Nuez Pecán Pelada (Mariposa Extra Light)',
                'Mariposa Extra Light · Calibre Grande',
                'Cosecha 2026',
                'Gualeguaychú, Entre Ríos',
                'Caja lisa 10 kg netos (2 bolsas × 5 kg al vacío)',
                'Carga seca alimentaria · Segregada de químicos/aromatizantes · Apilado máx. 6 cajas',
                'Lote piloto directo de planta elaboradora JAHN S.A.S. (Urquiza 2892, Gualeguaychú).',
                corte5Dias
            ]
        );
        const camp = insCamp.rows[0];

        // Foto real WebP del lote
        const fotoBuf = await generarImagenDemoLoteBuffer(
            "Helnut's · Nuez Pecán",
            'Mariposa Extra Light · Origen Gualeguaychú'
        );
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: fotoBuf,
            nombreOriginal: 'helnuts-nuez-pecan-lote.webp',
            categoria: 'FOTO_LOTE',
            campanaId: camp.id,
            actorTipo: 'PRODUCTOR',
            actorLabel: "JAHN S.A.S. (Helnut's)"
        });

        // Token Productor (determinístico para demo, pero hasheado en DB)
        const tokProductor = await crearTokenAcceso(client, {
            rol: 'PRODUCTOR_CAMPANA',
            campanaId: camp.id,
            slug: camp.slug,
            destinatarioLabel: "JAHN S.A.S. (Helnut's)",
            destinatarioContacto: productor.telefono_whatsapp,
            permisos: ['CARGAR_FICHA', 'VALIDAR_PAGOS', 'ENTREGAR_TRANSPORTE'],
            expiresDays: 60,
            createdByUsuarioId: 2,
            rawTokenOverride: 'demo_helnuts_productor_2026_ronda1'
        });

        // 4. Cotizaciones de flete: Transporte Mostto (link) + Expreso Litoral Sur (manual asistida)
        const solMostto = await PoolSvc.solicitarCotizacionFlete(client, camp.id, {
            transportistaId: mostto.id,
            destinoDireccion: 'Depósito LAMDA La Plata (Calle 137 y 52, La Plata)',
            notas: 'Retiro programado en Urquiza 2892, Gualeguaychú. Carga seca alimentaria 10-15 cajas.'
        }, { id: 2, usuario: 'Tincho' });

        // Transporte Mostto responde cotización ($85.000 neto)
        await client.query(
            `UPDATE public.pool_flete_cotizaciones
             SET estado = 'COTIZADA',
                 monto_neto = 85000.00,
                 alicuota_iva = 21.00,
                 monto_total = 102850.00,
                 incluye_seguro = TRUE,
                 plazo_transito_dias = 2,
                 validez_hasta = NOW() + INTERVAL '10 days',
                 observaciones_transporte = 'Tarifa consolidada puerta a puerta Gualeguaychú -> La Plata (48 hs hábiles).',
                 cotizada_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [solMostto.cotizacion.id]
        );

        // Segunda cotización manual asistida para comparativa
        await PoolSvc.cargarCotizacionFleteManualAsistida(client, camp.id, {
            transportista_id: litoral.id,
            nombre_transporte: litoral.nombre_comercial,
            monto_neto: 108000,
            alicuota_iva: 21,
            incluye_seguro: false,
            plazo_transito_dias: 3,
            nota_asistida: 'Cotizado telefónicamente por operador LAMDA como alternativa comparativa.'
        }, null, { id: 2, usuario: 'Tincho' });

        // Aprobar Transporte Mostto
        await PoolSvc.aprobarCotizacionFlete(client, camp.id, solMostto.cotizacion.id, { id: 2, usuario: 'Tincho' });

        // Guardar Constructor Precio Plano ($165.000 + $8.500 flete + $13.200 com 8% = $186.700 neto + 21% = $225.907 final)
        await PoolSvc.guardarConstructorPrecioPlano(client, camp.id, {
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 21,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            pagador_flete: 'PRODUCTOR',
            comision_tipo: 'PORCENTAJE',
            comision_valor: 8
        }, { id: 2, usuario: 'Tincho' });

        // Publicar y congelar Snapshot
        await PoolSvc.publicarYCongelarCampana(client, camp.id, { id: 2, usuario: 'Tincho' });

        // 5. Crear 3 reservas reales sumando 7 de 10 cajas (2 clientes B2B reales + 1 prospecto La Plata)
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

        if (cli1) {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: camp.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli1.id,
                domicilioId: cli1.dom_id || null,
                compradorRazonSocial: cli1.razon_social || cli1.cliente_nombre,
                compradorNombreFantasia: cli1.cliente_nombre,
                compradorCuit: cli1.cuit_cuil,
                compradorCondicionIva: cli1.condicion_iva || 'Responsable Inscripto',
                contactoNombre: cli1.cliente_nombre,
                contactoWhatsapp: '2216615746',
                contactoEmail: cli1.email_portal || cli1.email_facturas || '',
                entregaDireccion: cli1.direccion || 'Calle 48 N° 730, La Plata',
                entregaLocalidad: cli1.localidad || 'La Plata',
                entregaLatitud: cli1.latitud || -34.9182,
                entregaLongitud: cli1.longitud || -57.9511,
                cantidadCajas: 3
            });
        }

        if (cli2) {
            await PoolSvc.crearReservaOrden(client, {
                campanaSlugOrId: camp.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: cli2.id,
                domicilioId: cli2.dom_id || null,
                compradorRazonSocial: cli2.razon_social || cli2.cliente_nombre,
                compradorNombreFantasia: cli2.cliente_nombre,
                compradorCuit: cli2.cuit_cuil,
                compradorCondicionIva: cli2.condicion_iva || 'Responsable Inscripto',
                contactoNombre: cli2.cliente_nombre,
                contactoWhatsapp: '2216615746',
                contactoEmail: cli2.email_portal || cli2.email_facturas || '',
                entregaDireccion: cli2.direccion || 'Av. 7 N° 1120, La Plata',
                entregaLocalidad: cli2.localidad || 'La Plata',
                entregaLatitud: cli2.latitud || -34.9225,
                entregaLongitud: cli2.longitud || -57.9548,
                cantidadCajas: 2
            });
        }

        // Reserva #3: Prospecto externo de La Plata con coordenadas reales (2 cajas -> total 7/10)
        const resProspecto = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: camp.id,
            tipoComprador: 'PROSPECTO',
            compradorRazonSocial: 'ALMACEN NATURAL PLAZA MORENO S.R.L.',
            compradorNombreFantasia: 'Dietética Plaza Moreno',
            compradorCuit: '30714528963',
            compradorCondicionIva: 'Responsable Inscripto',
            contactoNombre: 'Lucía Fernández',
            contactoWhatsapp: '5492215554321',
            contactoEmail: 'compras@plazamoreno.demo.ar',
            entregaDireccion: 'Calle 12 N° 940 e/ 50 y 51, La Plata',
            entregaLocalidad: 'La Plata',
            entregaLatitud: -34.920912,
            entregaLongitud: -57.954431,
            entregaHorarioNotas: 'Lunes a viernes 9 a 13 hs',
            cantidadCajas: 2
        });

        // Token de invitación prospecto demo para recorrer el wizard durante la videollamada
        const tokInvitacion = await crearTokenAcceso(client, {
            rol: 'PROSPECTO_INVITACION',
            campanaId: camp.id,
            slug: camp.slug,
            destinatarioLabel: 'Dietética Invitada (Demo Videollamada)',
            destinatarioContacto: '5492216615746',
            permisos: ['VER_CAMPANA', 'RESERVAR_PROSPECTO'],
            expiresDays: 30,
            createdByUsuarioId: 2,
            rawTokenOverride: 'demo_helnuts_invitacion_la_plata_2026'
        });

        // Radar comercial: 2 comercios que vieron y aún no reservaron
        await PoolSvc.registrarVistaCampana(client, {
            campanaId: camp.id,
            visitorKey: 'DEMO_VISTA_1',
            tipoVisitante: 'PROSPECTO_INVITADO',
            labelVisitante: 'Dietética Meridiano V (Calle 17 y 71)'
        });
        await PoolSvc.registrarVistaCampana(client, {
            campanaId: camp.id,
            visitorKey: 'DEMO_VISTA_2',
            tipoVisitante: 'CLIENTE_B2B',
            bunkerClienteId: cliRows.rows[2]?.id || null,
            labelVisitante: cliRows.rows[2]?.cliente_nombre || 'Almacén Gonnet'
        });

        // 6. Segunda campaña en EN_REVISION_LAMDA (sin congelar) para mostrar Constructor Precio Plano en vivo
        const insSim = await client.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                calibre_categoria, cosecha, origen_texto, tipo_envase,
                peso_neto_caja_kg, peso_bruto_caja_kg, dimensiones_caja_cm, condiciones_estiba,
                cupo_minimo_cajas, cupo_maximo_cajas, fecha_corte_sugerida, fecha_corte_efectiva,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete,
                comision_tipo, comision_valor, created_by_usuario_id
            ) VALUES (
                $1,$2,$3,'EN_REVISION_LAMDA',$4,$5,$6,$7,$8,$9,
                10.000,10.600,'{"largo":40,"ancho":30,"alto":25}'::jsonb,$10,
                10,15,$11,$11,165000.00,21.00,'PRODUCTOR','PORCENTAJE',8.0000,2
            ) RETURNING *`,
            [
                CODIGO_CAMPANA_REVISION,
                SLUG_CAMPANA_REVISION,
                productor.id,
                "Simulador Ronda 2 — Nuez Pecán Helnut's (Pre-publicación)",
                'Nuez Pecán Pelada (Mariposa Extra Light)',
                'Mariposa Extra Light',
                'Cosecha 2026',
                'Gualeguaychú, Entre Ríos',
                'Caja lisa 10 kg netos (2 bolsas × 5 kg al vacío)',
                'Carga seca alimentaria · Segregada de químicos',
                new Date(Date.now() + 10 * 86400000)
            ]
        );
        const campSim = insSim.rows[0];
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: fotoBuf,
            nombreOriginal: 'helnuts-simulador.webp',
            categoria: 'FOTO_LOTE',
            campanaId: campSim.id,
            actorTipo: 'LAMDA_ADMIN',
            actorLabel: 'Seed Laboratorio'
        });
        const cotSim = await PoolSvc.solicitarCotizacionFlete(client, campSim.id, {
            transportistaId: mostto.id,
            destinoDireccion: 'Depósito LAMDA La Plata'
        }, { id: 2, usuario: 'Tincho' });
        await client.query(
            `UPDATE public.pool_flete_cotizaciones SET estado = 'COTIZADA', monto_neto = 85000, alicuota_iva = 21, monto_total = 102850, plazo_transito_dias = 2, cotizada_at = NOW() WHERE id = $1`,
            [cotSim.cotizacion.id]
        );
        await PoolSvc.aprobarCotizacionFlete(client, campSim.id, cotSim.cotizacion.id, { id: 2, usuario: 'Tincho' });
        await PoolSvc.guardarConstructorPrecioPlano(client, campSim.id, {
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 21,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            pagador_flete: 'PRODUCTOR',
            comision_tipo: 'PORCENTAJE',
            comision_valor: 8
        }, { id: 2, usuario: 'Tincho' });

        // 7. Tercera campaña en EN_DEPOSITO_LAMDA para probar Ruteo Móvil PM-*, QC parcial y Factura Borrador ARCA
        const insLog = await client.query(
            `INSERT INTO public.pool_campanas (
                codigo, slug, productor_id, estado, titulo_comercial, producto_nombre,
                calibre_categoria, cosecha, origen_texto, tipo_envase,
                peso_neto_caja_kg, peso_bruto_caja_kg, dimensiones_caja_cm, condiciones_estiba,
                cupo_minimo_cajas, cupo_maximo_cajas, fecha_corte_sugerida, fecha_corte_efectiva,
                precio_productor_neto_caja, alicuota_iva_producto, pagador_flete,
                comision_tipo, comision_valor, created_by_usuario_id
            ) VALUES (
                $1,$2,$3,'EN_COTIZACION_FLETE',$4,$5,$6,$7,$8,$9,
                10.000,10.600,'{"largo":40,"ancho":30,"alto":25}'::jsonb,$10,
                5,10,$11,$11,165000.00,21.00,'PRODUCTOR','PORCENTAJE',8.0000,2
            ) RETURNING *`,
            [
                CODIGO_CAMPANA_LOGISTICA,
                SLUG_CAMPANA_LOGISTICA,
                productor.id,
                "Helnut's Nuez Pecán — Ronda Piloto en Depósito LP (Lista para Reparto)",
                'Nuez Pecán Pelada (Mariposa Extra Light)',
                'Mariposa Extra Light',
                'Cosecha 2026',
                'Gualeguaychú, Entre Ríos',
                'Caja lisa 10 kg netos (2 bolsas × 5 kg al vacío)',
                'Carga seca alimentaria · Segregada de químicos',
                new Date(Date.now() + 2 * 86400000)
            ]
        );
        const campLog = insLog.rows[0];
        await guardarPngOWeBpBufferEnPool({
            db: client,
            buffer: fotoBuf,
            nombreOriginal: 'helnuts-deposito-lp.webp',
            categoria: 'FOTO_LOTE',
            campanaId: campLog.id,
            actorTipo: 'LAMDA_ADMIN',
            actorLabel: 'Seed Laboratorio'
        });
        const cotLog = await PoolSvc.solicitarCotizacionFlete(client, campLog.id, {
            transportistaId: mostto.id,
            destinoDireccion: 'Depósito LAMDA La Plata (Calle 137 y 52, La Plata)'
        }, { id: 2, usuario: 'Tincho' });
        await client.query(
            `UPDATE public.pool_flete_cotizaciones SET estado = 'COTIZADA', monto_neto = 85000, alicuota_iva = 21, monto_total = 102850, plazo_transito_dias = 2, cotizada_at = NOW() WHERE id = $1`,
            [cotLog.cotizacion.id]
        );
        await PoolSvc.aprobarCotizacionFlete(client, campLog.id, cotLog.cotizacion.id, { id: 2, usuario: 'Tincho' });
        await PoolSvc.guardarConstructorPrecioPlano(client, campLog.id, {
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 21,
            cupo_minimo_cajas: 5,
            cupo_maximo_cajas: 10,
            pagador_flete: 'PRODUCTOR',
            comision_tipo: 'PORCENTAJE',
            comision_valor: 8
        }, { id: 2, usuario: 'Tincho' });
        await PoolSvc.publicarYCongelarCampana(client, campLog.id, { id: 2, usuario: 'Tincho' });

        // Orden A (3 cajas): PAGO LIBERADO + QC Parcial (2 APROBADA, 1 CUARENTENA) -> visible como PM-* en Logística
        const resOrdA = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: campLog.id,
            tipoComprador: 'CLIENTE_B2B',
            bunkerClienteId: cli1 ? cli1.id : null,
            domicilioId: cli1?.dom_id || null,
            compradorRazonSocial: cli1?.razon_social || 'DIETETICA DIAGONAL SUR S.R.L.',
            compradorNombreFantasia: cli1?.cliente_nombre || 'Dietética Diagonal Sur',
            compradorCuit: cli1?.cuit_cuil || '30715223344',
            compradorCondicionIva: cli1?.condicion_iva || 'Responsable Inscripto',
            contactoNombre: cli1?.cliente_nombre || 'Martín López',
            contactoWhatsapp: '2216615746',
            contactoEmail: cli1?.email_portal || cli1?.email_facturas || 'compras@diagonalsur.demo.ar',
            entregaDireccion: cli1?.direccion || 'Diagonal 74 N° 1640, La Plata',
            entregaLocalidad: cli1?.localidad || 'La Plata',
            entregaLatitud: cli1?.latitud || -34.91542,
            entregaLongitud: cli1?.longitud || -57.95932,
            cantidadCajas: 3
        });

        // Orden B (2 cajas): PENDIENTE DE PAGO (bloqueada por candado SQL) -> NO aparece en Logística
        const resOrdB = await PoolSvc.crearReservaOrden(client, {
            campanaSlugOrId: campLog.id,
            tipoComprador: cli2 ? 'CLIENTE_B2B' : 'PROSPECTO',
            bunkerClienteId: cli2?.id || null,
            domicilioId: cli2?.dom_id || null,
            compradorRazonSocial: cli2?.razon_social || 'SABORES DE TOLOSA S.A.S.',
            compradorNombreFantasia: cli2?.cliente_nombre || 'Sabores de Tolosa',
            compradorCuit: cli2?.cuit_cuil || '30716889900',
            compradorCondicionIva: cli2?.condicion_iva || 'Responsable Inscripto',
            contactoNombre: cli2?.cliente_nombre || 'Sofía Pérez',
            contactoWhatsapp: '5492215559988',
            contactoEmail: cli2?.email_portal || 'compras@tolosa.demo.ar',
            entregaDireccion: cli2?.direccion || 'Calle 2 N° 540, Tolosa, La Plata',
            entregaLocalidad: cli2?.localidad || 'La Plata',
            entregaLatitud: cli2?.latitud || -34.9012,
            entregaLongitud: cli2?.longitud || -57.9621,
            cantidadCajas: 2
        });

        await PoolSvc.cerrarRondaACobro(client, campLog.id, {}, { id: 2, usuario: 'Tincho' });
        await PoolSvc.validarPagoPorProductor(client, campLog.id, resOrdA.orden.id, {
            accion: 'LIBERAR_PAGO',
            facturaNro: '0001-00000412'
        }, "JAHN S.A.S. (Helnut's)");
        await PoolSvc.registrarEntregaATransportePorProductor(client, campLog.id, {
            cajasDeclaradas: 5,
            observaciones: 'Despacho consolidado Transporte Mostto Guía #M-8821'
        }, "JAHN S.A.S. (Helnut's)");
        await PoolSvc.registrarRecepcionDeposito(client, campLog.id, {
            cajasRecibidas: 5,
            montoFleteRealFinal: 85000,
            observaciones: 'Recepción física en Galpón La Plata — 5 cajas lisas íntegras'
        }, { id: 2, usuario: 'Tincho' });
        await PoolSvc.registrarQcParcialOrden(client, resOrdA.orden.id, [
            { numero_caja_en_orden: 1, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 2, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 3, estado_qc: 'CUARENTENA', motivo_cuarentena: 'Bolsa al vacío con micro-pinchadura detectada en QC' }
        ], { id: 2, usuario: 'Tincho' });
        await PoolSvc.registrarQcParcialOrden(client, resOrdB.orden.id, [
            { numero_caja_en_orden: 1, estado_qc: 'APROBADA' },
            { numero_caja_en_orden: 2, estado_qc: 'APROBADA' }
        ], { id: 2, usuario: 'Tincho' });

        const red = detectarIpLanYTailscale();
        const ipMovil = red.lan || red.tailscale || 'localhost';
        const portLog = Number(process.env.LOGISTICA_PORT || 3005);
        const baseLog = `http://localhost:${portLog}`;
        const baseMovil = `http://${ipMovil}:${portLog}`;
        const baseTailscale = red.tailscale ? `http://${red.tailscale}:${portLog}` : null;
        const codB2bPreview = cli1?.codigo_bunker_cliente || 'CB-0001';

        console.log('\n======================================================================');
        console.log('🌰 SEED PILOTO POOL MAYORISTA B2B — LABORATORIO (etiquetas_pruebas)');
        console.log('======================================================================');
        console.log(`Campaña 1 (Activa) : ${CODIGO_CAMPANA_ACTIVA} (id=${camp.id}) · PUBLICADA (7/10 cajas, máx 15)`);
        console.log(`Campaña 2 (Sim.)   : ${CODIGO_CAMPANA_REVISION} (id=${campSim.id}) · EN_REVISION_LAMDA`);
        console.log(`Campaña 3 (Logíst.): ${CODIGO_CAMPANA_LOGISTICA} (id=${campLog.id}) · EN_DEPOSITO_LAMDA`);
        console.log(`   -> PM-${resOrdA.orden.id} (${resOrdA.orden.codigo_orden}): 2 aprobadas + 1 cuarentena, LIBERADA (lista p/ rutear en Tab Pool)`);
        console.log(`   -> PM-${resOrdB.orden.id} (${resOrdB.orden.codigo_orden}): BLOQUEADA sin pago (demuestra candado SQL / baja por falta de pago)`);
        console.log(`Productor          : JAHN S.A.S. / Helnut's (CUIT mod-11: 30716984520)`);
        console.log('----------------------------------------------------------------------');
        console.log(`1. Torre de Control PC    : ${baseLog}/pages/pool-mayorista.html`);
        console.log(`2. Logística (Ruteo PM-*) : ${baseLog}/pages/dashboard.html`);
        console.log(`3. Cliente B2B Auto-Login : ${baseLog}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2bPreview}`);
        console.log(`4. Celular Wi-Fi / LAN    : ${baseMovil}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2bPreview}`);
        if (baseTailscale && baseTailscale !== baseMovil) {
            console.log(`   Celular Tailscale      : ${baseTailscale}/portal-lab?lab_tab=pool_mayorista&lab_cliente=${codB2bPreview}`);
        }
        console.log(`5. Panel Productor Helnut : ${tokProductor.url_portal}`);
        console.log(`6. Link Transporte Mostto : ${solMostto.acceso_transporte.url_portal}`);
        console.log(`7. Invitación Prospecto   : ${tokInvitacion.url_portal}`);
        console.log(`8. Tracking Prospecto LP  : ${resProspecto.tracking.url_portal}`);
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
