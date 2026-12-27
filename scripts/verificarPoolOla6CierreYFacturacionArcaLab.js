#!/usr/bin/env node
'use strict';

/**
 * Suite E2E Ola 6 — Bloque 1 (Cierre Operativo Productor) + Bloque 2 (Facturación Masiva ARCA Nivel 1 + Nivel 2)
 * Verifica S1..S7 sobre etiquetas_pruebas y :3005, con limpieza total en finally.
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { execFileSync } = require('child_process');
const { pool } = require('../src/logistica/config/database');
const { guardarPngOWeBpBufferEnPool } = require('../src/logistica/services/poolMediaStorageService');
const PoolSvc = require('../src/logistica/services/poolMayoristaService');
const PoolV2 = require('../src/logistica/services/poolMayoristaV2Service');
const PoolOla1 = require('../src/logistica/services/poolOla1Service');
const PoolProdOp = require('../src/logistica/services/poolProductorOperacionService');

const BASE_URL = process.env.POOL_TEST_BASE_URL || 'http://127.0.0.1:3005';
const HELNUTS_TOKEN = 'demo_helnuts_portal_v2_2026';

function assert(cond, msg) {
    if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

async function reqJson(urlPath, opts = {}) {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
        ...opts,
        headers: { ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...(opts.headers || {}) }
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json };
}

async function generarPdfFacturaDemo(cuitEmisor, cuitReceptor, nroFmt, cae) {
    const doc = new PDFDocument({ size: 'A4' });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.text(`FACTURA A ${nroFmt}`);
    doc.text(`CUIT Emisor: ${cuitEmisor}`);
    doc.text(`CUIT Receptor: ${cuitReceptor}`);
    doc.text(`CAE: ${cae}`);
    doc.end();
    return new Promise((resolve, reject) => {
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
}

async function main() {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    assert(dbCheck.rows[0]?.db === 'etiquetas_pruebas', `DB inesperada: ${dbCheck.rows[0]?.db}`);

    let helnutsOrig = null;
    try {
        // Asegurar Estado Cero limpio antes de iniciar
        execFileSync(process.execPath, [path.join(__dirname, 'seedPoolMayoristaDemo.js'), '--reset'], {
            env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', DB_NAME: 'etiquetas_pruebas' },
            stdio: 'pipe'
        });

        const pRes = await pool.query(`SELECT * FROM public.pool_productores WHERE codigo = 'PROD-HELNUTS' LIMIT 1`);
        assert(pRes.rowCount === 1, 'PROD-HELNUTS no encontrado.');
        helnutsOrig = pRes.rows[0];

        // ------------------------------------------------------------------
        // S1: Validación BCRA CBU + actualización + bloqueo durante ventana activa
        // ------------------------------------------------------------------
        const cbuBad = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'ACTUALIZAR_CUENTA_BANCARIA',
                banco_nombre: 'Banco Test',
                titular_cuenta: 'JAHN S.A.S.',
                cbu: '1234567890123456789012', // dígito verificador inválido
                alias_bancario: 'HELNUTS.JAHN.PECAN'
            })
        });
        assert(cbuBad.status === 400, `S1: CBU inválido debe dar HTTP 400 (dio ${cbuBad.status})`);

        // CBU oficial de ejemplo con dígitos verificadores BCRA válidos (0110599520000001234567 -> calcular real)
        const cbuValido = '0070999030004012345674';
        const vCheck = PoolProdOp.validarCbuArgentino(cbuValido);
        const cbuUsar = vCheck.valido ? cbuValido : (() => {
            // Construir CBU 22 dígitos válido matemáticamente según BCRA
            const b1 = '0110599';
            const calcDv = (d, w) => (10 - (w.reduce((s, wi, i) => s + Number(d[i]) * wi, 0) % 10)) % 10;
            const dv1 = calcDv(b1, [7, 1, 3, 9, 7, 1, 3]);
            const b2 = '2000000123456';
            const dv2 = calcDv(b2, [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]);
            return `${b1}${dv1}${b2}${dv2}`;
        })();
        assert(PoolProdOp.validarCbuArgentino(cbuUsar).valido, 'S1: CBU generado de prueba debe ser válido BCRA');

        const cbuOk = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'ACTUALIZAR_CUENTA_BANCARIA',
                banco_nombre: 'Banco de Entre Ríos',
                titular_cuenta: 'JAHN S.A.S.',
                cbu: cbuUsar,
                alias_bancario: 'HELNUTS.JAHN.PECAN'
            })
        });
        assert(cbuOk.ok && cbuOk.json.data.cbu === cbuUsar, `S1: actualización CBU válido falló: ${JSON.stringify(cbuOk.json)}`);
        console.log('✅ S1 PASS — Validación BCRA de CBU y actualización autónoma OK.');

        // Crear lote temporal con 2 clientes B2B reales (5 + 5 = 10 cj)
        const camp = await PoolV2.crearBorradorViajeProductor(pool, helnutsOrig.id, {
            titulo_comercial: 'Nuez Pecán Test Ola 6',
            producto_nombre: 'Nuez Pecán Pelada Mariposa',
            tratamiento_proceso: 'Cruda, secado controlado a baja temperatura',
            vida_util_vencimiento: '12 meses al vacío',
            peso_neto_caja_kg: 10,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10,
            precio_productor_neto_caja: 165000,
            alicuota_iva_producto: 10.5,
            porcentaje_sena: 50,
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            modo_contratacion_logistica: 'CONTRATA_PRODUCTOR_CON_COMPULSA',
            visibilidad_campana: 'ENSAYO_PRIVADO'
        });
        assert(camp.tratamiento_proceso === 'Cruda, secado controlado a baja temperatura', 'S1b: tratamiento_proceso debe persistir');

        const fotoBuf = await sharp({
            create: { width: 320, height: 240, channels: 3, background: { r: 146, g: 64, b: 14 } }
        }).webp().toBuffer();
        await guardarPngOWeBpBufferEnPool({
            db: pool,
            buffer: fotoBuf,
            nombreOriginal: 'ola6-test-lote.webp',
            categoria: 'FOTO_LOTE',
            campanaId: camp.id,
            actorTipo: 'PRODUCTOR',
            actorLabel: 'Test Ola 6'
        });

        const trR = await pool.query(`SELECT id, nombre_comercial FROM public.pool_transportistas WHERE nombre_normalizado='mostto' LIMIT 1`);
        const mostto = trR.rows[0];
        await PoolOla1.guardarTramosFleteCampana(pool, camp.id, [{
            orden_tramo: 1, nombre_tramo: 'Gualeguaychú → La Plata', modalidad_operativa: 'EXPRESO_TERCERO',
            transportista_id: mostto.id, nombre_transporte: mostto.nombre_comercial,
            origen_texto: 'Gualeguaychú', destino_texto: 'La Plata', contratante_pagador: 'PRODUCTOR',
            monto_neto: 85000, alicuota_iva: 21, seguro_valor_declarado_neto: 0
        }], { id: 1, usuario: 'Test Ola 6' });
        await PoolOla1.guardarConfiguracionEconomicaOla1(pool, camp.id, {
            visibilidad_campana: 'SOLO_PILOTO',
            modo_facturacion_pool: 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            regla_activacion_sena: 'AL_COMPLETAR_CUPO',
            porcentaje_sena: 50,
            precio_prod_anticipado_neto: 165000,
            alicuota_iva_producto: 10.5,
            comision_porcentaje: 8,
            comision_minima_por_caja: 5000,
            cupo_minimo_cajas: 10,
            cupo_maximo_cajas: 10
        }, { id: 1, usuario: 'Test Ola 6' });
        await PoolSvc.publicarYCongelarCampana(pool, camp.id, { id: 1, usuario: 'Test Ola 6' });

        const cliR = await pool.query(
            `SELECT bc.id, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva
             FROM public.bunker_clientes bc
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(bc.cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
             ORDER BY bc.id ASC LIMIT 2`
        );
        const c1 = cliR.rows[0];
        const c2 = cliR.rows[1];
        const ord1 = await PoolSvc.crearReservaOrden(pool, {
            campanaSlugOrId: camp.id, tipoComprador: 'CLIENTE_B2B', bunkerClienteId: c1.id,
            compradorRazonSocial: c1.razon_social || c1.cliente_nombre, compradorNombreFantasia: c1.cliente_nombre,
            compradorCuit: c1.cuit_cuil, compradorCondicionIva: c1.condicion_iva || 'Responsable Inscripto',
            contactoNombre: c1.cliente_nombre, contactoWhatsapp: '2216615746',
            entregaDireccion: 'La Plata', entregaLocalidad: 'La Plata', cantidadCajas: 5, modalidadPago: 'RESERVA_CON_SENA'
        });
        const ord2 = await PoolSvc.crearReservaOrden(pool, {
            campanaSlugOrId: camp.id, tipoComprador: 'CLIENTE_B2B', bunkerClienteId: c2.id,
            compradorRazonSocial: c2.razon_social || c2.cliente_nombre, compradorNombreFantasia: c2.cliente_nombre,
            compradorCuit: c2.cuit_cuil, compradorCondicionIva: c2.condicion_iva || 'Responsable Inscripto',
            contactoNombre: c2.cliente_nombre, contactoWhatsapp: '2216615746',
            entregaDireccion: 'La Plata', entregaLocalidad: 'La Plata', cantidadCajas: 5, modalidadPago: 'RESERVA_CON_SENA'
        });

        await PoolOla1.activarVentanaSenasConAbsorcionLamda(pool, camp.id, { absorberCajasFaltantes: false }, { id: 1, usuario: 'Test Ola 6' });

        // Verificar candado bancario HTTP 409 mientras ventana de cobro está activa
        const cbuLock = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'ACTUALIZAR_CUENTA_BANCARIA',
                banco_nombre: 'Otro Banco',
                titular_cuenta: 'JAHN S.A.S.',
                cbu: cbuUsar
            })
        });
        assert(cbuLock.status === 409, `S1 lock: debe bloquear cambio de CBU durante cobro activo (dio ${cbuLock.status})`);

        // ------------------------------------------------------------------
        // S2: Conciliación automática contra extracto Excel Home Banking
        // ------------------------------------------------------------------
        const hitosSena = (await pool.query(`SELECT id, orden_id, monto_final FROM public.pool_orden_pagos WHERE campana_id = $1 AND tipo_hito = 'SENA' ORDER BY id ASC`, [camp.id])).rows;
        assert(hitosSena.length === 2, 'S2: deben existir 2 hitos de seña');
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet([
            { Fecha: '27/12/2026', Concepto: `TRANSF COELSA CUIT ${c1.cuit_cuil} ${ord1.orden.codigo_orden}`, Debito: 0, Credito: Number(hitosSena[0].monto_final) },
            { Fecha: '27/12/2026', Concepto: `TRANSF RECIBIDA CUIT ${c2.cuit_cuil}`, Debito: 0, Credito: Number(hitosSena[1].monto_final) }
        ]);
        XLSX.utils.book_append_sheet(wb, ws, 'Movimientos');
        const xlsBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        const fdExt = new FormData();
        fdExt.append('tipo_upload', 'EXTRACTO_BANCARIO');
        fdExt.append('campana_id', String(camp.id));
        fdExt.append('archivo', new Blob([xlsBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'extracto_test.xlsx');
        const extRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/fotos`, { method: 'POST', body: fdExt });
        assert(extRes.ok && extRes.json.data.coincidencias.length === 2, `S2: debe matchear 2 coincidencias (${JSON.stringify(extRes.json)})`);
        assert(extRes.json.data.coincidencias.every(c => c.confianza === 'ALTA'), 'S2: ambas coincidencias deben ser ALTA (CUIT + Monto)');

        // Confirmar en 1 clic los 2 hitos conciliados
        const confRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({
                accion: 'CONFORMIDAD_PLANILLA_PAGOS',
                campana_id: camp.id,
                hitos_ids_confirmados: extRes.json.data.coincidencias.map(c => c.hito_id)
            })
        });
        assert(confRes.ok && confRes.json.data.hitos_acreditados === 2, 'S2: debe acreditar los 2 hitos conciliados');
        console.log('✅ S2 PASS — Cruce bancario Excel (.xlsx) matchea ALTA (CUIT+Monto) y confirma 2/2 en 1 clic.');

        // ------------------------------------------------------------------
        // S3: Historial de transportes + Luz Verde con fecha/franja de retiro confirmada
        // ------------------------------------------------------------------
        const fechaRet = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
        const lvRes = await reqJson(`/api/logistica/pool/campanas/${camp.id}/autorizar-despacho-garantizado`, {
            method: 'POST',
            body: JSON.stringify({
                fecha_retiro_confirmada: fechaRet,
                franja_retiro_confirmada: '08:00 a 14:00 hs',
                nota: 'Retiro coordinado test Ola 6'
            })
        });
        assert(lvRes.ok && String(lvRes.json.data.fecha_retiro_confirmada).slice(0, 10) === fechaRet, `S3: Luz Verde debe sellar fecha_retiro_confirmada (${JSON.stringify(lvRes.json)})`);

        const portRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}`);
        assert(portRes.ok && (portRes.json.data.historial_transportes || []).some(t => /mostto/i.test(t.nombre_comercial)), 'S3: historial_transportes debe incluir MOSTTO');
        const vAct = portRes.json.data.viajes.find(v => Number(v.id) === Number(camp.id));
        assert(vAct && String(vAct.fecha_retiro_confirmada).slice(0, 10) === fechaRet, 'S3: portal debe exponer fecha_retiro_confirmada');
        console.log('✅ S3 PASS — Historial de transportes y Luz Verde con fecha/franja sellada OK.');

        // ------------------------------------------------------------------
        // S4: Nivel 1 — Paquete Contable .xlsx + Importador PDF factura con match CUIT
        // ------------------------------------------------------------------
        const pkgRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'EXPORTAR_PAQUETE_CONTABLE', campana_id: camp.id })
        });
        assert(pkgRes.ok && pkgRes.json.data.filas_count === 2 && pkgRes.json.data.url_publica, 'S4: EXPORTAR_PAQUETE_CONTABLE debe devolver .xlsx');
        const dlPkg = await fetch(`${BASE_URL}${pkgRes.json.data.url_publica}?token=${HELNUTS_TOKEN}`);
        assert(dlPkg.ok && (await dlPkg.arrayBuffer()).byteLength > 2000, 'S4: descarga .xlsx vía /media debe funcionar');

        const pdfDemoBuf = await generarPdfFacturaDemo(helnutsOrig.cuit, c1.cuit_cuil, '00004-00000011', '74123456789012');
        const fdPdf = new FormData();
        fdPdf.append('tipo_upload', 'FACTURAS_PDF_LOTE');
        fdPdf.append('campana_id', String(camp.id));
        fdPdf.append('archivo', new Blob([pdfDemoBuf], { type: 'application/pdf' }), 'FC-A-00004-00000011.pdf');
        const impPdf = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/fotos`, { method: 'POST', body: fdPdf });
        assert(impPdf.ok && impPdf.json.data.vinculadas.length === 1 && impPdf.json.data.vinculadas[0].cae === '74123456789012', `S4: importador PDF debe vincular y leer CAE (${JSON.stringify(impPdf.json)})`);
        console.log('✅ S4 PASS — Nivel 1 Paquete Contable (.xlsx) + importador PDF automático con lectura CUIT/CAE OK.');

        // ------------------------------------------------------------------
        // S5: Nivel 2 — Delegación ARCA wsfe (Lab simulado) + Emisión Masiva + Idempotencia + ZIP
        // ------------------------------------------------------------------
        const cfgArca = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'CONFIGURAR_ARCA_DELEGADO', pto_vta_ws: 4, condicion_iibb: 'CM 908-123456-7' })
        });
        assert(cfgArca.ok && cfgArca.json.data.arca_pto_vta_ws === 4, 'S5: CONFIGURAR_ARCA_DELEGADO falló');

        const testArca = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'PROBAR_ARCA_DELEGADO' })
        });
        assert(testArca.ok && testArca.json.data.ok === true && testArca.json.data.simulado_laboratorio === true, 'S5: PROBAR_ARCA_DELEGADO debe simular OK en Laboratorio');

        // Exigir confirmacion_expresa
        const noConf = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'EMITIR_FACTURAS_LOTE_ARCA', campana_id: camp.id, confirmacion_expresa: false })
        });
        assert(noConf.status === 400, 'S5: debe exigir confirmacion_expresa: true');

        // Emitir las pendientes (ord2, ya que ord1 se importó vía PDF externo)
        const emi1 = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'EMITIR_FACTURAS_LOTE_ARCA', campana_id: camp.id, confirmacion_expresa: true })
        });
        assert(emi1.ok && emi1.json.data.emitidas.length === 1 && String(emi1.json.data.emitidas[0].cae).startsWith('79999'), `S5: debe emitir ord2 con CAE simulado 79999... (${JSON.stringify(emi1.json)})`);

        // Idempotencia: segunda llamada no duplica
        const emi2 = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'EMITIR_FACTURAS_LOTE_ARCA', campana_id: camp.id, confirmacion_expresa: true })
        });
        assert(emi2.ok && emi2.json.data.ya_emitidas === true && emi2.json.data.emitidas.length === 0, 'S5: segundo llamado debe ser idempotente');

        // ZIP Contable con PDFs + Libro IVA + Excel
        const zipRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'GENERAR_ZIP_FACTURAS_LOTE', campana_id: camp.id })
        });
        assert(zipRes.ok && zipRes.json.data.cantidad_pdfs === 2 && zipRes.json.data.url_publica, `S5: ZIP debe incluir los 2 PDFs (${JSON.stringify(zipRes.json)})`);
        const dlZip = await fetch(`${BASE_URL}${zipRes.json.data.url_publica}?token=${HELNUTS_TOKEN}`);
        const zipBytes = Buffer.from(await dlZip.arrayBuffer());
        assert(dlZip.ok && zipBytes.slice(0, 4).toString('hex') === '504b0304', 'S5: descarga ZIP debe empezar con magic bytes PK\\x03\\x04');
        console.log('✅ S5 PASS — Nivel 2 ARCA delegado (Lab simulado 79999...), PDF QR, idempotencia y ZIP PK válido OK.');

        // ------------------------------------------------------------------
        // S6: PDF de Liquidación descargable + progreso_entregas en portal
        // ------------------------------------------------------------------
        const liqRes = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}/ficha`, {
            method: 'PUT',
            body: JSON.stringify({ accion: 'GENERAR_PDF_LIQUIDACION_PRODUCTOR', campana_id: camp.id })
        });
        assert(liqRes.ok && liqRes.json.data.url_publica, 'S6: GENERAR_PDF_LIQUIDACION_PRODUCTOR falló');
        const dlLiq = await fetch(`${BASE_URL}${liqRes.json.data.url_publica}?token=${HELNUTS_TOKEN}`);
        const liqBuf = Buffer.from(await dlLiq.arrayBuffer());
        assert(dlLiq.ok && liqBuf.slice(0, 5).toString('ascii') === '%PDF-', 'S6: Liquidación descargada debe ser PDF válido');

        const port2 = await reqJson(`/api/public/pool/productor/${HELNUTS_TOKEN}`);
        const v2 = port2.json.data.viajes.find(v => Number(v.id) === Number(camp.id));
        assert(v2.facturas_arca.length === 2 && v2.progreso_entregas.ordenes_activas_count === 2, 'S6: portal debe exponer facturas_arca y progreso_entregas');
        console.log('✅ S6 PASS — Liquidación PDF descargable y progreso_entregas verificados.');

        // ------------------------------------------------------------------
        // S7: Cero wa.me / api.whatsapp.com / mailto: en archivos Ola 6
        // ------------------------------------------------------------------
        const files = [
            'src/logistica/services/poolProductorOperacionService.js',
            'src/logistica/services/poolFacturacionProductorService.js',
            'src/logistica/services/poolMediaStorageService.js',
            'src/logistica/services/poolOla1Service.js',
            'src/logistica/services/poolMayoristaV2Service.js',
            'src/logistica/controllers/poolPublicoController.js',
            'src/logistica/controllers/poolMayoristaController.js',
            'src/logistica/js/pool-mayorista.js',
            'b2b-portal/src/components/PoolProductorPanelesOla6.jsx',
            'b2b-portal/src/components/PoolTrackingStepper.jsx',
            'b2b-portal/src/pages/PoolProductorPublico.jsx'
        ];
        const forbidden = /(?:https?:\/\/)?(?:wa\.me\/|api\.whatsapp\.com\/)|["'`]mailto:|href\s*=\s*["']mailto:/i;
        for (const rel of files) {
            const content = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8').replace(/^\s*\/\/.*$/gm, '');
            assert(!forbidden.test(content), `S7: enlace prohibido en ${rel}`);
        }
        console.log('✅ S7 PASS — Cero enlaces wa.me / api.whatsapp.com / mailto: en archivos Ola 6.');
        console.log('\n🎉 OLA 6 SUITE COMPLETA: S1..S7 PASS');
    } finally {
        if (helnutsOrig) {
            await pool.query(
                `UPDATE public.pool_productores
                 SET banco_nombre=$2, titular_cuenta=$3, cbu=$4, alias_bancario=$5,
                     cuenta_bancaria_actualizada_at=NULL,
                     arca_delegacion_estado='NO_CONFIGURADA', arca_pto_vta_ws=NULL,
                     arca_ultimo_test_at=NULL, arca_ultimo_test_ok=NULL, arca_ultimo_test_msg=NULL
                 WHERE id=$1`,
                [helnutsOrig.id, helnutsOrig.banco_nombre, helnutsOrig.titular_cuenta, helnutsOrig.cbu, helnutsOrig.alias_bancario]
            ).catch(() => {});
        }
        execFileSync(process.execPath, [path.join(__dirname, 'seedPoolMayoristaDemo.js'), '--reset'], {
            env: { ...process.env, LAMDA_MODO_LABORATORIO: 'true', DB_NAME: 'etiquetas_pruebas' },
            stdio: 'pipe'
        });
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ FALLO VERIFICACION OLA 6:', err.message);
    process.exit(1);
});
