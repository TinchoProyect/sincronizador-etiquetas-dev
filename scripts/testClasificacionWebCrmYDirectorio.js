#!/usr/bin/env node
/**
 * Suite de verificación unitaria en Laboratorio — Arquitectura Multipágina lamdaser.com:
 *  1. Clasificación CRM de plantillas nuevas (/, /comprar, /emprender SIN "NODOS", /productores) y viejas.
 *  2. Directorio público de Tiendas Activas (`activo=true, modo_prueba=false, mostrar_en_web_lamda=true`, cero campos sensibles).
 *  3. Allowlist `nodosPublicHostPolicy.js` para `/api/produccion/nodos/publico/directorio-activo`.
 *  4. Validez de las 4 páginas generadas en `pagina-publica-web/dist/`:
 *     - JSON-LD válido y canonical exacto sin barra final
 *     - ES / 中文 presente SOLO en / (ausente en /comprar, /emprender, /productores)
 *     - Higiene estricta en /emprender (cero nodo/nodos, Karina, Paraíso, Barrio Jardín, gratis y sin compromiso, etc.)
 *     - Sintaxis JS válida (vm.Script) en lamda-web-core.js y scripts inline
 *     - sitemap.xml y llms.txt con las 4 rutas canónicas sin barra final
 */

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const crmWhatsappDb = require('../src/services/crmWhatsappDbService');
const nodosCaptacionCrm = require('../src/services/nodosCaptacionCrmService');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const { esApiPublicaNodoPermitida } = require('../src/produccion/config/nodosPublicHostPolicy');
const { WA_PLANTILLAS } = require('./sitio-web/configWeb');
const pool = require('../src/usuarios/pool');

const DIST_DIR = path.join(__dirname, '..', 'pagina-publica-web', 'dist');

