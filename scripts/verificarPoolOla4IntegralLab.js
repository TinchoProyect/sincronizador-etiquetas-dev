#!/usr/bin/env node
'use strict';

/**
 * Suite Integral E2E — Pool Mayorista B2B Ola 4
 * Verifica sobre etiquetas_pruebas y :3005:
 *   Q1: Aislamiento de productores de test (listarProductores excluye tests por defecto)
 *   Q2: Captura multimedia real > 8 MB (JPEG 9.5 MB + video MP4) procesada por sharp().rotate()
 *   Q3: Motor económico de "Dos Bolsillos Independientes" (Modo A y Modo B, 10% / 8% / 6% + atención productor)
 *   Q4: Compulsa con pines exactos (Retiro -> Av. 19 N° 406 La Plata), ventana horaria,
 *       alta al vuelo de transporte habitual y compromiso formal de fechas (dentro/fuera de ventana)
 *   Q5: Auditoría estática Cero wa.me / api.whatsapp.com / mailto:
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const sharp = require('sharp');
const { pool } = require('../src/logistica/config/database');
const { asegurarEsquemaPoolMayorista } = require('../src/logistica/services/poolSchemaService');
const { crearTokenAcceso } = require('../src/logistica/services/poolAuthService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const PoolModo = require('../src/logistica/services/poolModoService');

const BASE = 'http://127.0.0.1:3005';

async function waitForServer(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        try {
            const r = await fetch(`${BASE}/health`);
            if (r.ok) return true;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 400));
    }
    throw new Error('Servidor :3005 no respondió /health a tiempo');
}

async function fetchJson(url, opts = {}) {
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({}));
    return { status: r.status, ok: r.ok, data };
}

(async () => {
    const cleanup = {
        campanaIds: [],
        compulsaIds: [],
        productorIds: [],
        transportistaIds: [],
        archivoIds: []
    };

    try {
        const dbCheck = await pool.query(`SELECT current_database() AS db`);
        assert.strictEqual(dbCheck.rows[0].db, 'etiquetas_pruebas', 'Solo permitido en etiquetas_pruebas');
        await asegurarEsquemaPoolMayorista(pool, { force: true });
        await waitForServer();

        const uniq = Date.now().toString().slice(-6);
        const cfg = await PoolModo.obtenerConfiguracionModoPool(pool);
        assert.strictEqual(cfg.deposito_lamda.direccion, 'Av. 19 N° 406, La Plata, Buenos Aires', 'Q0: dirección oficial Depósito LAMDA');
        assert.strictEqual(cfg.deposito_lamda.horario_recepcion, 'Lunes a Viernes de 08:00 a 15:00 hs', 'Q0: horario oficial recepción LAMDA');
        assert.deepStrictEqual(
            cfg.escala_comision_lamda_default.map(t => t.comision_pct),
            [10, 8, 6],
            'Q0: escala predeterminada recomendada 10% / 8% / 6%'
        );

        // Crear productor sintético de prueba (debe quedar auto-marcado como es_prueba_automatizada = TRUE)
        const prod = await PoolSvc.crearProductor(pool, {
            codigo: `PROD-OLA4-${uniq}`,
            razon_social: 'OLA4 TEST S.A.S.',
            nombre_marca: `Test Ola4 ${uniq}`,
            cuit: `3078${uniq}4`,
            condicion_iva: 'Responsable Inscripto',
            provincia: 'Entre Ríos',
            localidad: 'Gualeguaychú',
            direccion_planta: 'Urquiza 2892, Gualeguaychú',
            banco_nombre: 'Banco Test',
            cbu: '3860001003000088112233',
            alias_bancario: 'OLA4.TEST.MP',
            titular_cuenta: 'OLA4 TEST S.A.S.'
        });
        cleanup.productorIds.push(prod.id);
        assert.strictEqual(prod.es_prueba_automatizada, true, 'Q1: productor test debe auto-marcarse');

        await PoolV2.actualizarAcuerdoMarcoProductor(pool, prod.id, {
            nivel_confianza_cobro: 'NIVEL_2_INMEDIATO',
            puede_publicar_autonomo: true,
            acuerdo_marco_vigente: true,
            comision_default_porcentaje: 8,
            comision_minima_por_caja: 0,
            porcentaje_sena_default: 50
        });

        // ------------------------------------------------------------------
        // Q1: Aislamiento en listarProductores
        // ------------------------------------------------------------------
        const visibles = await PoolSvc.listarProductores(pool);
        assert.strictEqual(visibles.some(p => Number(p.id) === Number(prod.id)), false, 'Q1: productor de test NO debe aparecer en listarProductores()');
        assert.strictEqual(visibles.some(p => /^Test Ola/i.test(p.nombre_marca || '')), false, 'Q1: no debe aparecer ningún Test Ola*');
        const conPruebas = await PoolSvc.listarProductores(pool, { incluirPruebas: true });
        assert.strictEqual(conPruebas.some(p => Number(p.id) === Number(prod.id)), true, 'Q1: con incluirPruebas=true sí aparece');
        console.log('✅ Q1 PASS — Aislamiento definitivo de productores de test en selectores y Modo Espejo');

        // Crear borrador y token productor
        const camp = await PoolV2.crearBorradorViajeProductor(pool, prod.id, {
            producto_nombre: 'Nuez Pecán Ola 4',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            precio_productor_neto_caja: 150000,
            alicuota_iva_producto: 10.5,
            porcentaje_sena: 50,
            visibilidad_campana: 'ENSAYO_PRIVADO',
            modo_contratacion_logistica: 'CONTRATA_PRODUCTOR_CON_COMPULSA'
        });
        cleanup.campanaIds.push(camp.id);

        const tokProd = await crearTokenAcceso(pool, {
            rol: 'PRODUCTOR_PORTAL',
            productorId: prod.id,
            campanaId: camp.id,
            baseUrlOverride: BASE,
            destinatarioLabel: prod.nombre_marca
        });

        // ------------------------------------------------------------------
        // Q2: Subida real de foto > 8 MB (JPEG 9.5 MB) + video MP4 por endpoint público
        // ------------------------------------------------------------------
        const baseJpeg = await sharp({
            create: { width: 1200, height: 900, channels: 3, background: { r: 125, g: 75, b: 35 } }
        }).jpeg({ quality: 92 }).toBuffer();
        const targetSize = 9.5 * 1024 * 1024;
        const paddedJpeg = Buffer.concat([baseJpeg, Buffer.alloc(Math.max(0, targetSize - baseJpeg.length))]);
        assert.ok(paddedJpeg.length > 9 * 1024 * 1024, 'Q2: JPEG de prueba > 9 MB');

        const fdImg = new FormData();
        fdImg.append('archivo', new Blob([paddedJpeg], { type: 'image/jpeg' }), 'camara_planta_9mb.jpg');
        fdImg.append('categoria', 'FOTO_LOTE');
        fdImg.append('campana_id', String(camp.id));
        const upImg = await fetchJson(`${BASE}/api/public/pool/productor/${tokProd.token}/fotos`, {
            method: 'POST',
            body: fdImg
        });
        assert.strictEqual(upImg.status, 201, `Q2 imagen falló: ${JSON.stringify(upImg.data)}`);
        assert.strictEqual(upImg.data.data.mime_type, 'image/webp', 'Q2: debe convertir foto 9.5 MB a WebP liviano');
        assert.ok(Number(upImg.data.data.bytes) < 500 * 1024, 'Q2: WebP resultante debe pesar < 500 KB');
        cleanup.archivoIds.push(upImg.data.data.id);

        // Video MP4 sintético con magic bytes ftypisom
        const mp4Buf = Buffer.concat([
            Buffer.from([0x00, 0x00, 0x00, 0x18]),
            Buffer.from('ftypisom'),
            Buffer.alloc(2048, 0x00)
        ]);
        const fdVid = new FormData();
        fdVid.append('archivo', new Blob([mp4Buf], { type: 'video/mp4' }), 'video_lote_cel.mp4');
        fdVid.append('categoria', 'VIDEO_PRODUCTO');
        fdVid.append('campana_id', String(camp.id));
        const upVid = await fetchJson(`${BASE}/api/public/pool/productor/${tokProd.token}/fotos`, {
            method: 'POST',
            body: fdVid
        });
        assert.strictEqual(upVid.status, 201, `Q2 video falló: ${JSON.stringify(upVid.data)}`);
        cleanup.archivoIds.push(upVid.data.data.id);
        console.log(`✅ Q2 PASS — Foto cruda 9.5 MB → WebP ${upImg.data.data.bytes} B + Video MP4 aceptados`);

        // ------------------------------------------------------------------
        // Q3: Motor de "Dos Bolsillos Independientes" (Modo B y Modo A)
        // ------------------------------------------------------------------
        await PoolOla1.guardarConfiguracionEconomicaOla1(pool, camp.id, {
            visibilidad_campana: 'ENSAYO_PRIVADO',
            modo_facturacion_pool: 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            precio_prod_anticipado_neto: 150000,
            precio_prod_sena_neto: 150000,
            precio_prod_arribo_neto: 150000,
            alicuota_iva_producto: 10.5,
            flete_total_neto: 45000, // 4500/caja en cupo 10
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 15,
            usar_escala_comision_lamda: true,
            escala_comision_lamda_json: cfg.escala_comision_lamda_default,
            atencion_prod_anticipado_pct: 0,
            atencion_prod_volumen_json: []
        }, { id: 1, usuario: 'Suite Ola4' });

        const campEco = (await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1`, [camp.id])).rows[0];
        const ord1 = PoolOla1.calcularPrecioOrdenConBeneficios(campEco, { modalidadPago: 'RESERVA_CON_SENA', cantidadCajas: 1 });
        const ord4 = PoolOla1.calcularPrecioOrdenConBeneficios(campEco, { modalidadPago: 'RESERVA_CON_SENA', cantidadCajas: 4 });
        const ord6 = PoolOla1.calcularPrecioOrdenConBeneficios(campEco, { modalidadPago: 'RESERVA_CON_SENA', cantidadCajas: 6 });

        assert.strictEqual(ord1.comision_pct_lamda_aplicada, 10);
        assert.strictEqual(ord4.comision_pct_lamda_aplicada, 8);
        assert.strictEqual(ord6.comision_pct_lamda_aplicada, 6);
        assert.ok(ord1.precio_unitario_final > ord4.precio_unitario_final && ord4.precio_unitario_final > ord6.precio_unitario_final,
            'Q3: precio consolidado al comprador debe bajar de 1→4→6 cajas');
        // En Modo B: el neto por caja del productor SIEMPRE es $150.000 exactos!
        assert.strictEqual(ord1.monto_facturable_productor_neto / 1, 150000);
        assert.strictEqual(ord4.monto_facturable_productor_neto / 4, 150000);
        assert.strictEqual(ord6.monto_facturable_productor_neto / 6, 150000);

        // Ahora activar atención voluntaria del productor (3% pago 100% anticipado + 4% desde 6 cajas)
        const simDual = PoolOla1.calcularEstructuraEconomicaOla1({
            precioProdAnticipadoNeto: 150000,
            pesoNetoCajaKg: 10,
            alicuotaIvaProducto: 10.5,
            fleteTotalNeto: 45000,
            cupoBaseProrrateoCajas: 10,
            modoFacturacion: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            usarEscalaComisionLamda: true,
            escalaComisionLamda: cfg.escala_comision_lamda_default,
            atencionProdAnticipadoPct: 3,
            atencionProdVolumen: [{ min_cajas: 6, descuento_neto_pct: 4 }]
        });
        assert.strictEqual(simDual.escalon_sena.productor_neto_caja, 150000, 'Q3: Seña base productor = 150000');
        assert.strictEqual(simDual.escalon_anticipado.productor_neto_caja, 145500, 'Q3: Anticipado -3% productor = 145500');
        assert.strictEqual(simDual.tabla_precios_por_tramo.length, 3, 'Q3: tabla 3 tramos 1-2, 3-5, 6+');
        assert.strictEqual(simDual.tabla_precios_por_tramo[2].productor_neto_caja_sena, 144000, 'Q3: 6+ cj aplica -4% solo al neto del productor');
        assert.strictEqual(simDual.tabla_precios_por_tramo[2].comision_lamda_pct, 6, 'Q3: 6+ cj aplica 6% gestión LAMDA');
        console.log('✅ Q3 PASS — Dos Bolsillos (10% / 8% / 6% + atención productor) sin erosión cruzada');

        // ------------------------------------------------------------------
        // Q4: Compulsa con pines exactos, ventana horaria y compromiso de fechas
        // ------------------------------------------------------------------
        const openComp = await fetchJson(`${BASE}/api/public/pool/productor/${tokProd.token}/ficha`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                accion: 'ABRIR_COMPULSA_FLETE',
                campana_id: camp.id,
                origen_direccion: 'Urquiza 2892, Gualeguaychú',
                origen_lat: -33.0094,
                origen_lng: -58.5172,
                origen_referencia_acceso: 'Portón norte · autoelevador',
                ventana_retiro_desde: '2027-01-10',
                ventana_retiro_hasta: '2027-01-15',
                ventana_retiro_horario: 'Lun a Vie 07:30 a 15:30 hs'
            })
        });
        assert.strictEqual(openComp.status, 201, `Q4 abrir compulsa falló: ${JSON.stringify(openComp.data)}`);
        const comp = openComp.data.data.compulsa;
        cleanup.compulsaIds.push(comp.id);
        assert.strictEqual(comp.destino_direccion, 'Av. 19 N° 406, La Plata, Buenos Aires', 'Q4: destino default Av. 19 N° 406');
        assert.strictEqual(comp.destino_horario_recepcion, 'Lunes a Viernes de 08:00 a 15:00 hs', 'Q4: horario default recepción');

        const invRes = await fetchJson(`${BASE}/api/public/pool/productor/${tokProd.token}/ficha`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                accion: 'INVITAR_TRANSPORTES_COMPULSA',
                compulsa_id: comp.id,
                transportistas: [
                    { nombre_transporte: `Expreso Habitual ${uniq}`, telefono_whatsapp: '5493446111222', crear_en_padron: true },
                    { nombre_transporte: `Expreso Comparativo ${uniq}`, telefono_whatsapp: '5493446333444', crear_en_padron: true }
                ],
                tramo_cotizado: 'RUTA_COMPLETA'
            })
        });
        assert.strictEqual(invRes.status, 201, `Q4 invitar falló: ${JSON.stringify(invRes.data)}`);
        const invs = invRes.data.data.invitaciones;
        assert.strictEqual(invs.length, 2);
        for (const i of invs) {
            if (i.cotizacion?.transportista_id) cleanup.transportistaIds.push(i.cotizacion.transportista_id);
        }

        // Verificar vista pública del transporte con los 2 pines y ventana
        const vt1 = await fetchJson(`${BASE}/api/public/pool/transporte/${invs[0].acceso_transporte.token}`);
        assert.strictEqual(vt1.status, 200);
        assert.strictEqual(vt1.data.data.despacho_tecnico.origen_lat, -33.0094);
        assert.strictEqual(vt1.data.data.despacho_tecnico.destino_lat, -34.918594);

        // Transporte 1 cotiza DENTRO de ventana (2027-01-12 -> 2027-01-14)
        const cot1 = await fetchJson(`${BASE}/api/public/pool/transporte/${invs[0].acceso_transporte.token}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tarifa_base_neta: 80000,
                alicuota_iva: 21,
                modalidad_origen: 'RETIRO_EN_PLANTA',
                modalidad_destino: 'PUERTA_DEPOSITO_LAMDA_LP',
                fecha_retiro_comprometida: '2027-01-12',
                horario_retiro_estimado: '08:30 a 11:30 hs',
                fecha_entrega_estimada: '2027-01-14'
            })
        });
        assert.strictEqual(cot1.status, 200);
        assert.strictEqual(cot1.data.data.cumple_ventana_retiro, true);

        // Transporte 2 cotiza FUERA de ventana (2027-01-20 -> 2027-01-22)
        const cot2 = await fetchJson(`${BASE}/api/public/pool/transporte/${invs[1].acceso_transporte.token}/cotizar`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                tarifa_base_neta: 72000,
                alicuota_iva: 21,
                modalidad_origen: 'RETIRO_EN_PLANTA',
                modalidad_destino: 'PUERTA_DEPOSITO_LAMDA_LP',
                fecha_retiro_comprometida: '2027-01-20',
                fecha_entrega_estimada: '2027-01-22'
            })
        });
        assert.strictEqual(cot2.status, 200);
        assert.strictEqual(cot2.data.data.cumple_ventana_retiro, false);
        console.log('✅ Q4 PASS — Compulsa con pines Retiro → Av. 19 N° 406, ventana horaria y detección dentro/fuera de fecha');

        // ------------------------------------------------------------------
        // Q5: Auditoría estática Cero wa.me / api.whatsapp.com / mailto:
        // ------------------------------------------------------------------
        const filesCheck = [
            'b2b-portal/src/components/PoolMediaCaptureBar.jsx',
            'b2b-portal/src/components/PoolMapaRutaCompulsa.jsx',
            'b2b-portal/src/pages/PoolProductorPublico.jsx',
            'b2b-portal/src/pages/PoolTransportePublico.jsx',
            'src/logistica/js/pool-mayorista.js',
            'src/logistica/services/poolOla1Service.js',
            'src/logistica/services/poolCompulsaTransporteService.js'
        ];
        const forbiddenRe = /(?:wa\.me\/|api\.whatsapp\.com|mailto:)/i;
        for (const rel of filesCheck) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
            assert.strictEqual(forbiddenRe.test(content), false, `Q5: Enlace prohibido detectado en ${rel}`);
        }
        console.log('✅ Q5 PASS — Cero wa.me / api.whatsapp.com / mailto: en todos los archivos Ola 4');

        console.log('\n🎉 SUITE OLA 4 INTEGRAL: Q1..Q5 PASS (5/5)');
    } finally {
        const clientClean = await pool.connect().catch(() => null);
        if (clientClean) {
            try {
                await clientClean.query('BEGIN');
                await clientClean.query(`SET LOCAL lamda.pool_demo_reset = 'etiquetas_pruebas'`);
                if (cleanup.campanaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_eventos_auditoria WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_archivos WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`UPDATE public.pool_campanas SET cotizacion_flete_aprobada_id = NULL, compulsa_flete_activa_id = NULL WHERE id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_campana_cupos WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                }
                if (cleanup.compulsaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_eventos_auditoria WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`UPDATE public.pool_flete_compulsas SET cotizacion_tramo1_id = NULL, cotizacion_tramo2_id = NULL WHERE id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_flete_cotizaciones WHERE compulsa_id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                    await clientClean.query(`DELETE FROM public.pool_flete_compulsas WHERE id = ANY($1::bigint[])`, [cleanup.compulsaIds]);
                }
                if (cleanup.campanaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_flete_cotizaciones WHERE campana_id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                    await clientClean.query(`DELETE FROM public.pool_campanas WHERE id = ANY($1::bigint[])`, [cleanup.campanaIds]);
                }
                if (cleanup.productorIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_tokens_acceso WHERE productor_id = ANY($1::bigint[])`, [cleanup.productorIds]);
                    await clientClean.query(`DELETE FROM public.pool_productores WHERE id = ANY($1::bigint[])`, [cleanup.productorIds]);
                }
                if (cleanup.transportistaIds.length > 0) {
                    await clientClean.query(`DELETE FROM public.pool_transportistas WHERE id = ANY($1::bigint[])`, [cleanup.transportistaIds]);
                }
                await clientClean.query('COMMIT');
            } catch (e) {
                await clientClean.query('ROLLBACK').catch(() => {});
                console.warn('⚠️ Cleanup parcial Ola4:', e.message);
            } finally {
                clientClean.release();
            }
        }
        await pool.end();
    }
})().catch((err) => {
    console.error('❌ FALLO SUITE OLA 4:', err);
    process.exit(1);
});
