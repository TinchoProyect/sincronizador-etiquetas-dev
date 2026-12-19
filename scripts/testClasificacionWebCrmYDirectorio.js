#!/usr/bin/env node
/**
 * Suite de verificación unitaria en Laboratorio:
 *  1. Clasificación CRM de plantillas web (nuevas y viejas -> PROSPECTO / PROSPECTO_NODO, nunca OCULTO ni PROVEEDOR).
 *  2. Directorio público de Tiendas Activas (`activo=true, modo_prueba=false, mostrar_en_web_lamda=true`, cero campos sensibles).
 *  3. Allowlist `nodosPublicHostPolicy.js` para el nuevo endpoint público.
 *  4. Validez de JSON-LD y JS inline en `src/logistica/institucional.html`.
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
const pool = require('../src/usuarios/pool');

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

    console.log('\n🧪 [1/4] Tests de clasificación CRM (plantillas nuevas y viejas)...');

    const msgMayorista = 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (comercio / gastronomía / producción). Mi nombre y localidad son: ';
    const msgNodo = 'Hola LAMDA! Vi en lamdaser.com el modelo de NODOS y me interesa conocer cómo abrir mi propia Tienda Marca Blanca. Mi nombre y zona son: ';
    const msgMinorista = 'Hola LAMDA! Te escribo desde lamdaser.com por una compra MINORISTA (consumo personal / pequeño emprendimiento). Estoy en la zona de: ';
    const msgProveedor = 'Hola LAMDA! Te escribo desde lamdaser.com como PRODUCTOR / PROVEEDOR del interior para conversar sobre distribución o rondas de Pool de Compras Conjuntas en La Plata. Mi nombre y producto son: ';
    const msgVieja1 = 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.';
    const msgVieja2 = 'Hola LAMDA, les escribo desde su página oficial.\n\n• *Contacto:* Juan\n• *Comercio:* Dietética';
    const msgCatalogoMay = 'Hola LAMDA! Te escribo desde lamdaser.com por abastecimiento MAYORISTA (B2B) del artículo: [NMALX5] Nuez CHLER MPSA AMLGHT x 5kg. Mi nombre y localidad son: ';
    const msgPersonal = 'Che amigo nos vemos hoy a la noche para comer un asado?';

    check('esMensajeConsultaWebLamda detecta plantillas nuevas y viejas', () => {
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgMayorista), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgNodo), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgMinorista), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgProveedor), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgVieja1), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgVieja2), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgCatalogoMay), true);
        assert.strictEqual(crmWhatsappDb.esMensajeConsultaWebLamda(msgPersonal), false);
    });

    check('esContactoProspectoPorTexto detecta todas las plantillas web', () => {
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0001', '', msgMayorista), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0002', '', msgMinorista), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('+54 9 221 555-0003', '', msgProveedor), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('.Lucas Gorchs', '', msgVieja1), true);
        assert.strictEqual(crmWhatsappDb.esContactoProspectoPorTexto('Amigo', '', msgPersonal), false);
    });

    check('esTextoSenalNodosParaCategoria detecta nueva plantilla de Nodo / Marca Blanca', () => {
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgNodo), true);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgMayorista), false);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgMinorista), false);
        assert.strictEqual(nodosCaptacionCrm.esTextoSenalNodosParaCategoria(msgProveedor), false);
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Mayorista -> PROSPECTO (aun si venia OCULTO)', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550001', pushname: 'Carlos', contactoNombre: 'Carlos', modoPrivacidad: 'OCULTO', cuerpo: msgMayorista
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Nodo Marca Blanca -> PROSPECTO_NODO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550002', pushname: 'Sofía', contactoNombre: 'Sofía', modoPrivacidad: 'OCULTO', cuerpo: msgNodo
        });
        assert.strictEqual(cat, 'PROSPECTO_NODO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Minorista -> PROSPECTO', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5492215550003', pushname: 'María', contactoNombre: 'María', modoPrivacidad: 'OCULTO', cuerpo: msgMinorista
        });
        assert.strictEqual(cat, 'PROSPECTO');
    });

    await checkAsync('determinarCategoriaContactoAutomatica: Productor/Pool con pushname "Distribuidora X" -> PROSPECTO (nunca PROVEEDOR)', async () => {
        const cat = await crmWhatsappDb.determinarCategoriaContactoAutomatica({
            telefono: '5493515550004', pushname: 'Distribuidora del Valle', contactoNombre: 'Distribuidora del Valle', modoPrivacidad: 'ACTIVO', cuerpo: msgProveedor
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

    console.log('\n🌐 [4/4] Validación de JSON-LD y JS inline en src/logistica/institucional.html...');
    check('JSON-LD válido (WholesaleStore + ItemList) y script inline sin errores de sintaxis', () => {
        const htmlPath = path.join(__dirname, '..', 'src', 'logistica', 'institucional.html');
        const html = fs.readFileSync(htmlPath, 'utf8');

        const ldMatch = html.match(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/i);
        assert.ok(ldMatch, 'Debe incluir JSON-LD');
        const ld = JSON.parse(ldMatch[1]);
        assert.ok(Array.isArray(ld['@graph']), 'JSON-LD debe tener @graph');
        assert.ok(ld['@graph'].some((g) => Array.isArray(g['@type']) && g['@type'].includes('WholesaleStore')), 'Debe conservar WholesaleStore');
        assert.ok(ld['@graph'].some((g) => g['@type'] === 'ItemList'), 'Debe incluir ItemList de Tiendas Activas');

        const scripts = [...html.matchAll(/<script(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/gi)];
        assert.ok(scripts.length >= 1, 'Debe tener script inline');
        for (let i = 0; i < scripts.length; i++) {
            new vm.Script(scripts[i][1], { filename: `institucional-inline-${i}.js` });
        }
        assert.ok(html.includes('id="modalSelectorWa"'), 'Debe existir modalSelectorWa');
        assert.ok(html.includes('id="tiendas-activas"'), 'Debe existir sección #tiendas-activas');
        assert.ok(html.includes('id="red-de-nodos"'), 'Debe existir sección #red-de-nodos');
        assert.ok(html.includes('id="productores-pool"'), 'Debe existir sección #productores-pool');
        assert.ok(html.includes('id="modalConsultaArticulo"'), 'Debe existir modal de consulta por artículo');
    });

    console.log(`\n🎉 TODOS LOS TESTS PASARON (${okCount} verificaciones OK).`);
    await pool.end();
}

main().catch(async (err) => {
    console.error('\n❌ FALLO EN TESTS:', err);
    try { await pool.end(); } catch (_) {}
    process.exit(1);
});