async function main() {
    let okCount = 0;
    const check = (name, fn) => {
        try {
            fn();
            console.log(`  ✅ ${name}`);
            okCount++;
        } catch (err) {
            console.error(`  ❌ ${name}:`, err.message);
            throw err;
        }
    };

    const checkAsync = async (name, fn) => {
        try {
            await fn();
            console.log(`  ✅ ${name}`);
            okCount++;
        } catch (err) {
            console.error(`  ❌ ${name}:`, err.message);
            throw err;
        }
    };

    console.log('\n🧪 [1/4] Tests de clasificación CRM (plantillas nuevas multipágina + legacy)...');

    const msgMayorista = WA_PLANTILLAS.mayorista;
    const msgEmprender = WA_PLANTILLAS.emprender;
    const msgMinorista = WA_PLANTILLAS.minorista;
    const msgProductores = WA_PLANTILLAS.productores;
    const msgNodoLegacy = 'Hola LAMDA! Vi en lamdaser.com el modelo de NODOS y me interesa conocer cómo abrir mi propia Tienda Marca Blanca. Mi nombre y zona son: ';
    const msgVieja1 = 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.';
    const msgVieja2 = 'Hola LAMDA, les escribo desde su página oficial.\n\n• *Contacto:* Juan\n• *Comercio:* Dietética';
    const msgCatalogoMay = 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (B2B) del artículo: [NMALX5] Nuez CHLER MPSA AMLGHT x 5kg. Mi nombre y localidad son: ';
    const msgPersonal = 'Che amigo nos vemos hoy a la noche para comer un asado?';

    check('WA_PLANTILLAS.emprender no contiene la palabra "NODOS"', () => {
        assert.strictEqual(/\bnodos?\b/i.test(msgEmprender), false);
    });

    check('esMensajeConsultaWebLamda detecta todas las plantillas nuevas y viejas', () => {
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgMayorista), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgEmprender), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgMinorista), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgProductores), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgNodoLegacy), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgVieja1), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgVieja2), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgCatalogoMay), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgPersonal), false);
    });

    check('esContactoProspectoPorTexto detecta todas las plantillas web', () => {
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0001', '', msgMayorista), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0002', '', msgEmprender), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0003', '', msgMinorista), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0004', '', msgProductores), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('.Lucas Gorchs', '', msgVieja1), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('Amigo', '', msgPersonal), false);
    });

    check('esTextoSenalNodosParaCategoria detecta /emprender SIN palabra "NODOS" y no genera falsos positivos', () => {
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgEmprender), true);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgNodoLegacy), true);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgMayorista), false);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgMinorista), false);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgProductores), false);
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Mayorista -> PROSPECTO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550001', pushname: 'Carlos', contactoNombre: 'Carlos', modoPrivacidad: 'OCULTO', cuerpo: msgMayorista
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: /emprender (sin "NODOS") -> PROSPECTO_NODO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550002', pushname: 'Sofía', contactoNombre: 'Sofía', modoPrivacidad: 'OCULTO', cuerpo: msgEmprender
        });
        assert.strictEqual(cat, 'PROSPECTO_NODO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: /comprar (Minorista) -> PROSPECTO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550003', pushname: 'María', contactoNombre: 'María', modoPrivacidad: 'OCULTO', cuerpo: msgMinorista
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: /productores (con pushname Distribuidora) -> PROSPECTO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5493515550004', pushname: 'Distribuidora del Valle', contactoNombre: 'Distribuidora del Valle', modoPrivacidad: 'ACTIVO', cuerpo: msgProductores
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Plantilla vieja (Lucas Gorchs) -> PROSPECTO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492216613635', pushname: '.Lucas Gorchs', contactoNombre: '.Lucas Gorchs', modoPrivacidad: 'OCULTO', cuerpo: msgVieja1
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Mensaje personal -> PERSONAL', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215559999', pushname: 'Pedro Perez', contactoNombre: 'Pedro Perez', modoPrivacidad: 'ACTIVO', cuerpo: msgPersonal
        });
        assert.strictEqual(cat, 'PERSONAL');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Bot/spam -> IGNORADO_BOT', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5491144445555', pushname: 'Mercado Pago', contactoNombre: 'Mercado Pago', modoPrivacidad: 'ACTIVO', cuerpo: 'Tu transferencia'
        });
        assert.strictEqual(cat, 'IGNORADO_BOT');
    });

    console.log('\n🏪 [2/4] Test de obtenerDirectorioPublicoNodosActivos()...');
    await checkAsync('Solo nodos activo=true, modo_prueba=false, mostrar_en_web_lamda=true y cero campos sensibles', async () => {
        const nodos = await nodosService.obtenerDirectorioPublicoNodosActivos();
        assert.ok(Array.isArray(nodos), 'debe devolver un array');
        const slugs = nodos.map((n) => n.slug);
        console.log('     Slugs expuestos:', slugs);
        for (const p of ['manso', 'moro', 'kiosco-avenida', 'pulpha', 'colmenares-magdalena']) {
            assert.ok(!slugs.includes(p), `No debe exponer nodo en modo prueba: ${p}`);
        }
        assert.ok(slugs.includes('paraiso'), 'Debe incluir paraiso');
        assert.ok(slugs.includes('agape'), 'Debe incluir agape');

        const camposProhibidos = ['gestor_telefono', 'gestor_email', 'gestor_token', 'cbu_display', 'alias_bancario_display', 'bunker_cliente_id', 'cliente_madre_bunker_id', 'margen_gestor_default_pct'];
        for (const n of nodos) {
            for (const c of camposProhibidos) {
                assert.strictEqual(n[c], undefined, `Campo sensible filtrado: ${c}`);
            }
            assert.ok(n.url_tienda.startsWith('https://tienda.lamdaser.com/tienda/'), 'url_tienda debe usar dominio público');
        }
    });

    console.log('\n🔒 [3/4] Test de nodosPublicHostPolicy...');
    check('GET/HEAD/OPTIONS /api/produccion/nodos/publico/directorio-activo permitidos en host público', () => {
        assert.strictEqual(esApiPublicaNodoPermitida('GET', '/api/produccion/nodos/publico/directorio-activo'), true);
        assert.strictEqual(esApiPublicaNodoPermitida('HEAD', '/api/produccion/nodos/publico/directorio-activo'), true);
        assert.strictEqual(esApiPublicaNodoPermitida('OPTIONS', '/api/produccion/nodos/publico/directorio-activo'), true);
        assert.strictEqual(esApiPublicaNodoPermitida('POST', '/api/produccion/nodos/publico/directorio-activo'), false);
    });

    console.log('\n🌐 [4/4] Validación multipágina en pagina-publica-web/dist/...');
    const pages = [
        { file: 'index.html', canonical: 'https://lamdaser.com/', hasLang: true, expectTypes: ['WholesaleStore', 'Organization', 'WebSite'] },
        { file: 'institucional.html', canonical: 'https://lamdaser.com/', hasLang: true, expectTypes: ['WholesaleStore', 'Organization', 'WebSite'] },
        { file: path.join('comprar', 'index.html'), canonical: 'https://lamdaser.com/comprar', hasLang: false, expectTypes: ['CollectionPage', 'ItemList', 'BreadcrumbList'] },
        { file: path.join('emprender', 'index.html'), canonical: 'https://lamdaser.com/emprender', hasLang: false, expectTypes: ['Service', 'FAQPage', 'BreadcrumbList'] },
        { file: path.join('productores', 'index.html'), canonical: 'https://lamdaser.com/productores', hasLang: false, expectTypes: ['Service', 'BreadcrumbList'] }
    ];

    check('lamda-web-core.js compila sin errores de sintaxis', () => {
        const corePath = path.join(DIST_DIR, 'web-assets', 'lamda-web-core.js');
        assert.ok(fs.existsSync(corePath), 'Debe existir lamda-web-core.js');
        const code = fs.readFileSync(corePath, 'utf8');
        new vm.Script(code, { filename: 'lamda-web-core.js' });
        assert.ok(code.includes('VISTA_WEB_MAYORISTA'), 'Debe incluir VISTA_WEB_MAYORISTA');
        assert.ok(code.includes('VISTA_WEB_COMPRAR'), 'Debe incluir VISTA_WEB_COMPRAR');
        assert.ok(code.includes('VISTA_WEB_EMPRENDER'), 'Debe incluir VISTA_WEB_EMPRENDER');
        assert.ok(code.includes('VISTA_WEB_PRODUCTORES'), 'Debe incluir VISTA_WEB_PRODUCTORES');
    });

    for (const p of pages) {
        check(`Validación SEO/JS/idioma de ${p.file}`, () => {
            const full = path.join(DIST_DIR, p.file);
            assert.ok(fs.existsSync(full), `Falta archivo ${full}`);
            const html = fs.readFileSync(full, 'utf8');

            // Canonical exacto
            assert.ok(html.includes(`<link rel="canonical" href="${p.canonical}">`), `Canonical incorrecto en ${p.file}`);

            // JSON-LD válido
            const ldMatch = html.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/i);
            assert.ok(ldMatch, `Falta JSON-LD en ${p.file}`);
            const ld = JSON.parse(ldMatch[1]);
            assert.ok(Array.isArray(ld['@graph']), `JSON-LD sin @graph en ${p.file}`);
            const types = ld['@graph'].flatMap((g) => Array.isArray(g['@type']) ? g['@type'] : [g['@type']]);
            for (const t of p.expectTypes) {
                assert.ok(types.includes(t), `Falta @type ${t} en ${p.file}`);
            }

            // ES / 中文 solo en /
            const hasLangBtn = html.includes('id="btnLangZh"');
            assert.strictEqual(hasLangBtn, p.hasLang, `Visibilidad de selector ES/中文 incorrecta en ${p.file}`);

            // Scripts inline válidos
            const scripts = [...html.matchAll(/<script(?![^>]*application\/ld\+json)(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
            for (let i = 0; i < scripts.length; i++) {
                new vm.Script(scripts[i][1], { filename: `${p.file}-inline-${i}.js` });
            }
        });
    }

    check('Higiene estricta en /emprender (cero nodos, Karina, Paraíso, Barrio Jardín, bonos ni "gratis y sin compromiso")', () => {
        const html = fs.readFileSync(path.join(DIST_DIR, 'emprender', 'index.html'), 'utf8');
        const visible = html
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ');
        for (const [label, re] of [
            ['nodo/nodos', /\bnodos?\b/i],
            ['Karina', /karina/i],
            ['Paraíso', /para[ií]so/i],
            ['Barrio Jardín', /barrio\s+jard[ií]n/i],
            ['gratis y sin compromiso', /gratis\s+y\s+sin\s+compromiso/i],
            ['120.000', /120\.000/],
            ['5 días', /5\s*d[ií]as/i],
            ['0% interés', /0%\s*(de\s*)?inter[eé]s/i],
            ['Lista 8', /lista\s*8/i],
            ['usted', /\busted\b/i],
            ['SKU CCTS', /ccts/i]
        ]) {
            assert.strictEqual(re.test(visible), false, `Texto prohibido "${label}" encontrado en /emprender`);
        }
        assert.ok(html.includes('id="simuladorMargenRange"'), 'Debe incluir el simulador interactivo de margen');
        assert.ok(visible.includes('Te habilitamos una tienda en Modo Prueba'), 'Debe incluir el texto de cierre Modo Prueba');
    });

    check('sitemap.xml y llms.txt incluyen las 4 URLs canónicas sin barra final', () => {
        const sitemap = fs.readFileSync(path.join(DIST_DIR, 'sitemap.xml'), 'utf8');
        const llms = fs.readFileSync(path.join(DIST_DIR, 'llms.txt'), 'utf8');
        for (const u of ['https://lamdaser.com/', 'https://lamdaser.com/comprar', 'https://lamdaser.com/emprender', 'https://lamdaser.com/productores']) {
            assert.ok(sitemap.includes(`<loc>${u}</loc>`), `Falta ${u} en sitemap.xml`);
            assert.ok(llms.includes(u), `Falta ${u} en llms.txt`);
        }
    });

    console.log(`\n🎉 TODOS LOS TESTS PASARON (${okCount} verificaciones OK).`);
    await pool.end();
}

main().catch(async (err) => {
    console.error('\n❌ FALLO EN TESTS:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
