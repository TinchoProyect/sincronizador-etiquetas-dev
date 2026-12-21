'use strict';

require('dotenv').config();
if (!process.env.NODOS_PUBLIC_BASE_URL) {
    process.env.NODOS_PUBLIC_BASE_URL = 'http://127.0.0.1:3004';
}

const assert = require('assert');
const http = require('http');
const express = require('express');
const db = require('../src/produccion/config/database');
const { asegurarEsquemaEtapa12Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa12Nodos');
const { asegurarEsquemaEtapa13Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa13Nodos');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');
const nodosGobernanzaService = require('../src/produccion/services/nodosGobernanzaEscalableService');
const costosGrafoService = require('../src/produccion/services/costosGrafoService');
const nodosRoutes = require('../src/produccion/routes/nodosBarrialesRoutes');

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u;

function crearServidorHttpPruebas() {
    const app = express();
    app.use(express.json({ limit: '5mb' }));
    app.use('/api/produccion/nodos', nodosRoutes);
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

async function httpJson(url, opts = {}) {
    const r = await fetch(url, {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const text = await r.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    return { status: r.status, json };
}

async function capturarBaseline() {
    const [
        baRes, artRes, recRes, bccRes, catRes, ofRes, dicRes, relRes, pfRes, pcRes
    ] = await Promise.all([
        db.query('SELECT COUNT(*)::int AS c FROM public.bunker_articulos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.articulos'),
        db.query('SELECT COUNT(*)::int AS c FROM public.recetas'),
        db.query('SELECT COUNT(*)::int AS c FROM public.bunker_combos_componentes'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_articulos_catalogo'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_ofertas_gestor'),
        db.query('SELECT COUNT(*)::int AS c, COALESCE(MAX(id), 0)::int AS max_id FROM public.bunker_diccionario'),
        db.query('SELECT COUNT(*)::int AS c, COALESCE(MAX(id), 0)::int AS max_id FROM public.bunker_relacion_atributo_principal'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_fracciones'),
        db.query('SELECT COUNT(*)::int AS c FROM public.nodos_propuestas_combos')
    ]);
    return {
        bunker_articulos: baRes.rows[0].c,
        articulos: artRes.rows[0].c,
        recetas: recRes.rows[0].c,
        bunker_combos_componentes: bccRes.rows[0].c,
        nodos_articulos_catalogo: catRes.rows[0].c,
        nodos_ofertas_gestor: ofRes.rows[0].c,
        bunker_diccionario: dicRes.rows[0].c,
        bunker_relacion_atributo_principal: relRes.rows[0].c,
        nodos_propuestas_fracciones: pfRes.rows[0].c,
        nodos_propuestas_combos: pcRes.rows[0].c,
        _maxDicId: dicRes.rows[0].max_id,
        _maxRelId: relRes.rows[0].max_id
    };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe ejecutarse EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    await asegurarEsquemaEtapa12Nodos(null, { log: false });
    await asegurarEsquemaEtapa13Nodos(null, { log: false });

    const NODO_A = { id: 2, slug: 'manso', nombre: 'MANSO' };       // ACTIVO
    const NODO_B = { id: 1, slug: 'paraiso', nombre: 'Paraíso' };   // Temporalmente MODO_PRUEBA en parte del test
    const ING_HIJO_ID = 76;     // MCVX500G (Maní Virginia Con Cáscara)
    const SKU_HIJO_1 = 'MCVX500G';
    const SKU_HIJO_2 = 'GSX500G';
    const ENVASE_COMBO_ID = 175; // Bolsa 40 x 50
    const ENVASE_FRACC_ID = 178;
    const TARIFA_ID = 3;
    const USUARIO_TARIFA_ID = 5;

    const nodosOrigRes = await db.query(
        'SELECT id, COALESCE(modo_prueba, false) AS modo_prueba FROM public.nodos_maestro WHERE id = ANY($1::int[])',
        [[NODO_A.id, NODO_B.id]]
    );
    const modosOrig = new Map(nodosOrigRes.rows.map(r => [Number(r.id), Boolean(r.modo_prueba)]));

    // Snapshot preventivo de filas existentes que puedan verse afectadas por cascada de ING_HIJO_ID / TARIFA_ID
    const ingOrigRes = await db.query('SELECT id, costo_patron FROM public.ingredientes WHERE id = $1', [ING_HIJO_ID]);
    const ingCostoOrig = Number(ingOrigRes.rows[0].costo_patron);
    const tarOrigRes = await db.query('SELECT id, valor_hora FROM public.colaboradores_tarifas WHERE id = $1', [TARIFA_ID]);
    const tarValorOrig = Number(tarOrigRes.rows[0].valor_hora);

    const snapCatReal = await db.query(`
        SELECT id, costo_insumo_kg, costo_insumo_fraccion, costo_envase_aplicado, costo_etiqueta_aplicado,
               tarifa_colaborador_id, valor_hora_aplicado, segundos_fraccionamiento, costo_mano_obra_aplicado,
               costo_puro_total, precio_base_nodo_neto, precio_base_nodo_final, precio_sugerido_vecino, margen_lamda_pct
        FROM public.nodos_articulos_catalogo
    `);
    const snapOfeReal = await db.query(`
        SELECT id, precio_base_nodo_snapshot, precio_venta_vecino, precio_venta_vecino_anterior,
               ganancia_unitaria_gestor, alerta_cambio_costo
        FROM public.nodos_ofertas_gestor
    `);
    const snapLaReal = await db.query(`
        SELECT id, costo_base_sobrescrito, precio_final, margen_ganancia, costo_tiempo, mano_obra_activa,
               tarifa_colaborador_id, minutos_mano_obra
        FROM public.bunker_lista_articulos
    `);
    const snapBaReal = await db.query(`
        SELECT articulo_id, costo_base, minutos_mano_obra, tarifa_colaborador_id
        FROM public.bunker_articulos
    `);

    const base = await capturarBaseline();
    const { server, baseUrl } = await crearServidorHttpPruebas();

    const skusLimpiar = [];
    const catIdsLimpiar = [];
    const propComboIdsLimpiar = [];
    const propFraccIdsLimpiar = [];
    let tryError = null;

    try {
        // 1. Paridad global de Costos sin fallos ni colisiones
        const paridad = await costosGrafoService.auditarParidadPadron(db);
        assert.strictEqual(paridad.ok, true, 'auditarParidadPadron debe responder ok: true');
        console.log('✅ 1. auditarParidadPadron(db) ejecutado sin errores.');

        // 2. Nodo A (ACTIVO) solicita Combo -> Admin aprueba (Modo 1, 25%, 60s) + Anti-emoji + Requester-only
        const itemsCombo = [
            { componente_articulo_id: SKU_HIJO_1, cantidad: 1 },
            { componente_articulo_id: SKU_HIJO_2, cantidad: 1 }
        ];
        const propComboA = await combosCompuestosService.crearPropuestaComboGestor({
            nodo_solicitante_id: NODO_A.id,
            items: itemsCombo,
            alias_vidriera_sugerido: 'Combo E2E Mix 🧡',
            categoria_vidriera_sugerida: 'Combos Test',
            comentario_gestor: 'Prueba E2E ciclo de vida'
        });
        propComboIdsLimpiar.push(Number(propComboA.id));
        assert.strictEqual(propComboA.es_simulacion, false);
        assert.match(String(propComboA.codigo_propuesta), /^PROP-CMB-/);

        const resAprobA = await combosCompuestosService.cotizarYAprobarCombo({
            propuesta_combo_id: propComboA.id,
            definicion_combo: 'E2E Mani Grana Test 🧡',
            modo_precio_combo: 'COSTO_MAS_MARGEN',
            margen_lamda_pct: 25,
            segundos_armado: 60,
            insumo_envase_id: ENVASE_COMBO_ID,
            tarifa_colaborador_id: TARIFA_ID
            // Importante: NO enviamos nodos_habilitados_ids para comprobar pre-tildado/habilitación exclusiva del solicitante
        });
        const comboSku = resAprobA.sku_oficial;
        const comboCatId = Number(resAprobA.catalogo.id);
        skusLimpiar.push(comboSku);
        catIdsLimpiar.push(comboCatId);

        assert.strictEqual(EMOJI_RE.test(resAprobA.catalogo.nombre_publico), false, 'nombre_publico oficial no debe contener emojis');
        assert.strictEqual(EMOJI_RE.test(resAprobA.catalogo.nomenclatura_bunker), false, 'nomenclatura_bunker oficial no debe contener emojis');
        assert.strictEqual(resAprobA.catalogo.precio_manual_override, null, 'Modo 1 no debe grabar precio_manual_override');

        const baComboRes = await db.query(
            `SELECT descripcion_generada, minutos_mano_obra, tarifa_colaborador_id, costo_base
             FROM public.bunker_articulos WHERE articulo_id = $1`,
            [comboSku]
        );
        const baCombo = baComboRes.rows[0];
        assert.ok(baCombo, 'bunker_articulos debe existir para el combo');
        assert.strictEqual(EMOJI_RE.test(baCombo.descripcion_generada), false, 'bunker_articulos.descripcion_generada no debe tener emojis');
        assert.strictEqual(Number(baCombo.minutos_mano_obra), 1, '60s debe persistir minutos_mano_obra = 1 en bunker_articulos');
        assert.strictEqual(Number(baCombo.tarifa_colaborador_id), TARIFA_ID, 'tarifa_colaborador_id debe persistir en bunker_articulos');

        const dicEmojiRes = await db.query(
            `SELECT id, termino FROM public.bunker_diccionario WHERE id > $1 AND termino ~ '[\\x{1F300}-\\x{1FAFF}]'`,
            [base._maxDicId]
        ).catch(async () => {
            const allNew = await db.query('SELECT id, termino FROM public.bunker_diccionario WHERE id > $1', [base._maxDicId]);
            return { rows: allNew.rows.filter(r => EMOJI_RE.test(r.termino || '')) };
        });
        assert.strictEqual(dicEmojiRes.rows.length, 0, 'bunker_diccionario no debe recibir emojis');

        const ofComboRes = await db.query(
            `SELECT nodo_id, habilitado_lamda, publicado_tienda, nombre_vidriera_personalizado, precio_base_nodo_snapshot
             FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`,
            [comboCatId]
        );
        const ofComboA = ofComboRes.rows.find(r => Number(r.nodo_id) === NODO_A.id);
        const ofComboOtrosHab = ofComboRes.rows.filter(r => Number(r.nodo_id) !== NODO_A.id && r.habilitado_lamda === true);
        assert.strictEqual(ofComboA?.habilitado_lamda, true, 'Nodo solicitante debe quedar habilitado');
        assert.strictEqual(ofComboA?.nombre_vidriera_personalizado, 'Combo E2E Mix 🧡', 'El alias con emoji sí se conserva en nodos_ofertas_gestor del solicitante');
        assert.strictEqual(ofComboOtrosHab.length, 0, 'Otros nodos NO deben quedar habilitados por defecto en solicitud nueva');

        const estadoPiz0 = await combosCompuestosService.obtenerEstadoCombosPizarra();
        const comboPiz0 = estadoPiz0.combos.find(c => c.sku_combo === comboSku);
        assert.ok(comboPiz0, 'El combo debe aparecer en obtenerEstadoCombosPizarra');
        assert.deepStrictEqual(
            (comboPiz0.tiendas_vinculadas || []).map(t => Number(t.nodo_id)),
            [NODO_A.id],
            'tiendas_vinculadas debe filtrar habilitado_lamda = true y devolver solo [NodoA]'
        );
        console.log(`✅ 2. Combo ${comboSku} aprobado en Modo 1 (60s -> 1 min, tarifa=${TARIFA_ID}, 0 emojis en Búnker, solo Nodo A habilitado).`);

        // 3. Cascada viva de costos: aumento +15% ingrediente hijo -> Lista 8, Catálogo, Búnker y Ofertas se actualizan solos
        const precioBaseInicial = Number(resAprobA.catalogo.precio_base_nodo_final);
        const costoPuroInicial = Number(resAprobA.catalogo.costo_puro_total);
        const nuevoCostoIng = Number((ingCostoOrig * 1.15).toFixed(2));

        const resCascIng = await costosGrafoService.aplicarCascada(
            db,
            { tipo: 'INGREDIENTE', ingrediente_id: ING_HIJO_ID, nuevo_costo_patron: nuevoCostoIng },
            { solo_canal_nodos: true, incluir_canal_nodos: true }
        );
        // En flujo real Pizarra/Conciliación actualiza public.ingredientes.costo_patron antes o durante la cascada general;
        // lo persistimos aquí también para que el siguiente disparo (TARIFA_MANO_OBRA) lea el costo actualizado del hijo.
        await db.query('UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2', [nuevoCostoIng, ING_HIJO_ID]);
        assert.strictEqual(resCascIng.ok, true);

        const afterIngCat = (await db.query(
            `SELECT costo_puro_total, precio_base_nodo_final, precio_manual_override FROM public.nodos_articulos_catalogo WHERE id = $1`,
            [comboCatId]
        )).rows[0];
        const afterIngBa = (await db.query(
            `SELECT costo_base FROM public.bunker_articulos WHERE articulo_id = $1`,
            [comboSku]
        )).rows[0];
        const afterIngLa8 = (await db.query(
            `SELECT precio_final, margen_ganancia FROM public.bunker_lista_articulos WHERE lista_id = 8 AND articulo_numero = $1`,
            [comboSku]
        )).rows[0];
        const afterIngOfA = (await db.query(
            `SELECT precio_base_nodo_snapshot, alerta_cambio_costo FROM public.nodos_ofertas_gestor WHERE nodo_id = $1 AND articulo_catalogo_id = $2`,
            [NODO_A.id, comboCatId]
        )).rows[0];

        assert.ok(Number(afterIngCat.costo_puro_total) > costoPuroInicial, 'costo_puro_total del combo debe subir al aumentar el ingrediente hijo');
        assert.ok(Number(afterIngCat.precio_base_nodo_final) > precioBaseInicial, 'precio_base_nodo_final del combo debe subir en cascada');
        assert.strictEqual(afterIngCat.precio_manual_override, null, 'precio_manual_override debe seguir NULL');
        assert.ok(Math.abs(Number(afterIngBa.costo_base) - Number(afterIngCat.costo_puro_total)) < 0.02, 'bunker_articulos.costo_base debe igualar costo_puro_total');
        assert.ok(Math.abs(Number(afterIngLa8.precio_final) - Number(afterIngCat.precio_base_nodo_final)) <= 1, 'Lista 8 precio_final debe coincidir con nodos_articulos_catalogo');
        assert.ok(Math.abs(Number(afterIngOfA.precio_base_nodo_snapshot) - Number(afterIngCat.precio_base_nodo_final)) < 0.02, 'Oferta debe actualizar precio_base_nodo_snapshot');
        assert.strictEqual(afterIngOfA.alerta_cambio_costo, false, 'En modo simbiótico PORCENTAJE no debe encender alerta_cambio_costo');

        // 3b. TARIFA_MANO_OBRA (+25%)
        const nuevoValorHora = Math.round(tarValorOrig * 1.25);
        await db.query('UPDATE public.colaboradores_tarifas SET valor_hora = $1 WHERE id = $2', [nuevoValorHora, TARIFA_ID]);
        await costosGrafoService.aplicarCascada(
            db,
            { tipo: 'TARIFA_MANO_OBRA', usuario_id: USUARIO_TARIFA_ID, nuevo_valor_hora: nuevoValorHora },
            { solo_canal_nodos: true, incluir_canal_nodos: true }
        );
        const afterMoCat = (await db.query(
            `SELECT costo_mano_obra_aplicado, precio_base_nodo_final FROM public.nodos_articulos_catalogo WHERE id = $1`,
            [comboCatId]
        )).rows[0];
        assert.ok(Number(afterMoCat.precio_base_nodo_final) >= Number(afterIngCat.precio_base_nodo_final), 'Cambio de tarifa MO debe propagarse al combo');
        assert.ok(Number(afterMoCat.costo_mano_obra_aplicado) > Number(resAprobA.catalogo.costo_mano_obra_aplicado), 'costo_mano_obra_aplicado del combo debe aumentar con TARIFA_MANO_OBRA');

        // 3c. sincronizarCatalogoNodoDesdeBunker no debe congelar precio_manual_override
        await nodosService.sincronizarCatalogoNodoDesdeBunker(comboSku);
        const afterSyncCat = (await db.query(
            `SELECT precio_manual_override FROM public.nodos_articulos_catalogo WHERE id = $1`,
            [comboCatId]
        )).rows[0];
        assert.strictEqual(afterSyncCat.precio_manual_override, null, 'sincronizarCatalogoNodoDesdeBunker no debe congelar precio_manual_override');

        // 3d. Ajuste a precio redondo -> convierte a % dinámico con precio_manual_override = NULL
        const targetRedondo = Math.ceil((Number(afterMoCat.precio_base_nodo_final) + 500) / 100) * 100;
        const resRound = await combosCompuestosService.cotizarYAprobarCombo({
            sku_nodo: comboSku,
            catalogo_id: comboCatId,
            items: itemsCombo,
            modo_precio_combo: 'COSTO_MAS_MARGEN',
            segundos_armado: 60,
            insumo_envase_id: ENVASE_COMBO_ID,
            tarifa_colaborador_id: TARIFA_ID,
            precio_objetivo_lamda: targetRedondo,
            congelar_precio_manual: false
        });
        assert.strictEqual(resRound.catalogo.precio_manual_override, null, 'Precio objetivo redondo sin congelar debe dejar precio_manual_override = NULL');
        assert.ok(Math.abs(Number(resRound.catalogo.precio_base_nodo_final) - targetRedondo) <= 5, 'El margen dinámico calculado debe aproximar el precio redondo pedido');
        assert.notStrictEqual(Number(resRound.catalogo.margen_lamda_pct), 25, 'El margen_lamda_pct dinámico debe haberse ajustado al objetivo');
        console.log('✅ 3. Cascada viva (INGREDIENTE +15%, TARIFA_MANO_OBRA +25%, sincronización sin congelamiento y precio redondo a % dinámico) verificada.');

        // 4. "1 SKU Canónico, N Habilitaciones" — Combos (Nodo B en MODO_PRUEBA pide mismo combo)
        await nodosService.cambiarModoPruebaNodo(NODO_B.id, { activar: true, actor: 'E2E Combos' });
        const propComboB = await combosCompuestosService.crearPropuestaComboGestor({
            nodo_solicitante_id: NODO_B.id,
            items: itemsCombo,
            alias_vidriera_sugerido: 'Combo B ✨',
            categoria_vidriera_sugerida: 'Destacados B'
        });
        propComboIdsLimpiar.push(Number(propComboB.id));
        assert.strictEqual(Number(propComboB.articulo_catalogo_id), comboCatId, 'Propuesta de Nodo B debe enlazar articulo_catalogo_id existente sin 409');
        assert.strictEqual(propComboB.combo_sku_creado, comboSku);

        const solEsc = await nodosGobernanzaService.obtenerSolicitudesNodosEscalable({ estado: 'PENDIENTE_COTIZACION' });
        const solBEnEsc = solEsc.propuestas_combos.find(p => Number(p.id) === Number(propComboB.id));
        assert.ok(solBEnEsc?.coincidencia_catalogo_existente, 'obtenerSolicitudesNodosEscalable debe informar coincidencia_catalogo_existente');
        assert.strictEqual(solBEnEsc.coincidencia_catalogo_existente.sku_nodo, comboSku);

        const pizConB = await combosCompuestosService.obtenerEstadoCombosPizarra();
        const propBEnPiz = pizConB.propuestas_combos.find(p => Number(p.id) === Number(propComboB.id));
        assert.ok(propBEnPiz?.coincidencia_catalogo_existente, 'obtenerEstadoCombosPizarra debe exponer coincidencia_catalogo_existente');

        // Habilitar 1-clic vía endpoint HTTP real
        const httpHabCmb = await httpJson(`${baseUrl}/api/produccion/nodos/propuestas-combos/${propComboB.id}/habilitar-existente`, {
            method: 'POST',
            body: {}
        });
        assert.strictEqual(httpHabCmb.status, 200, `Habilitar combo existente HTTP fallo: ${JSON.stringify(httpHabCmb.json)}`);
        assert.strictEqual(httpHabCmb.json.reutilizo_sku_existente, true);
        assert.strictEqual(httpHabCmb.json.sku_oficial, comboSku);

        // Verificar 1 único SKU y preservación UNION de Nodo A + habilitación de Nodo B
        const ofPostUnion = (await db.query(
            `SELECT nodo_id, habilitado_lamda, publicado_tienda, nombre_vidriera_personalizado
             FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`,
            [comboCatId]
        )).rows;
        const ofA2 = ofPostUnion.find(r => Number(r.nodo_id) === NODO_A.id);
        const ofB2 = ofPostUnion.find(r => Number(r.nodo_id) === NODO_B.id);
        assert.strictEqual(ofA2?.habilitado_lamda, true, 'Nodo A debe conservar habilitado_lamda = true');
        assert.strictEqual(ofA2?.nombre_vidriera_personalizado, 'Combo E2E Mix 🧡', 'Alias de Nodo A debe seguir intacto');
        assert.strictEqual(ofB2?.habilitado_lamda, true, 'Nodo B debe quedar habilitado_lamda = true');
        assert.strictEqual(ofB2?.publicado_tienda, false, 'Nodo B debe iniciar publicado_tienda = false (soberanía del gestor)');
        assert.strictEqual(ofB2?.nombre_vidriera_personalizado, 'Combo B ✨', 'Alias de Nodo B debe aplicarse solo a Nodo B');

        const pizPostUnion = await combosCompuestosService.obtenerEstadoCombosPizarra();
        const comboPostUnion = pizPostUnion.combos.find(c => c.sku_combo === comboSku);
        assert.deepStrictEqual(
            (comboPostUnion.tiendas_vinculadas || []).map(t => Number(t.nodo_id)).sort((a, b) => a - b),
            [NODO_B.id, NODO_A.id].sort((a, b) => a - b),
            'tiendas_vinculadas tras habilitar a B debe mostrar exactamente [NodoA, NodoB]'
        );

        // Nodo A volviendo a pedir el mismo combo SÍ debe rechazar con 409
        let rechazoDupA = false;
        try {
            await combosCompuestosService.crearPropuestaComboGestor({
                nodo_solicitante_id: NODO_A.id,
                items: itemsCombo
            });
        } catch (err) {
            if (err.statusCode === 409) rechazoDupA = true;
        }
        assert.strictEqual(rechazoDupA, true, 'Si el nodo ya tiene habilitado el combo debe rechazar con HTTP 409');
        console.log('✅ 4. Anti-duplicación Combos Nodo A -> Nodo B (0 falsos 409 en B, habilitar-existente 1-clic, UNION intacta, 409 real en A) verificada.');

        // 5. "1 SKU Canónico, N Habilitaciones" — Fracciones (0.333 kg de ING_HIJO_ID)
        const KILOS_TEST = 0.333;
        const propFrA = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_A.id,
            ingrediente_sugerido_id: ING_HIJO_ID,
            kilos_sugeridos: KILOS_TEST,
            alias_vidriera_sugerido: 'Maní E2E 333 A 🧡',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccIdsLimpiar.push(Number(propFrA.id));

        const resAprobFrA = await nodosService.cotizarYAprobarArticuloNodo({
            propuesta_id: propFrA.id,
            ingrediente_origen_id: ING_HIJO_ID,
            kilos_unidad: KILOS_TEST,
            insumo_envase_id: ENVASE_FRACC_ID,
            segundos_fraccionamiento: 60,
            tarifa_colaborador_id: TARIFA_ID,
            margen_lamda_pct: 25
            // Sin nodos_habilitados_ids -> solo Nodo A debe quedar habilitado
        });
        const frSku = resAprobFrA.articulo.sku_nodo;
        const frCatId = Number(resAprobFrA.articulo.id);
        skusLimpiar.push(frSku);
        catIdsLimpiar.push(frCatId);

        // Verificar que obtenerPresentacionesPlantaLamda(db, NODO_B.id) reporta habilitado_en_mi_nodo: false
        const presAntesB = await nodosService.obtenerPresentacionesPlantaLamda(db, NODO_B.id);
        const presItemAntesB = (presAntesB.porIngredienteGestor.get(ING_HIJO_ID) || []).find(p => p.sku === frSku);
        assert.ok(presItemAntesB, 'La presentación debe aparecer en planta/catálogo');
        assert.strictEqual(presItemAntesB.habilitado_en_mi_nodo, false, 'habilitado_en_mi_nodo debe ser false para Nodo B antes de habilitar');

        // Nodo B solicita exactamente 0.333 kg del mismo ingrediente -> NO debe fallar y debe detectar HABILITAR_SKU_EXISTENTE
        const propFrB = await nodosService.crearPropuestaFraccion({
            nodo_solicitante_id: NODO_B.id,
            ingrediente_sugerido_id: ING_HIJO_ID,
            kilos_sugeridos: KILOS_TEST,
            alias_vidriera_sugerido: 'Maní E2E 333 B ✨',
            tipo_solicitud: 'NUEVA_FRACCION'
        });
        propFraccIdsLimpiar.push(Number(propFrB.id));
        assert.strictEqual(propFrB.tipo_solicitud, 'HABILITAR_SKU_EXISTENTE');
        assert.strictEqual(Number(propFrB.articulo_catalogo_id), frCatId);

        const escFrRes = await nodosGobernanzaService.obtenerSolicitudesNodosEscalable({ estado: 'PENDIENTE_COTIZACION' });
        const propFrBEnEsc = escFrRes.propuestas.find(p => Number(p.id) === Number(propFrB.id));
        assert.ok(propFrBEnEsc?.coincidencia_catalogo_existente, 'Fracción de Nodo B debe exponer coincidencia_catalogo_existente');
        assert.strictEqual(propFrBEnEsc.coincidencia_catalogo_existente.sku_nodo, frSku);

        const httpHabFr = await httpJson(`${baseUrl}/api/produccion/nodos/propuestas/${propFrB.id}/habilitar-existente`, {
            method: 'POST',
            body: {}
        });
        assert.strictEqual(httpHabFr.status, 200, `Habilitar fracción existente HTTP falló: ${JSON.stringify(httpHabFr.json)}`);
        assert.strictEqual(httpHabFr.json.reutilizo_sku_existente, true);
        assert.strictEqual(httpHabFr.json.sku_oficial, frSku);

        const ofFrPost = (await db.query(
            `SELECT nodo_id, habilitado_lamda, publicado_tienda, nombre_vidriera_personalizado
             FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = $1`,
            [frCatId]
        )).rows;
        const ofFrA = ofFrPost.find(r => Number(r.nodo_id) === NODO_A.id);
        const ofFrB = ofFrPost.find(r => Number(r.nodo_id) === NODO_B.id);
        assert.strictEqual(ofFrA?.habilitado_lamda, true);
        assert.strictEqual(ofFrA?.nombre_vidriera_personalizado, 'Maní E2E 333 A 🧡');
        assert.strictEqual(ofFrB?.habilitado_lamda, true);
        assert.strictEqual(ofFrB?.publicado_tienda, false);
        assert.strictEqual(ofFrB?.nombre_vidriera_personalizado, 'Maní E2E 333 B ✨');

        const presDespuesB = await nodosService.obtenerPresentacionesPlantaLamda(db, NODO_B.id);
        const presItemDespuesB = (presDespuesB.porIngredienteGestor.get(ING_HIJO_ID) || []).find(p => p.sku === frSku);
        assert.strictEqual(presItemDespuesB?.habilitado_en_mi_nodo, true, 'habilitado_en_mi_nodo debe pasar a true tras habilitar a Nodo B');

        // Candado anti-duplicados directo en cotizarYAprobarArticuloNodo incluso sin catalogo_id
        const resCandadoFr = await nodosService.cotizarYAprobarArticuloNodo({
            ingrediente_origen_id: ING_HIJO_ID,
            kilos_unidad: KILOS_TEST,
            insumo_envase_id: ENVASE_FRACC_ID,
            segundos_fraccionamiento: 60,
            tarifa_colaborador_id: TARIFA_ID,
            margen_lamda_pct: 26,
            nodos_habilitados_ids: [NODO_B.id] // Sin NODO_A -> debe preservar NODO_A por UNION al reutilizar clave canónica
        });
        assert.strictEqual(resCandadoFr.reutilizo_sku_existente, true, 'Candado canónico debe detectar duplicado por (ingrediente, kilos, pack)');
        assert.strictEqual(resCandadoFr.articulo.sku_nodo, frSku, 'Candado canónico debe reutilizar el SKU único');
        const ofFrACandado = (await db.query(
            `SELECT habilitado_lamda FROM public.nodos_ofertas_gestor WHERE nodo_id = $1 AND articulo_catalogo_id = $2`,
            [NODO_A.id, frCatId]
        )).rows[0];
        assert.strictEqual(ofFrACandado.habilitado_lamda, true, 'Candado canónico no debe apagar a Nodo A por UNION');
        console.log(`✅ 5. Anti-duplicación Fracciones (${frSku}) + habilitado_en_mi_nodo + candado canónico + UNION verificado.`);
    } catch (err) {
        tryError = err;
        throw err;
    } finally {
        await new Promise((r) => server.close(r)).catch(() => {});

        // Restaurar modo_prueba en NODO_B
        const curB = await db.query('SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1', [NODO_B.id]).catch(() => ({ rows: [] }));
        if (curB.rows[0]?.mp && !modosOrig.get(NODO_B.id)) {
            await nodosService.cambiarModoPruebaNodo(NODO_B.id, {
                activar: false,
                confirmar_purga: true,
                conservar_vecinos_verificados: false,
                actor: 'E2E Combos Cleanup'
            }).catch(() => {});
        }
        for (const [nid, mp] of modosOrig.entries()) {
            await db.query('UPDATE public.nodos_maestro SET modo_prueba = $2 WHERE id = $1', [nid, mp]).catch(() => {});
        }

        // Eliminar fixtures sintéticos creados
        if (propComboIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_propuestas_combos_items WHERE propuesta_combo_id = ANY($1::int[])', [propComboIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_propuestas_combos WHERE id = ANY($1::int[])', [propComboIdsLimpiar]).catch(() => {});
        }
        if (propFraccIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_propuestas_fracciones WHERE id = ANY($1::int[])', [propFraccIdsLimpiar]).catch(() => {});
        }
        if (catIdsLimpiar.length) {
            await db.query('DELETE FROM public.nodos_ofertas_gestor WHERE articulo_catalogo_id = ANY($1::int[])', [catIdsLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.nodos_articulos_catalogo WHERE id = ANY($1::int[])', [catIdsLimpiar]).catch(() => {});
        }
        if (skusLimpiar.length) {
            await db.query('DELETE FROM public.bunker_combos_componentes WHERE combo_articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.receta_ingredientes WHERE receta_id IN (SELECT id FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[]))', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.receta_articulos WHERE receta_id IN (SELECT id FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[]))', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.recetas WHERE articulo_sugerido_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_margenes WHERE articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_lista_articulos WHERE articulo_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.stock_real_consolidado WHERE articulo_numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.bunker_articulos WHERE articulo_id = ANY($1::text[])', [skusLimpiar]).catch(() => {});
            await db.query('DELETE FROM public.articulos WHERE numero = ANY($1::text[])', [skusLimpiar]).catch(() => {});
        }
        if (base._maxRelId !== undefined) {
            await db.query('DELETE FROM public.bunker_relacion_atributo_principal WHERE id > $1', [base._maxRelId]).catch(() => {});
        }
        if (base._maxDicId !== undefined) {
            await db.query('DELETE FROM public.bunker_diccionario WHERE id > $1', [base._maxDicId]).catch(() => {});
        }

        // Restaurar valores originales de costos y filas tocadas por la cascada de prueba
        await db.query('UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2', [ingCostoOrig, ING_HIJO_ID]).catch(() => {});
        await db.query('UPDATE public.colaboradores_tarifas SET valor_hora = $1 WHERE id = $2', [tarValorOrig, TARIFA_ID]).catch(() => {});

        for (const r of snapBaReal.rows) {
            await db.query(
                `UPDATE public.bunker_articulos SET costo_base = $2, minutos_mano_obra = $3, tarifa_colaborador_id = $4 WHERE articulo_id = $1`,
                [r.articulo_id, r.costo_base, r.minutos_mano_obra, r.tarifa_colaborador_id]
            ).catch(() => {});
        }
        for (const r of snapLaReal.rows) {
            await db.query(
                `UPDATE public.bunker_lista_articulos
                 SET costo_base_sobrescrito = $2, precio_final = $3, margen_ganancia = $4, costo_tiempo = $5,
                     mano_obra_activa = $6, tarifa_colaborador_id = $7, minutos_mano_obra = $8
                 WHERE id = $1`,
                [r.id, r.costo_base_sobrescrito, r.precio_final, r.margen_ganancia, r.costo_tiempo, r.mano_obra_activa, r.tarifa_colaborador_id, r.minutos_mano_obra]
            ).catch(() => {});
        }
        for (const r of snapCatReal.rows) {
            await db.query(
                `UPDATE public.nodos_articulos_catalogo
                 SET costo_insumo_kg = $2, costo_insumo_fraccion = $3, costo_envase_aplicado = $4, costo_etiqueta_aplicado = $5,
                     tarifa_colaborador_id = $6, valor_hora_aplicado = $7, segundos_fraccionamiento = $8, costo_mano_obra_aplicado = $9,
                     costo_puro_total = $10, precio_base_nodo_neto = $11, precio_base_nodo_final = $12,
                     precio_sugerido_vecino = $13, margen_lamda_pct = $14
                 WHERE id = $1`,
                [r.id, r.costo_insumo_kg, r.costo_insumo_fraccion, r.costo_envase_aplicado, r.costo_etiqueta_aplicado,
                 r.tarifa_colaborador_id, r.valor_hora_aplicado, r.segundos_fraccionamiento, r.costo_mano_obra_aplicado,
                 r.costo_puro_total, r.precio_base_nodo_neto, r.precio_base_nodo_final, r.precio_sugerido_vecino, r.margen_lamda_pct]
            ).catch(() => {});
        }
        for (const r of snapOfeReal.rows) {
            await db.query(
                `UPDATE public.nodos_ofertas_gestor
                 SET precio_base_nodo_snapshot = $2, precio_venta_vecino = $3, precio_venta_vecino_anterior = $4,
                     ganancia_unitaria_gestor = $5, alerta_cambio_costo = $6
                 WHERE id = $1`,
                [r.id, r.precio_base_nodo_snapshot, r.precio_venta_vecino, r.precio_venta_vecino_anterior,
                 r.ganancia_unitaria_gestor, r.alerta_cambio_costo]
            ).catch(() => {});
        }

        if (!tryError) {
            const post = await capturarBaseline();
            for (const k of Object.keys(base)) {
                if (k.startsWith('_')) continue;
                assert.strictEqual(post[k], base[k], `Cleanup incompleto en ${k}: esperado ${base[k]}, actual ${post[k]}`);
            }
            console.log('✅ 6. Cleanup 100% limpio y paridad exacta de filas en etiquetas_pruebas verificada.');
        }
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 SUITE E2E CICLO DE VIDA COMBOS & ANTI-DUPLICADOS COMPLETADA CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ SUITE E2E:', err);
        process.exit(1);
    });
