#!/usr/bin/env node
'use strict';

require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');

if (String(process.env.DB_NAME || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
    console.error('❌ [ABORT] Este test SOLO puede correr contra etiquetas_pruebas.');
    process.exit(1);
}

const pool = require('../src/usuarios/pool');
const nodosCaptacion = require('../src/services/nodosCaptacionCrmService');
const agenteHibrido = require('../src/services/whatsappAgenteHibridoLlmService');

const ROOT = path.resolve(__dirname, '..');

async function run() {
    let ok = 0;
    const pass = (m) => { ok++; console.log(`  ✅ ${m}`); };

    try {
        console.log('🧪 Tests de Bloque A (Deep-link / Bandeja respirable) + Bloque B (Agentes WA / modo_prueba=false)...');

        // 1. obtenerReferenciasNodosActivos() devuelve SOLO modo_prueba=false y mostrar_en_web_lamda=true
        const refs = await nodosCaptacion.obtenerReferenciasNodosActivos({ forceRefresh: true });
        const slugs = refs.map((r) => r.slug);
        assert.deepStrictEqual(slugs.sort(), ['agape', 'paraiso'], `Se esperaba únicamente ['agape','paraiso'], llegó: ${JSON.stringify(slugs)}`);
        ['manso', 'moro', 'pulpha', 'colmenares-magdalena', 'kiosco-avenida'].forEach((prohibido) => {
            assert.ok(!slugs.includes(prohibido), `No debe exponer tienda en modo prueba: ${prohibido}`);
        });
        pass(`obtenerReferenciasNodosActivos() expone solo tiendas públicas activas: ${JSON.stringify(slugs)}`);

        // 2. Fallback estático limpio (sin manso ni moro)
        const fbSlugs = nodosCaptacion.REFERENCIAS_NODOS_FALLBACK.map((r) => r.slug);
        assert.deepStrictEqual(fbSlugs.sort(), ['agape', 'paraiso']);
        pass('REFERENCIAS_NODOS_FALLBACK contiene solo paraiso y agape');

        // 3. buscarNodoExistenteDeContacto() sigue detectando nodos en modo prueba para uso interno
        const nodoPruebaRow = await pool.query(
            `SELECT id, slug, gestor_telefono FROM public.nodos_maestro WHERE activo = true AND modo_prueba = true AND gestor_telefono IS NOT NULL LIMIT 1`
        );
        if (nodoPruebaRow.rowCount > 0) {
            const np = nodoPruebaRow.rows[0];
            const found = await nodosCaptacion.buscarNodoExistenteDeContacto({ telefonoNormalizado: np.gestor_telefono });
            assert.ok(found && found.slug === np.slug, 'buscarNodoExistenteDeContacto debe reconocer gestores de prueba internamente');
            pass(`buscarNodoExistenteDeContacto() reconoce internamente gestor de prueba (${np.slug})`);
        }

        // 4. formatearBurbuja2DemoNodo() y construirBloqueConocimientoModeloNodos() sin jerga "Nodo" ni marcas en prueba
        const demoTxt = nodosCaptacion.formatearBurbuja2DemoNodo({ perfil: 'VECINOS', nodosReferencia: refs });
        assert.ok(demoTxt.includes('https://tienda.lamdaser.com/tienda/paraiso'));
        assert.ok(!/\bnodos?\b/i.test(demoTxt), `formatearBurbuja2DemoNodo no debe mencionar "nodo": ${demoTxt}`);
        assert.ok(!/manso|moro/i.test(demoTxt), 'No debe mencionar tiendas en prueba');

        const bloqueCon = nodosCaptacion.construirBloqueConocimientoModeloNodos(refs);
        assert.ok(bloqueCon.includes('https://lamdaser.com/emprender'));
        assert.ok(bloqueCon.includes('Tienda en Modo Prueba'));
        assert.ok(!/manso|moro|defensa|goleador|casa\s+dionisio/i.test(bloqueCon), 'Bloque de conocimiento contiene términos viejos o marcas en prueba');
        pass('Copy de Tienda Propia alineado a lamdaser.com/emprender (cero "Nodo", cero manso/moro/defensa-goleador)');

        // 5. detectarContextoHiloNodosWa() sin falsos positivos ni "casa dionisio"
        const detFalso = nodosCaptacion.detectarContextoHiloNodosWa({
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola, nos juntamos el lunes por un proyecto nuevo en el barrio?' }],
            categoriaContacto: 'PROSPECTO'
        });
        assert.strictEqual(detFalso.esFrenteNodos, false, 'Frases ambiguas sueltas no deben activar NODOS automáticamente');

        const detSubgrupo = nodosCaptacion.detectarContextoHiloNodosWa({
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.' }],
            categoriaContacto: 'PROSPECTO',
            subgrupoWeb: 'EMPRENDER_NODO'
        });
        assert.strictEqual(detSubgrupo.esFrenteNodos, true, 'subgrupoWeb=EMPRENDER_NODO debe activar Tienda Propia');
        pass('detectarContextoHiloNodosWa() sin falsos positivos y conectado a subgrupoWeb');

        // 6. Enrutamiento de resolverCarrilYAgenteEspecialista()
        // 6a) Caso real .Lucas Gorchs (sin ficha, plantilla web genérica, MAYORISTA_B2B) -> PROSPECTO_WEB_CALIFICACION
        const rLucas = agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola LAMDA, vi su página web y me gustaría establecer contacto comercial.' }],
            categoriaContacto: 'PROSPECTO',
            bunkerClienteId: null,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.strictEqual(rLucas.agente, 'PROSPECTO_WEB_CALIFICACION');

        // 6b) CONSUMIDOR_FINAL / PRODUCTOR_PROVEEDOR / CONSULTA_GENERAL sin ficha -> PROSPECTO_WEB_CALIFICACION
        for (const sg of ['CONSUMIDOR_FINAL', 'PRODUCTOR_PROVEEDOR', 'CONSULTA_GENERAL']) {
            const rs = agenteHibrido.resolverCarrilYAgenteEspecialista({
                agenteObjetivo: 'AUTO',
                mensajesRecientes: [{ from_me: false, cuerpo: 'Hola, consulto precios.' }],
                categoriaContacto: 'PROSPECTO',
                bunkerClienteId: null,
                contextoWebProspecto: { consulta_web: { subgrupo_comercial: sg } }
            });
            assert.strictEqual(rs.agente, 'PROSPECTO_WEB_CALIFICACION', `${sg} debe ir a PROSPECTO_WEB_CALIFICACION`);
        }

        // 6c) EMPRENDER_NODO sin ficha -> NODOS_RESPUESTA
        const rEmp = agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola, quiero saber cómo funciona tener mi tienda.' }],
            categoriaContacto: 'PROSPECTO',
            bunkerClienteId: null,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'EMPRENDER_NODO' } }
        });
        assert.strictEqual(rEmp.agente, 'NODOS_RESPUESTA');

        // 6d) Prospecto sin ficha pidiendo kilos/cajas explícitamente -> VENTAS_COTIZADOR
        const rCot = agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Hola, cuanto sale la caja de 5kg de nuez mariposa?' }],
            categoriaContacto: 'PROSPECTO',
            bunkerClienteId: null,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.strictEqual(rCot.agente, 'VENTAS_COTIZADOR');

        // 6e) CLIENTE_BUNKER intacto (reclamo, cobranza, logística, ventas)
        assert.strictEqual(agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Me vino roto un paquete y faltaron 2 bolsas' }],
            categoriaContacto: 'CLIENTE_BUNKER',
            bunkerClienteId: 10
        }).agente, 'RECLAMO_DEVOLUCION');
        assert.strictEqual(agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Ya te transferi, ahi va el comprobante' }],
            categoriaContacto: 'CLIENTE_BUNKER',
            bunkerClienteId: 10
        }).agente, 'COBRANZA_COMPROBANTES');
        assert.strictEqual(agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'A que hora pasa el camion hoy?' }],
            categoriaContacto: 'CLIENTE_BUNKER',
            bunkerClienteId: 10
        }).agente, 'LOGISTICA_ENTREGAS');
        assert.strictEqual(agenteHibrido.resolverCarrilYAgenteEspecialista({
            agenteObjetivo: 'AUTO',
            mensajesRecientes: [{ from_me: false, cuerpo: 'Pasame 2kg de almendras' }],
            categoriaContacto: 'CLIENTE_BUNKER',
            bunkerClienteId: 10
        }).agente, 'VENTAS_COTIZADOR');
        pass('Enrutamiento determinista verificado (PROSPECTO_WEB_CALIFICACION, NODOS_RESPUESTA, VENTAS_COTIZADOR y CLIENTE_BUNKER intacto)');

        // 7. Prompts alineados
        const pProsp = agenteHibrido.construirPromptEspecialistaWa({
            carril: 'ENTRANTE',
            agente: 'PROSPECTO_WEB_CALIFICACION',
            yaHablamosHoy: false,
            nodosReferencia: refs,
            contextoWebProspecto: { consulta_web: { subgrupo_comercial: 'MAYORISTA_B2B' } }
        });
        assert.ok(pProsp.includes('https://portal.lamdaser.com'));
        assert.ok(pProsp.includes('https://lamdaser.com/comprar'));
        assert.ok(pProsp.includes('https://lamdaser.com/productores'));
        assert.ok(pProsp.includes('https://lamdaser.com/emprender'));
        assert.ok(!/manso|moro|casa\s+dionisio/i.test(pProsp));

        const pNodos = agenteHibrido.construirPromptEspecialistaWa({
            carril: 'ENTRANTE',
            agente: 'NODOS_RESPUESTA',
            yaHablamosHoy: false,
            nodosReferencia: refs
        });
        assert.ok(pNodos.includes('https://lamdaser.com/emprender'));
        assert.ok(pNodos.includes('Tienda en Modo Prueba'));
        assert.ok(!/manso|moro|casa\s+dionisio/i.test(pNodos));
        pass('Prompts de PROSPECTO_WEB_CALIFICACION y NODOS_RESPUESTA alineados sin marcas en prueba');

        // 8. Auditoría estática de deep-link, Bandeja respirable y cero wa.me/mailto:
        const bandejaJs = fs.readFileSync(path.join(ROOT, 'src/app-etiquetas/js/bandeja-consultas-web.js'), 'utf8');
        const bandejaHtml = fs.readFileSync(path.join(ROOT, 'src/app-etiquetas/pages/consultas-web.html'), 'utf8');
        const hubJs = fs.readFileSync(path.join(ROOT, 'src/app-etiquetas/js/crm-whatsapp-hub.js'), 'utf8');
        const mesaJs = fs.readFileSync(path.join(ROOT, 'src/app-etiquetas/js/crm-whatsapp-mesa-agentes.js'), 'utf8');

        assert.ok(bandejaJs.includes('abrir_wa') && bandejaJs.includes('wa_chat') && bandejaJs.includes('lamda_wa_nav') && bandejaJs.includes('lamda_pizarra_principal'));
        assert.ok(hubJs.includes('procesarDeepLinkConsolaWa') && hubJs.includes('lamda_wa_nav') && hubJs.includes('PROSPECTO_WEB_CALIFICACION'));
        assert.ok(bandejaHtml.includes('id="bw-filter-subgrupo"') && bandejaHtml.includes('id="bw-filter-canal"'));
        assert.ok(!/próximamente|Preparar tarea/i.test(bandejaJs), 'No debe quedar el placeholder visual de Tareas futuras');
        assert.ok(!/manso|moro/i.test(mesaJs), 'crm-whatsapp-mesa-agentes.js no debe tener fallbacks manso/moro');

        [
            ['bandeja-consultas-web.js', bandejaJs],
            ['consultas-web.html', bandejaHtml],
            ['crm-whatsapp-mesa-agentes.js', mesaJs]
        ].forEach(([name, src]) => {
            assert.ok(!/wa\.me|api\.whatsapp\.com|mailto:/i.test(src), `No debe haber wa.me ni mailto: en ${name}`);
        });
        pass('Auditoría estática de deep-link, Bandeja respirable, fallbacks limpios y cero wa.me/mailto: OK');

        console.log(`\n🎉 TODOS LOS TESTS DE BLOQUE A + B PASARON (${ok}/${ok}).`);
    } finally {
        await pool.end().catch(() => {});
    }
}

run().then(() => process.exit(0)).catch((err) => {
    console.error('❌ FALLÓ TEST:', err);
    process.exit(1);
});
