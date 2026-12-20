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
    const emailProductor = 'test-productor-web@example.org';
    const ipTest = '10.251.251.1';
    const ipRl = '10.251.251.2';

    const createdCodigos = [];
    const createdTels = [telEmprenderCanon, telMayoristaCanon];

    try {
        console.log('🧪 Iniciando tests E2E de Contacto Web Directo, CRM, Anti-Spam y Legales...');
        webContacto._resetRateLimitParaTests();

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

        // 2. Esquema public.web_consultas_contacto
        await webContacto.asegurarEsquemaWebConsultas(pool);
        const tbl = await pool.query(`
            SELECT table_name FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'web_consultas_contacto'
        `);
        assert.strictEqual(tbl.rowCount, 1);
        pass('Tabla public.web_consultas_contacto asegurada');

        // 3. Honeypot anti-spam (éxito silencioso sin persistir ni enviar)
        const hpRes = await webContacto.registrarConsultaWebPublica({
            dbPool: pool,
            payload: { website: 'http://spam.example', nombre: 'Bot', mensaje: 'Spam' },
            ipOrigen: ipTest,
            esperarDespachoInterno: true
        });
        assert.strictEqual(hpRes.success, true);
        assert.strictEqual(hpRes.codigo_consulta, 'WEB-OK');
        const hpDb = await pool.query(`SELECT id FROM public.web_consultas_contacto WHERE nombre = 'Bot' AND ip_origen = $1`, [ipTest]);
        assert.strictEqual(hpDb.rowCount, 0);
        pass('Honeypot anti-spam responde éxito silencioso sin persistir');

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

        // 5. WhatsApp desde /emprender -> outbox + CRM PROSPECTO_NODO/ACTIVO/esperando_respuesta=true + avisos internos simulados
        const empRes = await webContacto.registrarConsultaWebPublica({
            dbPool: pool,
            payload: {
                canal_preferido: 'whatsapp',
                perfil: 'emprender',
                pagina_origen: '/emprender',
                origen_cta: 'hero_emprender',
                nombre: 'Lucía Test Emprender',
                telefono: telEmprender,
                mensaje: 'Hola, quiero conocer cómo funciona abrir mi propia tienda en Tolosa.',
                elapsed_ms: 4200
            },
            ipOrigen: ipTest,
            esperarDespachoInterno: true
        });
        createdCodigos.push(empRes.codigo_consulta);
        assert.strictEqual(empRes.success, true);
        assert.strictEqual(empRes.crm_registrado, true);
        assert.strictEqual(empRes.crm_categoria, 'PROSPECTO_NODO');
        assert.strictEqual(empRes.despacho.wa, 'SIMULADO_LAB');
        assert.strictEqual(empRes.despacho.email, 'SIMULADO_LAB');

        const chatEmp = await pool.query(
            `SELECT categoria_contacto, modo_privacidad, esperando_respuesta FROM public.crm_whatsapp_chats WHERE telefono_normalizado = $1 LIMIT 1`,
            [telEmprenderCanon]
        );
        assert.strictEqual(chatEmp.rowCount, 1);
        assert.strictEqual(chatEmp.rows[0].categoria_contacto, 'PROSPECTO_NODO');
        assert.strictEqual(chatEmp.rows[0].modo_privacidad, 'ACTIVO');
        assert.strictEqual(chatEmp.rows[0].esperando_respuesta, true);
        pass('Consulta WA desde /emprender -> Outbox + CRM PROSPECTO_NODO/ACTIVO + WA/Email internos simulados en Lab');

        // 6. Email desde /productores -> outbox + cero CRM phone + Email interno simulado con replyTo
        const prodRes = await webContacto.registrarConsultaWebPublica({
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
            ipOrigen: ipTest,
            esperarDespachoInterno: true
        });
        createdCodigos.push(prodRes.codigo_consulta);
        assert.strictEqual(prodRes.success, true);
        assert.strictEqual(prodRes.crm_registrado, false);
        assert.strictEqual(prodRes.despacho.wa, 'SIMULADO_LAB');
        assert.strictEqual(prodRes.despacho.email, 'SIMULADO_LAB');
        const dbProd = await pool.query(`SELECT * FROM public.web_consultas_contacto WHERE codigo_consulta = $1`, [prodRes.codigo_consulta]);
        assert.strictEqual(dbProd.rowCount, 1);
        assert.strictEqual(dbProd.rows[0].email, emailProductor);
        assert.strictEqual(dbProd.rows[0].estado_entrega_email, 'SIMULADO_LAB');
        pass('Consulta Email desde /productores -> Outbox + avisos internos simulados (cero auto-respuesta al visitante)');

        // 7. WhatsApp desde / (mayorista) -> CRM PROSPECTO/ACTIVO
        const mayRes = await webContacto.registrarConsultaWebPublica({
            dbPool: pool,
            payload: {
                canal_preferido: 'whatsapp',
                perfil: 'mayorista',
                pagina_origen: '/',
                origen_cta: 'catalogo_modal',
                articulo_referencia: '[CCTSx150] Castañas de Cajú',
                nombre: 'Dietética Test',
                telefono: telMayorista,
                mensaje: 'Quisiera consultar precio mayorista y compra mínima.',
                elapsed_ms: 3500
            },
            ipOrigen: ipTest,
            esperarDespachoInterno: true
        });
        createdCodigos.push(mayRes.codigo_consulta);
        assert.strictEqual(mayRes.crm_categoria, 'PROSPECTO');
        pass('Consulta WA desde / (mayorista) -> CRM PROSPECTO/ACTIVO');

        // 8. Rate-limit IP (max 5 / 15 min)
        for (let i = 0; i < 5; i++) {
            const rlRes = await webContacto.registrarConsultaWebPublica({
                dbPool: pool,
                payload: {
                    canal_preferido: 'email',
                    perfil: 'mayorista',
                    nombre: `Rate Test ${i}`,
                    email: `rl${i}@example.org`,
                    mensaje: 'Prueba de límite de consultas por IP',
                    elapsed_ms: 2500
                },
                ipOrigen: ipRl,
                esperarDespachoInterno: false
            });
            createdCodigos.push(rlRes.codigo_consulta);
        }
        await assert.rejects(
            () => webContacto.registrarConsultaWebPublica({
                dbPool: pool,
                payload: {
                    canal_preferido: 'email',
                    perfil: 'mayorista',
                    nombre: 'Rate Test Over',
                    email: 'rl-over@example.org',
                    mensaje: 'Sexta consulta consecutiva que debe frenarse',
                    elapsed_ms: 2500
                },
                ipOrigen: ipRl
            }),
            (e) => e.statusCode === 429
        );
        pass('Rate-limit por IP bloquea la 6ta consulta en 15 min (HTTP 429)');

        // 9. Auditoría HTML de las 4 páginas: cero mailto:, cero llms/sitemap en footer visible, sitemap en <head>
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
            const footerMatch = html.match(/<footer[\s\S]*?<\/footer>/i);
            assert.ok(footerMatch, `Falta footer en ${rel}`);
            const footerHtml = footerMatch[0];
            assert.ok(!/llms\.txt/i.test(footerHtml), `llms.txt visible en footer de ${rel}`);
            assert.ok(!/sitemap\.xml/i.test(footerHtml), `sitemap.xml visible en footer de ${rel}`);
            assert.ok(footerHtml.includes('href="/privacidad"'), `Falta /privacidad discreto en footer de ${rel}`);
            assert.ok(footerHtml.includes('href="/eliminacion-datos"'), `Falta /eliminacion-datos discreto en footer de ${rel}`);
        }
        pass('4 páginas + institucional.html: cero mailto:, cero wa.me en HTML, cero llms/sitemap en footer, sitemap en <head>');

        // 10. Paridad de páginas legales entre módulo compartido, dist y worker.js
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

        // 11. ERP menu smart link
        const erpHtml = fs.readFileSync(path.join(ROOT, 'src', 'app-etiquetas', 'index.html'), 'utf8');
        assert.ok(erpHtml.includes('id="linkPaginaInstitucionalDinamico"'));
        assert.ok(erpHtml.includes('href="https://lamdaser.com"'));
        assert.ok(erpHtml.includes('/institucional.html'));
        pass('Menú ERP apunta a https://lamdaser.com por defecto y cambia a /institucional.html en local');

        console.log(`\n🎉 TODOS LOS TESTS PASARON (${okCount}/${okCount}).`);
    } finally {
        if (createdCodigos.length > 0) {
            await pool.query(`DELETE FROM public.web_consultas_contacto WHERE codigo_consulta = ANY($1::text[])`, [createdCodigos]).catch(() => {});
        }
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
