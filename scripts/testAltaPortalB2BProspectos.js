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
const crm = require('../src/services/crmWhatsappDbService');

function construirCuitValido(prefijo8YTipo) {
    const base = String(prefijo8YTipo).replace(/\D/g, '').slice(0, 10).padEnd(10, '0');
    const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let suma = 0;
    for (let i = 0; i < 10; i++) suma += parseInt(base[i], 10) * pesos[i];
    const resto = suma % 11;
    let dv = 11 - resto;
    if (dv === 11) dv = 0;
    if (dv === 10) dv = 9;
    return `${base}${dv}`;
}

async function run() {
    let okCount = 0;
    const pass = (msg) => { okCount++; console.log(`  ✅ ${msg}`); };

    const testCuit = construirCuitValido('3079999981');
    const testPhoneRaw = '2219988776';
    const testPhoneCanon = '5492219988776';
    const testEmail = 'test-alta-b2b-lab@example.org';
    const testIp = '10.250.250.99';
    const unknownPhone = '2219991122';
    const unknownPhoneCanon = '5492219991122';

    let createdProspectoId = null;
    let createdBunkerId = null;
    let createdLomasId = null;

    try {
        console.log('🧪 Iniciando tests E2E Pre-Alta Portal B2B en etiquetas_pruebas...');
        b2bAlta._resetRateLimitParaTests();

        // 1. Esquema idempotente
        await b2bAlta.asegurarEsquemaSolicitudesAltaB2B(pool);
        const colsRes = await pool.query(`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'bunker_prospectos'
              AND column_name IN ('cuit_cuil', 'razon_social', 'condicion_iva')
        `);
        assert.strictEqual(colsRes.rowCount, 3, 'Faltan columnas fiscales en bunker_prospectos');
        pass('Esquema bunker_prospectos (cuit_cuil, razon_social, condicion_iva) y portal_b2b_intentos_no_cliente asegurados');

        // 2. Validación Módulo 11
        assert.strictEqual(b2bAlta.validarCuitArgentino(testCuit).valido, true);
        assert.strictEqual(b2bAlta.validarCuitArgentino('20123456780').valido, false);
        pass('Validación Módulo 11 de CUIT correcta');

        // 2b. Lookup público dedicado /api/b2b/lookup-cuit/:cuit (sin filtrar datos ni contactar WSAA en Lab)
        await assert.rejects(
            () => b2bAlta.consultarCuitParaAltaB2B({ dbPool: pool, cuit: '20123456780', ipOrigen: testIp }),
            (e) => e.statusCode === 400
        );
        const lkSintetico = await b2bAlta.consultarCuitParaAltaB2B({ dbPool: pool, cuit: testCuit, ipOrigen: testIp });
        assert.strictEqual(lkSintetico.success, true);
        assert.strictEqual(lkSintetico.es_cliente_b2b_existente, false);
        assert.strictEqual(lkSintetico.arca, null, 'En Lab consultarCuitParaAltaB2B no debe contactar WSAA');
        pass('consultarCuitParaAltaB2B valida CUIT y no contacta WSAA en Laboratorio');

        // 3. Intento 404 en solicitarAccesoWhatsapp -> registra portal_b2b_intentos_no_cliente
        let threw404 = false;
        try {
            await b2bWa.solicitarAccesoWhatsapp({
                dbPool: pool,
                supabaseAdmin: null,
                identificador: unknownPhone,
                ipOrigen: testIp
            });
        } catch (err) {
            threw404 = true;
            assert.strictEqual(err.statusCode, 404);
            assert.strictEqual(err.code, 'CLIENTE_NO_ENCONTRADO');
            assert.strictEqual(err.tipo_identificador, 'TELEFONO');
            assert.strictEqual(err.identificador_normalizado, unknownPhoneCanon);
        }
        assert.strictEqual(threw404, true, 'Debió lanzar 404 para teléfono inexistente');
        // Esperar inserción fire-and-forget
        await new Promise((r) => setTimeout(r, 250));
        const intRes = await pool.query(
            `SELECT * FROM public.portal_b2b_intentos_no_cliente WHERE identificador_normalizado = $1`,
            [unknownPhoneCanon]
        );
        assert.ok(intRes.rowCount >= 1, 'No se registró el intento no-cliente en BD');
        pass('404 CLIENTE_NO_ENCONTRADO registra silenciosamente en portal_b2b_intentos_no_cliente');

        // 4. Validaciones obligatorias (CUIT inválido y falta tipo_negocio)
        await assert.rejects(
            () => b2bAlta.recibirSolicitudAltaProspecto({
                dbPool: pool,
                payload: { cuit: '20123456780', tipo_negocio: 'Panadería / Pastelería', nombre_fantasia: 'Test', contacto_nombre: 'Ana', telefono_whatsapp: testPhoneRaw, localidad: 'La Plata' },
                ipOrigen: testIp
            }),
            (e) => e.statusCode === 400
        );
        await assert.rejects(
            () => b2bAlta.recibirSolicitudAltaProspecto({
                dbPool: pool,
                payload: { cuit: testCuit, tipo_negocio: '', nombre_fantasia: 'Test', contacto_nombre: 'Ana', telefono_whatsapp: testPhoneRaw, localidad: 'La Plata' },
                ipOrigen: testIp
            }),
            (e) => e.statusCode === 400
        );
        pass('Rechaza CUIT inválido y tipo_negocio faltante (HTTP 400)');

        // 5. Honeypot anti-spam no semántico (lamda_hp_b2b_9k) + auditoría Login.jsx
        const fs = require('fs');
        const path = require('path');
        const loginSrc = fs.readFileSync(path.join(__dirname, '..', 'b2b-portal', 'src', 'pages', 'Login.jsx'), 'utf8');
        assert.ok(loginSrc.includes('name="lamda_hp_b2b_9k"'), 'Login.jsx debe usar honeypot lamda_hp_b2b_9k');
        assert.ok(!/name="website"/i.test(loginSrc), 'Login.jsx no debe conservar name="website"');
        const hpRes = await b2bAlta.recibirSolicitudAltaProspecto({
            dbPool: pool,
            payload: { lamda_hp_b2b_9k: 'http://bot-spam.example', cuit: testCuit },
            ipOrigen: testIp
        });
        assert.strictEqual(hpRes.success, true);
        const checkHp = await pool.query(`SELECT id FROM public.bunker_prospectos WHERE cuit_cuil = $1`, [testCuit]);
        assert.strictEqual(checkHp.rowCount, 0, 'Honeypot no debe persistir en BD');
        pass('Honeypot anti-autofill (lamda_hp_b2b_9k) verificado en Login.jsx y backend');

        // 6. CUIT ya existente en bunker_clientes -> no duplica prospecto
        const exCli = await pool.query(`
            SELECT cuit_cuil FROM public.bunker_clientes
            WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
              AND LENGTH(REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g')) = 11
            LIMIT 50
        `);
        const cuitExistenteValido = exCli.rows
            .map(r => String(r.cuit_cuil || '').replace(/\D/g, ''))
            .find(c => b2bAlta.validarCuitArgentino(c).valido);
        if (cuitExistenteValido) {
            const lkExist = await b2bAlta.consultarCuitParaAltaB2B({ dbPool: pool, cuit: cuitExistenteValido, ipOrigen: '10.250.250.98' });
            assert.strictEqual(lkExist.success, true);
            assert.strictEqual(lkExist.es_cliente_b2b_existente, true);
            assert.strictEqual(Object.keys(lkExist).sort().join(','), 'es_cliente_b2b_existente,success',
                'lookup-cuit no debe filtrar datos sensibles de clientes existentes');

            const yaRes = await b2bAlta.recibirSolicitudAltaProspecto({
                dbPool: pool,
                payload: {
                    cuit: cuitExistenteValido,
                    tipo_negocio: 'Panadería / Pastelería',
                    nombre_fantasia: 'Existente Test',
                    contacto_nombre: 'Juan',
                    telefono_whatsapp: '2218877665',
                    localidad: 'La Plata'
                },
                ipOrigen: '10.250.250.98'
            });
            assert.strictEqual(yaRes.ya_es_cliente, true);
            assert.strictEqual(yaRes.code, 'CUIT_YA_EXISTE');
            const dupProsp = await pool.query(`SELECT id FROM public.bunker_prospectos WHERE cuit_cuil = $1 AND nombre_fantasia = 'Existente Test'`, [cuitExistenteValido]);
            assert.strictEqual(dupProsp.rowCount, 0);
            pass('Detecta CUIT existente en bunker_clientes y evita duplicar prospecto');
        } else {
            pass('Sin CUIT válido en seed de prueba (check omitido)');
        }

        // 7. Alta real en bunker_prospectos (Lista 5 interna, respuesta pública limpia)
        const altaRes = await b2bAlta.recibirSolicitudAltaProspecto({
            dbPool: pool,
            payload: {
                cuit: testCuit,
                tipo_negocio: 'Panadería / Pastelería',
                nombre_fantasia: 'Panadería Test Lab',
                contacto_nombre: 'Laura Prueba',
                telefono_whatsapp: testPhoneRaw,
                localidad: 'La Plata',
                email: testEmail,
                razon_social: 'PANADERIA TEST LAB S.R.L.',
                condicion_iva: 'Responsable Inscripto'
            },
            ipOrigen: '10.250.250.97'
        });
        assert.strictEqual(altaRes.success, true);
        assert.strictEqual(altaRes.alerta_interna.wa_desactivado, true, 'Alerta WA personal debe estar apagada por defecto');
        assert.strictEqual(altaRes.alerta_interna.email_simulated, true, 'Alerta Email respaldo debe simularse en Laboratorio');
        assert.strictEqual(altaRes.alerta_interna.simulated, true, 'Alerta interna debe simularse en Laboratorio');
        const publicJsonStr = JSON.stringify(altaRes).toLowerCase();
        assert.ok(!publicJsonStr.includes('dietetica') && !publicJsonStr.includes('dietética') && !publicJsonStr.includes('lista 5'),
            'La respuesta pública NO debe exponer Lista Dietética ni Lista 5');

        const prospDb = await pool.query(`SELECT * FROM public.bunker_prospectos WHERE cuit_cuil = $1`, [testCuit]);
        assert.strictEqual(prospDb.rowCount, 1);
        const pRow = prospDb.rows[0];
        createdProspectoId = pRow.id;
        assert.strictEqual(pRow.origen_contacto, 'PORTAL_B2B_SOLICITUD');
        assert.strictEqual(pRow.estado, 'CONTACTO_INICIAL');
        assert.strictEqual(Number(pRow.lista_precios_sugerida_id), 5);
        assert.strictEqual(pRow.razon_social, 'PANADERIA TEST LAB S.R.L.');
        pass('Solicitud guardada (Lista 5 interna, WA simulado en Lab, cero mención de lista en respuesta pública)');

        // 8. Idempotencia
        const altaRes2 = await b2bAlta.recibirSolicitudAltaProspecto({
            dbPool: pool,
            payload: {
                cuit: testCuit,
                tipo_negocio: 'Panadería / Pastelería',
                nombre_fantasia: 'Panadería Test Lab Actualizada',
                contacto_nombre: 'Laura Prueba',
                telefono_whatsapp: testPhoneRaw,
                localidad: 'City Bell',
                email: testEmail
            },
            ipOrigen: '10.250.250.96'
        });
        assert.strictEqual(altaRes2.ya_existia_solicitud, true);
        assert.strictEqual(altaRes2.codigo_prospecto, altaRes.codigo_prospecto);
        const countRes = await pool.query(`SELECT COUNT(*)::int AS c FROM public.bunker_prospectos WHERE cuit_cuil = $1`, [testCuit]);
        assert.strictEqual(countRes.rows[0].c, 1);
        pass('Upsert idempotente por CUIT evita duplicados en bunker_prospectos');

        // 9. Aprobación en 1 clic -> bunker_clientes + public.clientes + lista 5 + WA OTP listo
        const aprobRes = await b2bAlta.aprobarYHabilitarPortalProspecto({
            dbPool: pool,
            prospectoId: createdProspectoId,
            listaPrecioId: 5,
            usuarioAprobador: 'test_runner'
        });
        assert.strictEqual(aprobRes.success, true);
        createdBunkerId = aprobRes.cliente.id;
        createdLomasId = parseInt(aprobRes.cliente.lomas_soft_id, 10);

        const tplLower = String(aprobRes.plantilla_bienvenida.mensaje_texto || '').toLowerCase();
        assert.ok(!tplLower.includes('dietetica') && !tplLower.includes('dietética') && !tplLower.includes('lista 5'),
            'La plantilla de bienvenida al cliente no debe exponer el nombre interno de la lista');

        const mirrorRes = await pool.query(`SELECT cliente_id, cuit FROM public.clientes WHERE cliente_id = $1`, [createdLomasId]);
        assert.strictEqual(mirrorRes.rowCount, 1, 'Debe crear espejo en public.clientes');
        assert.strictEqual(mirrorRes.rows[0].cuit, testCuit);

        const listRes = await pool.query(`SELECT bunker_lista_precio_id FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`, [createdBunkerId]);
        assert.strictEqual(listRes.rowCount, 1);
        assert.strictEqual(Number(listRes.rows[0].bunker_lista_precio_id), 5);

        const lookupWa = await b2bWa.buscarClienteYContactosPorIdentificador(pool, testPhoneCanon);
        assert.ok(lookupWa.cliente, 'El nuevo cliente debe poder loguearse por WhatsApp OTP');
        assert.strictEqual(lookupWa.cliente.codigo_bunker_cliente, aprobRes.cliente.codigo_bunker_cliente);

        const prospConv = await pool.query(`SELECT estado, convertido_cliente_id FROM public.bunker_prospectos WHERE id = $1`, [createdProspectoId]);
        assert.strictEqual(prospConv.rows[0].estado, 'CONVERTIDO');
        assert.strictEqual(Number(prospConv.rows[0].convertido_cliente_id), createdBunkerId);
        pass(`Aprobación en 1 clic creó ${aprobRes.cliente.codigo_bunker_cliente} <-> clientes#${createdLomasId} + Lista 5 + OTP listo`);

        // 10. Despacho omnicanal simulado en Modo Laboratorio
        const omniRes = await b2bAlta.enviarBienvenidaOmnicanal({
            dbPool: pool,
            prospectoId: createdProspectoId,
            canales: { whatsapp: true, email: true },
            telefonos: [testPhoneCanon],
            emails: [testEmail],
            asunto: aprobRes.plantilla_bienvenida.asunto,
            mensajeTexto: aprobRes.plantilla_bienvenida.mensaje_texto
        });
        assert.strictEqual(omniRes.success, true);
        assert.strictEqual(omniRes.simulated, true);
        assert.strictEqual(omniRes.resultados.whatsapp.simulated, true);
        assert.strictEqual(omniRes.resultados.email.simulated, true);
        pass('Envío omnicanal (WA :3004 + Email SMTP) simulado con seguridad en Laboratorio');

        // 11. Clasificación CRM
        assert.strictEqual(crm.esMensajeConsultaWebLamda('Hola LAMDA, solicite el alta mayorista en Portal lamdaser.com (PROSP-999).'), true);
        assert.strictEqual(crm.esMensajeConsultaWebLamda('Hola LAMDA, necesito habilitar mi celular en Portal lamdaser.com.'), true);
        const cat = await crm.determinarCategoriaContactoAutomatica({
            telefono: '5492217771122',
            pushname: 'Nuevo Comercio',
            contactoNombre: 'Nuevo Comercio',
            esClienteBunker: false,
            modoPrivacidad: 'OCULTO',
            cuerpo: 'Hola LAMDA, solicite el alta mayorista en Portal lamdaser.com (PROSP-999).'
        });
        assert.strictEqual(cat, 'PROSPECTO');
        pass('CRM clasifica mensajes de alta/vinculación Portal B2B como PROSPECTO activo');

        console.log(`\n🎉 TODOS LOS TESTS E2E PASARON (${okCount}/${okCount}).`);
    } finally {
        if (createdBunkerId) {
            await pool.query(`DELETE FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`, [createdBunkerId]).catch(() => {});
        }
        if (createdProspectoId) {
            await pool.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [createdProspectoId]).catch(() => {});
        }
        await pool.query(`DELETE FROM public.bunker_prospectos WHERE cuit_cuil = $1`, [testCuit]).catch(() => {});
        if (createdBunkerId) {
            await pool.query(`DELETE FROM public.bunker_clientes WHERE id = $1`, [createdBunkerId]).catch(() => {});
        }
        if (createdLomasId) {
            await pool.query(`DELETE FROM public.clientes WHERE cliente_id = $1`, [createdLomasId]).catch(() => {});
        }
        await pool.query(`DELETE FROM public.portal_b2b_intentos_no_cliente WHERE identificador_normalizado = $1`, [unknownPhoneCanon]).catch(() => {});
        await pool.end().catch(() => {});
    }
}

run().then(() => process.exit(0)).catch((err) => {
    console.error('❌ FALLÓ TEST:', err);
    process.exit(1);
});
