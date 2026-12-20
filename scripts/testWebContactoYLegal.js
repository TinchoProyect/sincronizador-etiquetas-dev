'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');

if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test SOLO puede correr contra etiquetas_pruebas.');
    process.exit(1);
}

const { pool } = require('../src/logistica/config/database');
const webContacto = require('../src/logistica/services/webContactoPublicoService');
const metaOtpSender = require('../src/shared/metaWhatsappOtpSender');
const legal = require('../src/shared/lamdaLegalPages');
const emailService = require('../src/facturacion/services/emailService');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'pagina-publica-web', 'dist');

async function run() {
    let okCount = 0;
    const pass = (m) => { okCount++; console.log(`  ✅ ${m}`); };

    const telEmprender = '2219977665';
    const telEmprenderCanon = '5492219977665';
    const telMayorista = '2219977664';
    const telMayoristaCanon = '5492219977664';
    const telCuota = '2219977663';
    const telCuotaCanon = '5492219977663';
    const telIpCapA = '2219977662';
    const telIpCapACanon = '5492219977662';
    const telIpCapB = '2219977661';
    const telIpCapBCanon = '5492219977661';
    const telIpCapC = '2219977660';
    const telIpCapCCanon = '5492219977660';
    const emailProductor = 'test-productor-web@example.org';
    const ipTest = '10.251.251.1';
    const ipRl = '10.251.251.2';
    const ipOtpCuota = '10.251.251.3';
    const ipMetaErr = '10.251.251.4';
    const ipGlobalCap = '10.251.251.5';

    const createdCodigos = [];
    const createdTels = [
        telEmprenderCanon,
        telMayoristaCanon,
        telCuotaCanon,
        telIpCapACanon,
        telIpCapBCanon,
        telIpCapCCanon
    ];
    const createdIps = [ipTest, ipRl, ipOtpCuota, ipMetaErr, ipGlobalCap];

    try {
        console.log('🧪 Iniciando tests E2E de Contacto Web Directo + Meta OTP + CRM + Anti-Abuso + Legales...');
        webContacto._resetRateLimitParaTests();
        metaOtpSender.limpiarUltimoDespachoLabMetaOtp();

        // 0. Verificar blindaje de Laboratorio en metaWhatsappOtpSender
        assert.strictEqual(metaOtpSender.esModoLaboratorioMetaOtp(), true, 'Debe correr en Modo Laboratorio');
        pass('metaWhatsappOtpSender detecta Modo Laboratorio y bloquea llamadas reales a Meta Graph API');

        // 1. Verificar replyTo en emailService (simulado en Lab)
        const mailTest = await emailService.enviarEmail({
            to: 'miserrano75@gmail.com',
            subject: 'Test ReplyTo Lab',
            htmlBody: '<p>Test</p>',
            replyTo: emailProductor
        });
        assert.strictEqual(mailTest.simulated, true);
        assert.strictEqual(mailTest.replyTo, emailProductor);
        pass('emailService.enviarEmail soporta replyTo y se simula en Laboratorio');

        // 2. Esquema public.web_consultas_contacto + columnas OTP + public.web_contacto_otp_eventos
        await webContacto.asegurarEsquemaWebConsultas(pool);
        const tbl = await pool.query(`
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name IN ('web_consultas_contacto', 'web_contacto_otp_eventos')
            ORDER BY table_name
        `);
        assert.strictEqual(tbl.rowCount, 2);
        const cols = await pool.query(`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'web_consultas_contacto'
              AND column_name IN ('estado_verificacion', 'otp_hash', 'otp_salt', 'otp_expires_at', 'otp_intentos', 'otp_envios_count', 'otp_ultimo_envio_at', 'otp_verificado_at', 'meta_wamid')
        `);
        assert.strictEqual(cols.rowCount, 9);
        pass('Tablas web_consultas_contacto (9 columnas OTP) y web_contacto_otp_eventos aseguradas');

        // 3. Honeypot anti-spam no semántico (lamda_hp_x9k2) -> éxito silencioso sin persistir ni enviar
        const hpRes = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: { lamda_hp_x9k2: 'http://spam.example', nombre: 'Bot', mensaje: 'Spam' },
            ipOrigen: ipTest
        });
        assert.strictEqual(hpRes.success, true);
        assert.strictEqual(hpRes.requiere_otp, false);
        assert.strictEqual(hpRes.codigo_consulta, 'WEB-OK');
        const hpDb = await pool.query(`SELECT id FROM public.web_consultas_contacto WHERE nombre = 'Bot' AND ip_origen = $1`, [ipTest]);
        assert.strictEqual(hpDb.rowCount, 0);
        assert.strictEqual(metaOtpSender.obtenerUltimoDespachoLabMetaOtp(), null);
        assert.strictEqual(webContacto.esAlertaWaPersonalActiva(), false, 'Alerta WA personal debe estar apagada por defecto');
        assert.strictEqual(webContacto.esAlertaEmailInternoActiva(), true, 'Alerta Email respaldo debe estar activa por defecto');
        pass('Honeypot anti-autofill (lamda_hp_x9k2) + política defaults (WA personal OFF / Email ON)');

        // 4. Tiempo mínimo de llenado (< 1200ms -> HTTP 400)
        await assert.rejects(
            () => webContacto.registrarConsultaWebPublica({
                dbPool: pool,
                payload: { canal_preferido: 'whatsapp', perfil: 'mayorista', nombre: 'Fast Bot', telefono: telMayorista, mensaje: 'Hola test rapido', elapsed_ms: 300 },
                ipOrigen: ipTest
            }),
            (e) => e.statusCode === 400
        );
        pass('Rechaza envío demasiado rápido (elapsed_ms < 1200ms -> HTTP 400)');

        // 5. Máscara de teléfono argentino
        assert.strictEqual(webContacto.enmascararTelefonoAR('5492215551234'), '+54 9 221 •••-1234');
        assert.strictEqual(webContacto.enmascararTelefonoAR('5491155551234'), '+54 9 11 ••••-1234');
        pass('Enmascarado de teléfono argentino funciona para CABA y resto del país');

        // 6. Paso 1 WhatsApp vía registrarConsultaWebPublica -> delega a iniciarConsultaWhatsappConOtp (sin bypass)
        metaOtpSender.limpiarUltimoDespachoLabMetaOtp();
        const empInit = await webContacto.registrarConsultaWebPublica({
            dbPool: pool,
            payload: {
                canal_preferido: 'whatsapp',
                perfil: 'emprender',
                pagina_origen: '/emprender',
                origen_cta: 'hero_emprender',
                nombre: 'Lucía Test Emprender',
                telefono: '0221 15-9977-665',
                mensaje: 'Hola, quiero conocer cómo funciona abrir mi propia tienda en Tolosa.',
                elapsed_ms: 4200
            },
            ipOrigen: ipTest
        });
        createdCodigos.push(empInit.codigo_consulta);
        assert.strictEqual(empInit.success, true);
        assert.strictEqual(empInit.requiere_otp, true);
        assert.strictEqual(empInit.simulated_lab, true);
        assert.strictEqual(empInit.cooldown_segundos, 45);
        assert.strictEqual(empInit.telefono_mascara, '+54 9 221 •••-7665');

        const despEmp = metaOtpSender.obtenerUltimoDespachoLabMetaOtp();
        assert.ok(despEmp && /^\d{4}$/.test(despEmp.codigo), 'Debe haber OTP de 4 dígitos simulado en Lab');
        assert.strictEqual(despEmp.to, telEmprenderCanon);
        assert.strictEqual(despEmp.template, 'otp_acceso_tienda_v1');

        const dbEmpPend = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [empInit.codigo_consulta]);
        assert.strictEqual(dbEmpPend.rows[0].estado_verificacion, 'PENDIENTE_OTP');
        assert.strictEqual(dbEmpPend.rows[0].crm_registrado, false);
        assert.strictEqual(dbEmpPend.rows[0].estado_entrega_wa, 'PENDIENTE_OTP');
        assert.strictEqual(dbEmpPend.rows[0].estado_entrega_email, 'PENDIENTE_OTP');
        assert.ok(dbEmpPend.rows[0].otp_hash && !dbEmpPend.rows[0].otp_hash.includes(despEmp.codigo), 'otp_hash debe estar hasheado con scrypt, nunca en texto plano');

        const chatEmpAntes = await pool.query(`SELECT chat_id FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1`, [telEmprenderCanon]);
        assert.strictEqual(chatEmpAntes.rowCount, 0, 'NO debe ingresar al CRM mientras esté PENDIENTE_OTP');
        pass('Paso 1 WA (sin bypass desde endpoint base): PENDIENTE_OTP + scrypt hash + 0 filas CRM + 0 alertas internas');

        // 7. Reenvío inmediato bloqueado por cooldown 45s
        await assert.rejects(
            () => webContacto.reenviarOtpConsultaWeb({
                dbPool: pool,
                codigoConsulta: empInit.codigo_consulta,
                ipOrigen: ipTest
            }),
            (e) => e.statusCode === 429 && e.code === 'OTP_COOLDOWN'
        );
        pass('Reenvío inmediato respeta cooldown de 45s (HTTP 429 OTP_COOLDOWN)');

        // 8. Código incorrecto incrementa otp_intentos (HTTP 400)
        const codigoMal = despEmp.codigo === '0000' ? '9999' : '0000';
        await assert.rejects(
            () => webContacto.confirmarOtpConsultaWeb({
                dbPool: pool,
                codigoConsulta: empInit.codigo_consulta,
                codigo: codigoMal
            }),
            (e) => e.statusCode === 400 && e.code === 'OTP_INCORRECTO' && e.intentos_restantes === 4
        );
        const dbEmpInt = await pool.query(`SELECT otp_intentos FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [empInit.codigo_consulta]);
        assert.strictEqual(dbEmpInt.rows[0].otp_intentos, 1);
        pass('Código OTP incorrecto devuelve HTTP 400 e incrementa otp_intentos');

        // 9. Código expirado devuelve HTTP 410 y luego restauramos vigencia para confirmar
        await pool.query(
            `UPDATE public.web_consultas_contacto SET otp_expires_at = NOW() - INTERVAL '1 minute' WHERE codigo_consulta = $1`,
            [empInit.codigo_consulta]
        );
        await assert.rejects(
            () => webContacto.confirmarOtpConsultaWeb({
                dbPool: pool,
                codigoConsulta: empInit.codigo_consulta,
                codigo: despEmp.codigo
            }),
            (e) => e.statusCode === 410 && e.code === 'OTP_EXPIRADO'
        );
        await pool.query(
            `UPDATE public.web_consultas_contacto SET estado_verificacion = 'PENDIENTE_OTP', otp_expires_at = NOW() + INTERVAL '5 minutes' WHERE codigo_consulta = $1`,
            [empInit.codigo_consulta]
        );
        pass('Código OTP expirado devuelve HTTP 410 OTP_EXPIRADO');

        // 10. Paso 2 WhatsApp (/emprender) con código válido -> VERIFICADO + limpia hash/salt + CRM PROSPECTO_NODO/ACTIVO + alertas internas
        const empConf = await webContacto.confirmarOtpConsultaWeb({
            dbPool: pool,
            codigoConsulta: empInit.codigo_consulta,
            codigo: despEmp.codigo,
            esperarDespachoInterno: true
        });
        assert.strictEqual(empConf.success, true);
        assert.strictEqual(empConf.verificado, true);
        assert.strictEqual(empConf.crm_registrado, true);
        assert.strictEqual(empConf.crm_categoria, 'PROSPECTO_NODO');
        assert.strictEqual(empConf.despacho.wa, 'DESACTIVADO');
        assert.strictEqual(empConf.despacho.email, 'SIMULADO_LAB');

        const dbEmpOk = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [empInit.codigo_consulta]);
        assert.strictEqual(dbEmpOk.rows[0].estado_verificacion, 'VERIFICADO');
        assert.strictEqual(dbEmpOk.rows[0].otp_hash, null);
        assert.strictEqual(dbEmpOk.rows[0].otp_salt, null);
        assert.ok(dbEmpOk.rows[0].otp_verificado_at !== null);

        const chatEmp = await pool.query(
            `SELECT categoria_contacto, modo_privacidad, esperando_respuesta FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 LIMIT 1`,
            [telEmprenderCanon]
        );
        assert.strictEqual(chatEmp.rowCount, 1);
        assert.strictEqual(chatEmp.rows[0].categoria_contacto, 'PROSPECTO_NODO');
        assert.strictEqual(chatEmp.rows[0].modo_privacidad, 'ACTIVO');
        assert.strictEqual(chatEmp.rows[0].esperando_respuesta, true);
        const msgEmp = await pool.query(
            `SELECT cuerpo FROM public.crm_whatsapp_mensajes m JOIN public.crm_whatsapp_chats c ON c.chat_id = m.chat_id WHERE c.telefono_normalizado = $1 ORDER BY m.id DESC LIMIT 1`,
            [telEmprenderCanon]
        );
        assert.ok(msgEmp.rows[0].cuerpo.includes('WhatsApp verificado OTP'), 'Mensaje CRM debe indicar verificación OTP');
        pass('Paso 2 WA (/emprender): VERIFICADO + limpia hash/salt + CRM PROSPECTO_NODO/ACTIVO + WA/Email internos simulados');

        // 11. WhatsApp desde / (mayorista) -> verificar máx 5 intentos fallidos -> HTTP 429 OTP_MAX_INTENTOS y luego reenvío tras envejecer evento
        metaOtpSender.limpiarUltimoDespachoLabMetaOtp();
        const mayInit = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: {
                perfil: 'mayorista',
                pagina_origen: '/',
                origen_cta: 'catalogo_modal',
                articulo_referencia: '[CCTSx150] Castañas de Cajú',
                nombre: 'Dietética Test',
                telefono: telMayorista,
                mensaje: 'Quisiera consultar precio mayorista y compra mínima.',
                elapsed_ms: 3500
            },
            ipOrigen: ipTest
        });
        createdCodigos.push(mayInit.codigo_consulta);
        const despMay = metaOtpSender.obtenerUltimoDespachoLabMetaOtp();
        const malMay = despMay.codigo === '1111' ? '2222' : '1111';
        for (let i = 0; i < 4; i++) {
            await assert.rejects(
                () => webContacto.confirmarOtpConsultaWeb({ dbPool: pool, codigoConsulta: mayInit.codigo_consulta, codigo: malMay }),
                (e) => e.statusCode === 400 && e.code === 'OTP_INCORRECTO'
            );
        }
        await assert.rejects(
            () => webContacto.confirmarOtpConsultaWeb({ dbPool: pool, codigoConsulta: mayInit.codigo_consulta, codigo: malMay }),
            (e) => e.statusCode === 429 && e.code === 'OTP_MAX_INTENTOS'
        );
        // Envejecemos evento para poder reenviar respetando cooldown 45s y confirmar OTP válido
        await pool.query(
            `UPDATE public.web_contacto_otp_eventos SET created_at = NOW() - INTERVAL '2 minutes' WHERE telefono_canonico = $1`,
            [telMayoristaCanon]
        );
        metaOtpSender.limpiarUltimoDespachoLabMetaOtp();
        const mayReenv = await webContacto.reenviarOtpConsultaWeb({
            dbPool: pool,
            codigoConsulta: mayInit.codigo_consulta,
            ipOrigen: ipTest
        });
        assert.strictEqual(mayReenv.success, true);
        const despMay2 = metaOtpSender.obtenerUltimoDespachoLabMetaOtp();
        const mayConf = await webContacto.confirmarOtpConsultaWeb({
            dbPool: pool,
            codigoConsulta: mayInit.codigo_consulta,
            codigo: despMay2.codigo,
            esperarDespachoInterno: true
        });
        assert.strictEqual(mayConf.crm_categoria, 'PROSPECTO');
        pass('5 intentos fallidos -> HTTP 429 OTP_MAX_INTENTOS -> reenvío válido -> CRM PROSPECTO/ACTIVO');

        // 12. Cuotas anti-abuso persistentes: 2/h por teléfono, 4/15m por IP, tope diario global y error Meta con fallback_sugerido
        const c1 = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: { perfil: 'mayorista', nombre: 'Cuota Tel A', telefono: telCuota, mensaje: 'Consulta cuota telefono 1', elapsed_ms: 2500 },
            ipOrigen: ipOtpCuota
        });
        createdCodigos.push(c1.codigo_consulta);
        await pool.query(`UPDATE public.web_contacto_otp_eventos SET created_at = NOW() - INTERVAL '2 minutes' WHERE telefono_canonico = $1`, [telCuotaCanon]);
        const c2 = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: { perfil: 'mayorista', nombre: 'Cuota Tel B', telefono: telCuota, mensaje: 'Consulta cuota telefono 2', elapsed_ms: 2500 },
            ipOrigen: ipOtpCuota
        });
        createdCodigos.push(c2.codigo_consulta);
        await pool.query(`UPDATE public.web_contacto_otp_eventos SET created_at = NOW() - INTERVAL '2 minutes' WHERE telefono_canonico = $1`, [telCuotaCanon]);
        await assert.rejects(
            () => webContacto.iniciarConsultaWhatsappConOtp({
                dbPool: pool,
                payload: { perfil: 'mayorista', nombre: 'Cuota Tel C', telefono: telCuota, mensaje: 'Consulta cuota telefono 3 debe bloquear', elapsed_ms: 2500 },
                ipOrigen: ipOtpCuota
            }),
            (e) => e.statusCode === 429 && e.code === 'OTP_CUOTA_TEL_HORA' && e.fallback_sugerido === true
        );
        // 2 más en ipOtpCuota (total 4 en 15m) y la 5ta bloquea por OTP_CUOTA_IP_15M
        const c3 = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: { perfil: 'mayorista', nombre: 'Cuota IP 3', telefono: telIpCapA, mensaje: 'Consulta cuota ip 3', elapsed_ms: 2500 },
            ipOrigen: ipOtpCuota
        });
        createdCodigos.push(c3.codigo_consulta);
        const c4 = await webContacto.iniciarConsultaWhatsappConOtp({
            dbPool: pool,
            payload: { perfil: 'mayorista', nombre: 'Cuota IP 4', telefono: telIpCapB, mensaje: 'Consulta cuota ip 4', elapsed_ms: 2500 },
            ipOrigen: ipOtpCuota
        });
        createdCodigos.push(c4.codigo_consulta);
        await assert.rejects(
            () => webContacto.iniciarConsultaWhatsappConOtp({
                dbPool: pool,
                payload: { perfil: 'mayorista', nombre: 'Cuota IP 5', telefono: telIpCapC, mensaje: 'Consulta cuota ip 5 debe bloquear', elapsed_ms: 2500 },
                ipOrigen: ipOtpCuota
            }),
            (e) => e.statusCode === 429 && e.code === 'OTP_CUOTA_IP_15M' && e.fallback_sugerido === true
        );
        pass('Cuotas persistentes: 2/h por teléfono y 4/15m por IP bloquean con HTTP 429 + fallback_sugerido');

        // 13. Tope diario global (_testOverrideMaxGlobal: 1) y error transitorio Meta (_testForceMetaError: true)
        await assert.rejects(
            () => webContacto.iniciarConsultaWhatsappConOtp({
                dbPool: pool,
                payload: { perfil: 'mayorista', nombre: 'Cap Global Test', telefono: telIpCapC, mensaje: 'Prueba tope global diario', elapsed_ms: 2500 },
                ipOrigen: ipGlobalCap,
                _testOverrideMaxGlobal: 1
            }),
            (e) => e.statusCode === 503 && e.code === 'OTP_TOPE_DIARIO' && e.fallback_sugerido === true
        );
        await assert.rejects(
            () => webContacto.iniciarConsultaWhatsappConOtp({
                dbPool: pool,
                payload: { perfil: 'mayorista', nombre: 'Meta Error Test', telefono: telIpCapC, mensaje: 'Prueba error transitorio Meta', elapsed_ms: 2500 },
                ipOrigen: ipMetaErr,
                _testForceMetaError: true
            }),
            (e) => e.statusCode === 503 && e.code === 'META_API_ERROR' && e.fallback_sugerido === true
        );
        const errRows = await pool.query(`SELECT codigo_consulta, estado_verificacion, otp_hash FROM public.web_consultas_contacto WHERE ip_origen = $1`, [ipMetaErr]);
        assert.strictEqual(errRows.rowCount, 1);
        assert.strictEqual(errRows.rows[0].estado_verificacion, 'ERROR_ENVIO_OTP');
        assert.strictEqual(errRows.rows[0].otp_hash, null);
        createdCodigos.push(errRows.rows[0].codigo_consulta);
        pass('Tope diario global (OTP_TOPE_DIARIO) y error Meta (META_API_ERROR) responden HTTP 503 + fallback_sugerido');

        // 14. Resolución de IP real detrás de Nginx / Cloudflare
        assert.strictEqual(
            webContacto.extraerIpRealCliente({ headers: { 'cf-connecting-ip': '190.12.34.56', 'x-forwarded-for': '10.0.0.1, 190.12.34.56' }, ip: '127.0.0.1' }),
            '190.12.34.56'
        );
        assert.strictEqual(
            webContacto.extraerIpRealCliente({ headers: { 'x-forwarded-for': '200.1.2.3, 127.0.0.1' }, ip: '127.0.0.1' }),
            '200.1.2.3'
        );
        assert.strictEqual(
            webContacto.extraerIpRealCliente({ headers: { 'x-real-ip': '::ffff:181.20.30.40' }, ip: '127.0.0.1' }),
            '181.20.30.40'
        );
        assert.strictEqual(webContacto.enmascararEmail('juanperez@gmail.com'), 'ju•••@gmail.com');
        pass('extraerIpRealCliente prioriza cf-connecting-ip / x-forwarded-for / x-real-ip sobre 127.0.0.1');

        // 14b. Validación temprana DNS MX y bloqueo de typos/desechables (@gmial.com, @mailinator.com, dominio sin MX)
        webContacto.limpiarUltimoDespachoLabEmailOtp();
        await assert.rejects(
            () => webContacto.validarEmailConMx('cliente@gmial.com'),
            (e) => e.statusCode === 400
        );
        await assert.rejects(
            () => webContacto.validarEmailConMx('bot@mailinator.com'),
            (e) => e.statusCode === 400
        );
        await assert.rejects(
            () => webContacto.validarEmailConMx('nadie@dominio-inexistente-lamda.invalid', {
                _testResolverMx: async () => { const er = new Error('not found'); er.code = 'ENOTFOUND'; throw er; }
            }),
            (e) => e.statusCode === 400
        );
        assert.strictEqual(webContacto.obtenerUltimoDespachoLabEmailOtp(), null, 'No debe tocar SMTP si falla MX');
        pass('Rechazo temprano de typos (@gmial.com), desechables y dominios sin MX (0 envíos SMTP)');

        // 15. Flujo completo OTP de 4 dígitos para Email (sin bypass desde registrarConsultaWebPublica)
        const mxOk = async () => [{ exchange: 'mx.example.org', priority: 10 }];
        const ipEmailOtp = '10.251.251.9';
        createdIps.push(ipEmailOtp);
        webContacto.limpiarUltimoDespachoLabEmailOtp();

        const prodInit = await webContacto.registrarConsultaWebPublica({
            dbPool: pool,
            payload: {
                canal_preferido: 'email',
                perfil: 'productores',
                pagina_origen: '/productores',
                origen_cta: 'cierre_productores_email',
                nombre: 'Bodega Origen Test',
                email: emailProductor,
                mensaje: 'Producimos aceite de oliva en Mendoza y queremos conversar sobre una ronda.',
                elapsed_ms: 5100
            },
            ipOrigen: ipEmailOtp,
            _testResolverMx: mxOk
        });
        createdCodigos.push(prodInit.codigo_consulta);
        assert.strictEqual(prodInit.success, true);
        assert.strictEqual(prodInit.requiere_otp, true);
        assert.strictEqual(prodInit.canal_otp, 'email');
        assert.strictEqual(prodInit.cooldown_segundos, 60);
        assert.strictEqual(prodInit.simulated_lab, true);
        assert.strictEqual(prodInit.destino_mascara, 'te•••@example.org');

        const despMail = webContacto.obtenerUltimoDespachoLabEmailOtp();
        assert.ok(despMail && /^\d{4}$/.test(despMail.codigo), 'Debe haber OTP de 4 dígitos de Email simulado en Lab');
        assert.strictEqual(despMail.omitirLogoLamda, true, 'OTP de Email debe enviarse liviano con omitirLogoLamda: true');

        const dbProdPend = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [prodInit.codigo_consulta]);
        assert.strictEqual(dbProdPend.rows[0].estado_verificacion, 'PENDIENTE_OTP_EMAIL');
        assert.strictEqual(dbProdPend.rows[0].estado_entrega_email, 'PENDIENTE_OTP');

        // Cooldown 60s en Email
        await assert.rejects(
            () => webContacto.reenviarOtpConsultaWeb({ dbPool: pool, codigoConsulta: prodInit.codigo_consulta, ipOrigen: ipEmailOtp }),
            (e) => e.statusCode === 429 && e.code === 'OTP_COOLDOWN'
        );

        // Tope diario Email override -> 503 OTP_TOPE_DIARIO_EMAIL + fallback_sugerido
        await assert.rejects(
            () => webContacto.iniciarConsultaConOtp({
                dbPool: pool,
                payload: { canal_preferido: 'email', perfil: 'mayorista', nombre: 'Cap Email', email: 'cap-email@example.org', mensaje: 'Prueba tope global email', elapsed_ms: 2500 },
                ipOrigen: '10.251.251.10',
                _testResolverMx: mxOk,
                _testOverrideMaxGlobal: 1
            }),
            (e) => e.statusCode === 503 && e.code === 'OTP_TOPE_DIARIO_EMAIL' && e.fallback_sugerido === true
        );
        createdIps.push('10.251.251.10');

        // Confirmar OTP Email válido -> VERIFICADO + respaldo interno simulado
        const prodRes = await webContacto.confirmarOtpConsultaWeb({
            dbPool: pool,
            codigoConsulta: prodInit.codigo_consulta,
            codigo: despMail.codigo,
            esperarDespachoInterno: true
        });
        assert.strictEqual(prodRes.success, true);
        assert.strictEqual(prodRes.verificado, true);
        assert.strictEqual(prodRes.crm_registrado, false);
        assert.strictEqual(prodRes.despacho.wa, 'DESACTIVADO');
        assert.strictEqual(prodRes.despacho.email, 'SIMULADO_LAB');
        const dbProd = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [prodRes.codigo_consulta]);
        assert.strictEqual(dbProd.rows[0].estado_verificacion, 'VERIFICADO');
        assert.strictEqual(dbProd.rows[0].otp_hash, null);
        assert.strictEqual(dbProd.rows[0].estado_entrega_email, 'SIMULADO_LAB');
        pass('Flujo OTP Email 2 pasos (PENDIENTE_OTP_EMAIL, omitirLogoLamda, cooldown 60s, tope 50/d -> VERIFICADO)');

        // 16. Auditoría HTML de las 4 páginas: cero mailto:, cero wa.me en HTML, #contactoOtpView presente, máscara +54 9, cero llms/sitemap en footer
        const htmlFiles = [
            'index.html',
            'institucional.html',
            path.join('comprar', 'index.html'),
            path.join('emprender', 'index.html'),
            path.join('productores', 'index.html')
        ];
        for (const rel of htmlFiles) {
            const html = fs.readFileSync(path.join(DIST, rel), 'utf8');
            assert.ok(!/mailto:/i.test(html), `mailto: detectado en ${rel}`);
            assert.ok(!/wa\.me\//i.test(html), `wa.me/ hardcodeado en HTML de ${rel} (solo permitido en JS explícito del modal)`);
            assert.ok(html.includes('<link rel="sitemap" type="application/xml" title="Sitemap" href="/sitemap.xml">'), `Falta <link rel="sitemap"> en ${rel}`);
            assert.ok(html.includes('id="modalContactoWeb"'), `Falta #modalContactoWeb en ${rel}`);
            assert.ok(html.includes('id="contactoOtpView"'), `Falta #contactoOtpView en ${rel}`);
            assert.ok(html.includes('id="contactoOtpInput"'), `Falta #contactoOtpInput en ${rel}`);
            assert.ok(html.includes('+54 9'), `Falta prefijo +54 9 en ${rel}`);
            assert.ok(html.includes('name="lamda_hp_x9k2"'), `Falta honeypot lamda_hp_x9k2 en ${rel}`);
            assert.ok(!/name="website"/i.test(html), `Honeypot vulnerable name="website" encontrado en ${rel}`);
            const footerMatch = html.match(/<footer[\s\S]*?<\/footer>/i);
            assert.ok(footerMatch, `Falta footer en ${rel}`);
            const footerHtml = footerMatch[0];
            assert.ok(!/llms\.txt/i.test(footerHtml), `llms.txt visible en footer de ${rel}`);
            assert.ok(!/sitemap\.xml/i.test(footerHtml), `sitemap.xml visible en footer de ${rel}`);
            assert.ok(footerHtml.includes('href="/privacidad"'), `Falta /privacidad discreto en footer de ${rel}`);
            assert.ok(footerHtml.includes('href="/eliminacion-datos"'), `Falta /eliminacion-datos discreto en footer de ${rel}`);
        }
        pass('4 páginas + institucional.html: cero mailto:/wa.me, OTP in-place + máscara +54 9, cero llms/sitemap en footer');

        // 17. Paridad de páginas legales entre módulo compartido, dist y worker.js
        const distPriv = fs.readFileSync(path.join(DIST, 'privacidad', 'index.html'), 'utf8');
        const distElim = fs.readFileSync(path.join(DIST, 'eliminacion-datos', 'index.html'), 'utf8');
        const workerSrc = fs.readFileSync(path.join(ROOT, 'pagina-publica-web', 'worker.js'), 'utf8');
        assert.strictEqual(distPriv, legal.HTML_PRIVACIDAD, 'dist/privacidad difiere de lamdaLegalPages.js');
        assert.strictEqual(distElim, legal.HTML_ELIMINACION, 'dist/eliminacion-datos difiere de lamdaLegalPages.js');
        assert.ok(workerSrc.includes('<a href="/">← Volver a LAMDA (lamdaser.com)</a>'), 'worker.js desincronizado (privacidad)');
        assert.ok(workerSrc.includes('<a href="/">← Inicio (lamdaser.com)</a>'), 'worker.js desincronizado (eliminacion)');
        assert.ok(workerSrc.includes(legal.META_VERIFICATION_CONTENT), 'worker.js perdió token verificación Meta');
        assert.ok(!/mailto:/i.test(legal.HTML_PRIVACIDAD) && !/mailto:/i.test(legal.HTML_ELIMINACION), 'Legales no deben contener mailto:');
        pass('Paridad exacta de /privacidad y /eliminacion-datos entre lamdaLegalPages.js, dist y worker.js');

        // 18. ERP menu smart link
        const erpHtml = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'index.html'), 'utf8');
        assert.ok(erpHtml.includes('id="linkPaginaInstitucionalDinamico"'));
        assert.ok(erpHtml.includes('href="https://lamdaser.com"'));
        assert.ok(erpHtml.includes('/institucional.html'));
        pass('Menú ERP apunta a https://lamdaser.com por defecto y cambia a /institucional.html en local');

        // 19. Acordeón compacto Pizarra + Bandeja 3 columnas (cero wa.me / mailto:) + Endpoints Express
        const widgetSrc = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'js', 'pizarra-consultas-web.js'), 'utf8');
        const bandejaJsSrc = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'js', 'bandeja-consultas-web.js'), 'utf8');
        const bandejaHtmlSrc = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'pages', 'consultas-web.html'), 'utf8');
        for (const [fname, content] of [['pizarra-consultas-web.js', widgetSrc], ['bandeja-consultas-web.js', bandejaJsSrc], ['consultas-web.html', bandejaHtmlSrc]]) {
            assert.ok(!/wa\.me/i.test(content), `${fname} NO debe contener wa.me`);
            assert.ok(!/mailto:/i.test(content), `${fname} NO debe contener mailto:`);
        }

        const express = require('express');
        const rutasPizWeb = require('../src/app-etiquetas/routes/webConsultasPizarra');
        const appTest = express();
        appTest.use(express.json());
        appTest.use('/api', rutasPizWeb);
        const srv = await new Promise((resolve) => {
            const s = appTest.listen(0, '127.0.0.1', () => resolve(s));
        });
        const base = `http://127.0.0.1:${srv.address().port}`;
        let testProspId = null;
        let createdProspIdWeb = null;
        try {
            const pendInit = await webContacto.iniciarConsultaWhatsappConOtp({
                dbPool: pool,
                payload: { perfil: 'mayorista', nombre: 'NoVisiblePendOTP', telefono: '2219977659', mensaje: 'Pendiente OTP oculto', elapsed_ms: 2500 },
                ipOrigen: ipTest
            });
            createdCodigos.push(pendInit.codigo_consulta);
            createdTels.push('5492219977659');

            const pendEmailInit = await webContacto.iniciarConsultaConOtp({
                dbPool: pool,
                payload: { canal_preferido: 'email', perfil: 'mayorista', nombre: 'NoVisibleEmailOTP', email: 'pend-email@example.org', mensaje: 'Pendiente Email OTP oculto', elapsed_ms: 2500 },
                ipOrigen: '10.251.251.11',
                _testResolverMx: mxOk
            });
            createdCodigos.push(pendEmailInit.codigo_consulta);
            createdIps.push('10.251.251.11');

            const pIns = await pool.query(`
                INSERT INTO public.bunker_prospectos (
                    codigo_prospecto, origen_contacto, nombre_fantasia, contacto_nombre,
                    cuit_cuil, rubro, localidad, telefono_whatsapp, email, estado, lista_precios_sugerida_id, despejado_pizarra
                ) VALUES (
                    'PROSP-PIZ-TEST', 'PORTAL_B2B_SOLICITUD', 'Comercio Pizarra Test', 'Sofía Piz',
                    '30799999911', 'Dietética', 'La Plata', '5492219977658', 'piz-test@example.org', 'CONTACTO_INICIAL', 5, FALSE
                ) RETURNING id
            `);
            testProspId = pIns.rows[0].id;

            // Pizarra excluye PENDIENTE_OTP y PENDIENTE_OTP_EMAIL
            const rList = await fetch(`${base}/api/pizarra/consultas-web`);
            assert.strictEqual(rList.status, 200);
            const jList = await rList.json();
            const empEnPiz = jList.consultas_pendientes.find((x) => x.codigo_consulta === empInit.codigo_consulta);
            const prodEnPiz = jList.consultas_pendientes.find((x) => x.codigo_consulta === prodRes.codigo_consulta);
            const ocultoWa = jList.consultas_pendientes.find((x) => x.codigo_consulta === pendInit.codigo_consulta);
            const ocultoEmail = jList.consultas_pendientes.find((x) => x.codigo_consulta === pendEmailInit.codigo_consulta);
            const b2bEnPiz = jList.portal_b2b_pendientes.find((x) => x.id === testProspId);
            assert.ok(empEnPiz && empEnPiz.chat_pk, 'Consulta WA verificada debe aparecer con chat_pk');
            assert.ok(prodEnPiz, 'Consulta Email verificada debe aparecer');
            assert.ok(!ocultoWa && !ocultoEmail, 'PENDIENTE_OTP y PENDIENTE_OTP_EMAIL jamás deben aparecer en Pizarra');
            assert.ok(b2bEnPiz, 'Solicitud Portal B2B pendiente debe aparecer en Pizarra');

            // Despejar en Pizarra solo oculta de Pizarra; sigue intacta en Bandeja RECIBIDOS / PORTAL_B2B
            const rDespW = await fetch(`${base}/api/pizarra/consultas-web/${empEnPiz.id}/despejar-pizarra`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ despejado: true })
            });
            assert.strictEqual((await rDespW.json()).consulta.despejado_pizarra, true);

            const rDespB2B = await fetch(`${base}/api/pizarra/consultas-web/portal-b2b/${testProspId}/despejar-pizarra`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ despejado: true })
            });
            const jDespB2B = await rDespB2B.json();
            assert.strictEqual(jDespB2B.prospecto.despejado_pizarra, true);
            assert.strictEqual(jDespB2B.prospecto.estado, 'CONTACTO_INICIAL', 'Despejar B2B no debe descartar el prospecto');

            const rPizDesp = await (await fetch(`${base}/api/pizarra/consultas-web`)).json();
            assert.ok(!rPizDesp.consultas_pendientes.some((x) => x.id === empEnPiz.id), 'Despejada no debe verse en Pizarra');
            assert.ok(!rPizDesp.portal_b2b_pendientes.some((x) => x.id === testProspId), 'B2B despejada no debe verse en Pizarra');

            // En Bandeja siguen presentes (y ocultos los pendientes OTP)
            const rBand = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=RECIBIDOS`)).json();
            assert.ok(rBand.consultas.some((x) => x.id === empEnPiz.id), 'Despejada debe seguir en RECIBIDOS de Bandeja');
            assert.ok(!rBand.consultas.some((x) => x.codigo_consulta === pendEmailInit.codigo_consulta), 'PENDIENTE_OTP_EMAIL jamás debe verse en Bandeja');
            const rBandB2B = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=PORTAL_B2B`)).json();
            assert.ok(rBandB2B.portal_b2b.some((x) => x.id === testProspId), 'B2B despejada debe seguir en carpeta PORTAL_B2B');

            // Volver a mostrar en Pizarra
            await fetch(`${base}/api/pizarra/consultas-web/${empEnPiz.id}/despejar-pizarra`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ despejado: false })
            });
            const rPizBack = await (await fetch(`${base}/api/pizarra/consultas-web`)).json();
            assert.ok(rPizBack.consultas_pendientes.some((x) => x.id === empEnPiz.id), 'Debe volver a Pizarra');

            // PATCH Bandeja: Destacar, Seguimiento, Notas, Buscador q, Archivar y Papelera
            const rPatch = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ destacado: true, fecha_seguimiento: '2026-12-28T12:00:00-03:00', notas_internas: 'Llamar lunes 10h' })
            })).json();
            assert.strictEqual(rPatch.consulta.destacado, true);
            assert.strictEqual(rPatch.consulta.estado_gestion, 'SEGUIMIENTO');

            const rDest = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=DESTACADOS&q=Lucía%20Tolosa`)).json();
            assert.ok(rDest.consultas.some((x) => x.id === empEnPiz.id), 'Buscador acumulativo en DESTACADOS');
            const rSeg = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=SEGUIMIENTO`)).json();
            assert.ok(rSeg.consultas.some((x) => x.id === empEnPiz.id), 'Debe aparecer en SEGUIMIENTO');

            // Responder Email desde Bandeja -> guarda en historial_respuestas_json
            const rRespEmail = await fetch(`${base}/api/pizarra/consultas-web/${prodEnPiz.id}/responder`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    canales: { email: true, whatsapp: false },
                    asunto: 'Respuesta test Bandeja',
                    mensaje_texto: 'Hola, recibimos tu propuesta desde Mendoza.',
                    marcar_atendido: true
                })
            });
            const jRespEmail = await rRespEmail.json();
            assert.strictEqual(rRespEmail.status, 200);
            assert.strictEqual(jRespEmail.resultados.email.simulated, true);
            assert.strictEqual(jRespEmail.consulta.historial_respuestas_json.length, 1);

            // Archivar & Papelera
            await fetch(`${base}/api/bandeja-web/consultas/${prodEnPiz.id}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ carpeta: 'ARCHIVADOS' })
            });
            const rArch = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=ARCHIVADOS`)).json();
            assert.ok(rArch.consultas.some((x) => x.id === prodEnPiz.id));

            await fetch(`${base}/api/bandeja-web/consultas/${prodEnPiz.id}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ carpeta: 'PAPELERA' })
            });
            const rPap = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=PAPELERA`)).json();
            assert.ok(rPap.consultas.some((x) => x.id === prodEnPiz.id));

            const rDescB2B = await fetch(`${base}/api/pizarra/consultas-web/portal-b2b/${testProspId}/descartar`, {
                method: 'POST'
            });
            assert.strictEqual((await rDescB2B.json()).prospecto.estado, 'DESCARTADO');

            // Preferencias globales de UI (public.bunker_preferencias_ui, default false)
            await pool.query(`DELETE FROM public.bunker_preferencias_ui WHERE clave = 'consultas_web_ui'`);
            const rPrefDef = await (await fetch(`${base}/api/bandeja-web/preferencias`)).json();
            assert.strictEqual(rPrefDef.preferencias_ui.mostrar_boton_cabecera_pizarra, false, 'Toggle de cabecera debe arrancar apagado por defecto');

            const rPizDef = await (await fetch(`${base}/api/pizarra/consultas-web`)).json();
            assert.strictEqual(rPizDef.preferencias_ui.mostrar_boton_cabecera_pizarra, false);

            const rPrefOn = await (await fetch(`${base}/api/bandeja-web/preferencias`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mostrar_boton_cabecera_pizarra: true })
            })).json();
            assert.strictEqual(rPrefOn.preferencias_ui.mostrar_boton_cabecera_pizarra, true);

            const rPizOn = await (await fetch(`${base}/api/pizarra/consultas-web`)).json();
            assert.strictEqual(rPizOn.preferencias_ui.mostrar_boton_cabecera_pizarra, true);

            // Restaurar default false
            await fetch(`${base}/api/bandeja-web/preferencias`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mostrar_boton_cabecera_pizarra: false })
            });

            // Recalificación dinámica de subgrupos + sync CRM seguro
            // 1) Precalificación automática
            assert.strictEqual(empEnPiz.subgrupo_comercial, 'EMPRENDER_NODO');
            assert.strictEqual(prodEnPiz.subgrupo_comercial, 'PRODUCTOR_PROVEEDOR');

            // 2) No-Búnker: EMPRENDER_NODO -> MAYORISTA_B2B => CRM pasa a PROSPECTO (categoria_manual = true)
            const rRecal1 = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subgrupo_comercial: 'MAYORISTA_B2B', atendido_por: 'QA-Test' })
            })).json();
            assert.strictEqual(rRecal1.consulta.subgrupo_comercial, 'MAYORISTA_B2B');
            assert.strictEqual(rRecal1.consulta.calificado_manual, true);
            assert.strictEqual(rRecal1.crm_sync.synced, true);
            assert.strictEqual(rRecal1.crm_sync.categoria_nueva, 'PROSPECTO');
            const chAfter1 = await pool.query(`SELECT categoria_contacto, categoria_manual, modo_privacidad FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 LIMIT 1`, [telEmprenderCanon]);
            assert.strictEqual(chAfter1.rows[0].categoria_contacto, 'PROSPECTO');
            assert.strictEqual(chAfter1.rows[0].categoria_manual, true);

            // 3) NO_CALIFICA => NO oculta ni modifica crm_whatsapp_chats
            const rRecalNo = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subgrupo_comercial: 'NO_CALIFICA' })
            })).json();
            assert.strictEqual(rRecalNo.crm_sync.synced, false);
            assert.strictEqual(rRecalNo.crm_sync.motivo, 'NO_CALIFICA_NO_OCULTA_CRM');
            const chAfterNo = await pool.query(`SELECT categoria_contacto, modo_privacidad FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 LIMIT 1`, [telEmprenderCanon]);
            assert.strictEqual(chAfterNo.rows[0].modo_privacidad, 'ACTIVO');

            // 4) Volver a EMPRENDER_NODO => PROSPECTO_NODO
            const rRecalEmp = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subgrupo_comercial: 'EMPRENDER_NODO' })
            })).json();
            assert.strictEqual(rRecalEmp.crm_sync.categoria_nueva, 'PROSPECTO_NODO');

            // 5) CLIENTE_BUNKER protegido: jamás degrada categoría
            await pool.query(
                `UPDATE public.crm_whatsapp_chats SET categoria_contacto = 'CLIENTE_BUNKER' WHERE telefono_normalizado = $1`,
                [telEmprenderCanon]
            );
            const rRecalProt = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ subgrupo_comercial: 'MAYORISTA_B2B' })
            })).json();
            assert.strictEqual(rRecalProt.crm_sync.synced, false);
            assert.strictEqual(rRecalProt.crm_sync.motivo, 'CLIENTE_BUNKER_PROTEGIDO');
            const chProt = await pool.query(`SELECT categoria_contacto FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 LIMIT 1`, [telEmprenderCanon]);
            assert.strictEqual(chProt.rows[0].categoria_contacto, 'CLIENTE_BUNKER');
            // Restaurar a PROSPECTO_NODO para pruebas siguientes
            await pool.query(
                `UPDATE public.crm_whatsapp_chats SET categoria_contacto = 'PROSPECTO_NODO' WHERE telefono_normalizado = $1`,
                [telEmprenderCanon]
            );

            // 6) Filtro por subgrupo y contadores de subgrupos en Bandeja
            const rBandSg = await (await fetch(`${base}/api/bandeja-web/consultas?carpeta=RECIBIDOS&subgrupo=MAYORISTA_B2B`)).json();
            assert.ok(rBandSg.contadores.subgrupos && rBandSg.contadores.subgrupos.MAYORISTA_B2B >= 1);
            assert.ok(rBandSg.consultas.every((x) => x.subgrupo_comercial === 'MAYORISTA_B2B'));

            // 7) Promoción 1-clic a bunker_prospectos (WEB_LAMDASER) + idempotencia
            const rCrearP1 = await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}/crear-prospecto`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nombre_fantasia: 'Dietética Tolosa QA', rubro: 'Dietética', localidad: 'La Plata' })
            });
            assert.strictEqual(rCrearP1.status, 200);
            const jCrearP1 = await rCrearP1.json();
            assert.strictEqual(jCrearP1.ya_existia, false);
            assert.strictEqual(jCrearP1.prospecto.origen_contacto, 'WEB_LAMDASER');
            createdProspIdWeb = jCrearP1.prospecto.id;

            const rCrearP2 = await (await fetch(`${base}/api/bandeja-web/consultas/${empEnPiz.id}/crear-prospecto`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ nombre_fantasia: 'Otra' })
            })).json();
            assert.strictEqual(rCrearP2.ya_existia, true);
            assert.strictEqual(rCrearP2.prospecto.id, createdProspIdWeb);

            // 8) Auditoría estática: menú canónico único en Web Pública y Telemetría, botón oculto default, cero wa.me/mailto:
            const idxHtml = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'index.html'), 'utf8');
            const matchesMenu = idxHtml.match(/href="pages\/consultas-web\.html"/g) || [];
            assert.strictEqual(matchesMenu.length, 1, 'consultas-web.html debe aparecer exactamente 1 vez en index.html');
            const idxWebSec = idxHtml.indexOf('Web Pública y Telemetría');
            const idxLink = idxHtml.indexOf('href="pages/consultas-web.html"');
            assert.ok(idxWebSec > 0 && idxLink > idxWebSec, 'consultas-web.html debe ubicarse bajo Web Pública y Telemetría');
            assert.ok(/id="btn-nav-consultas-web"[^>]*display:\s*none/i.test(idxHtml), 'Botón de cabecera debe arrancar oculto (display: none)');

            ['src/app-etiquetas/pages/consultas-web.html', 'src/app-etiquetas/js/bandeja-consultas-web.js', 'src/app-etiquetas/js/pizarra-consultas-web.js'].forEach((rel) => {
                const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8');
                assert.ok(!/wa\.me|api\.whatsapp\.com|mailto:/i.test(txt), `No debe haber wa.me ni mailto: en ${rel}`);
            });
        } finally {
            srv.close();
            if (testProspId) {
                await pool.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [testProspId]).catch(() => {});
            }
            if (createdProspIdWeb) {
                await pool.query(`DELETE FROM public.bunker_prospectos WHERE id = $1`, [createdProspIdWeb]).catch(() => {});
            }
        }
        pass('Menú canónico + Toggle Pizarra (bunker_preferencias_ui) + Recalificación subgrupos + Sync CRM seguro + Crear Prospecto 1-clic');

        console.log(`\n🎉 TODOS LOS TESTS PASARON (${okCount}/${okCount}).`);
    } finally {
        metaOtpSender.limpiarUltimoDespachoLabMetaOtp();
        await pool.query(
            `DELETE FROM public.web_contacto_otp_eventos WHERE telefono_canonico = ANY($1::text[]) OR ip_origen = ANY($2::text[])`,
            [createdTels, createdIps]
        ).catch(() => {});
        if (createdCodigos.length > 0) {
            await pool.query(`DELETE FROM public.web_consultas_contacto WHERE codigo_consulta = ANY($1::text[])`, [createdCodigos]).catch(() => {});
        }
        await pool.query(
            `DELETE FROM public.web_consultas_contacto WHERE ip_origen = ANY($1::text[])`,
            [createdIps]
        ).catch(() => {});
        for (const tel of createdTels) {
            const ch = await pool.query(`SELECT chat_id FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1`, [tel]).catch(() => ({ rows: [] }));
            for (const row of ch.rows) {
                await pool.query(`DELETE FROM public.crm_whatsapp_mensajes WHERE chat_id = $1`, [row.chat_id]).catch(() => {});
            }
            await pool.query(`DELETE FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1`, [tel]).catch(() => {});
        }
        await pool.end().catch(() => {});
    }
}

run().then(() => process.exit(0)).catch((err) => {
    console.error('❌ FALLÓ TEST:', err);
    process.exit(1);
});
