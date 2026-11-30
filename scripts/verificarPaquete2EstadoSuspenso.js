require('dotenv').config();
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const { getSharedPool } = require('../src/shared/pgPoolFactory');
const {
    asegurarEsquemaEstadoSuspenso,
    evaluarEstadoComercialFila,
    recalcularYPersistirSuspensoBunker,
    aplicarExencionMargenFila,
    MOTIVOS_SUSPENSO
} = require('../src/shared/estadoComercialHelper');
const {
    obtenerSugerenciasArticulos,
    obtenerPrecioArticuloCliente
} = require('../src/presupuestos/controllers/presupuestos');
const bunkerController = require('../src/logistica/controllers/bunkerController');
const {
    enmascararPreciosPayloadB2B,
    filtrarBatchPorFallbackColumnasB2B
} = require('../src/actualizaPrecios/syncB2BPrecios');
const nodosBarrialesService = require('../src/produccion/services/nodosBarrialesService');

function extraerTextoStreamsPdf(buffer) {
    assert(Buffer.isBuffer(buffer) && buffer.length > 200, 'Debe retornar Buffer PDF válido');
    assert.strictEqual(buffer.slice(0, 5).toString('latin1'), '%PDF-', 'Encabezado %PDF- requerido');
    const raw = buffer.toString('latin1');
    const lineas = [];
    const regex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = regex.exec(raw)) !== null) {
        const chunk = Buffer.from(match[1], 'latin1');
        let decoded = match[1];
        try {
            decoded = zlib.inflateSync(chunk).toString('latin1');
        } catch (_) {
            continue;
        }
        const withHexStrings = decoded.replace(/<([0-9a-fA-F]+)>/g, (_, hex) => {
            try { return Buffer.from(hex, 'hex').toString('latin1'); } catch (_) { return ''; }
        });
        const tjOps = withHexStrings.match(/\[[^\]]+\]\s*TJ|\([^\)]+\)\s*Tj/g);
        if (tjOps) {
            lineas.push(...tjOps);
        }
    }
    return lineas.join('\n');
}

function crearMockRes() {
    const out = { statusCode: 200, body: null };
    return {
        status(code) { out.statusCode = code; return this; },
        json(payload) { out.body = payload; return this; },
        get resultado() { return out; }
    };
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim();
    assert.strictEqual(dbName, 'etiquetas_pruebas', `Este verificador solo corre contra etiquetas_pruebas (actual: ${dbName})`);

    const pool = getSharedPool({ defaultMax: 5 });
    let client;

    try {
        console.log('=== CHECK 1: DDL idempotente + fast-path ===');
        const ddl1 = await asegurarEsquemaEstadoSuspenso(pool);
        assert.strictEqual(ddl1.ok, true, 'Primera invocación de asegurarEsquemaEstadoSuspenso debe ser ok');
        const ddl2 = await asegurarEsquemaEstadoSuspenso(pool);
        assert.strictEqual(ddl2.ok, true, 'Segunda invocación debe ser ok');
        assert.strictEqual(ddl2.fast_path, true, 'Segunda invocación debe ir por fast_path');
        assert.strictEqual(ddl2.ddl_emitidos, 0, 'Fast-path debe emitir 0 DDL');
        console.log(`✅ Check 1 OK (ddl1=${ddl1.ddl_emitidos}, ddl2 fast_path=${ddl2.fast_path})`);

        client = await pool.connect();
        await client.query('BEGIN');

        console.log('=== CHECK 2: Cero falsos positivos en derivados (PCDx5 / grafo vivo + IVA + alerta amarilla) ===');
        const resDerived = await client.query(`
            SELECT DISTINCT ba.articulo_id
            FROM public.bunker_articulos ba
            JOIN public.bunker_lista_articulos bla ON UPPER(BTRIM(bla.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
            WHERE UPPER(BTRIM(ba.articulo_id)) = 'PCDX5'
              AND bla.disponible = true
            LIMIT 1
        `);
        const skuDerivado = resDerived.rows[0]?.articulo_id;
        let pcdVerificado = false;
        assert(skuDerivado, 'PCDx5 debe existir activo en etiquetas_pruebas para validar el grafo vivo');
        // Simular costo_base fósil inflado + costo_base_sobrescrito NULL en listas activas
        await client.query(`UPDATE public.bunker_articulos SET costo_base = 11400 WHERE articulo_id = $1`, [skuDerivado]);
        await client.query(`UPDATE public.bunker_lista_articulos SET costo_base_sobrescrito = NULL WHERE articulo_numero = $1 AND disponible = true`, [skuDerivado]);
        const recDeriv = await recalcularYPersistirSuspensoBunker(client, { skus: [skuDerivado] });
        const suspDeriv = recDeriv.filas_en_suspenso.filter(f => f.articulo_numero === skuDerivado);
        assert.strictEqual(suspDeriv.length, 0, `${skuDerivado} con costo vivo del grafo NO debe caer En Suspenso por costo_base fósil`);
        const checkRows = await client.query(
            `SELECT lista_id, en_suspenso FROM public.bunker_lista_articulos WHERE articulo_numero = $1 AND disponible = true`,
            [skuDerivado]
        );
        assert(checkRows.rows.length > 0, `${skuDerivado} debe tener al menos 1 fila activa`);
        assert(checkRows.rows.every(r => r.en_suspenso === false), `Todas las listas activas de ${skuDerivado} deben quedar en_suspenso = false`);
        pcdVerificado = true;
        // Alerta amarilla ($0.01..$500) nunca suspende
        const evAmarilla = evaluarEstadoComercialFila({
            disponible: true,
            precioFinal: 3500,
            margenGanancia: 20,
            cBaseKgVivo: 2200,
            kilos: 1,
            insumosTotal: 0,
            costoTiempo: 0,
            manoObraActiva: false,
            ivaLista: 21,
            modoIva: 'COMPLETO',
            pisoGananciaReal: 500
        });
        assert(evAmarilla.ganancia_real > 0 && evAmarilla.ganancia_real < 500, 'Ganancia de prueba debe quedar entre $0 y $500');
        assert.strictEqual(evAmarilla.alerta_rentabilidad_baja, true, 'Debe marcar alerta amarilla informativa');
        assert.strictEqual(evAmarilla.en_suspenso, false, 'Ganancia real > $0 y < $500 NO debe suspender');
        console.log(`✅ Check 2 OK (PCDx5 verificado=${pcdVerificado}, alerta amarilla sin suspenso OK)`);

        console.log('=== CHECK 3: Triggers exactos (PRECIO_CERO, MARGEN_CERO, PERDIDA_NETA) y disponible=false ===');
        const evZero = evaluarEstadoComercialFila({ disponible: true, precioFinal: 0, margenGanancia: 25, cBaseKgVivo: 1000, kilos: 1 });
        assert.strictEqual(evZero.en_suspenso, true);
        assert.strictEqual(evZero.motivo_suspenso, MOTIVOS_SUSPENSO.PRECIO_CERO);

        const evMargen = evaluarEstadoComercialFila({ disponible: true, precioFinal: 5000, margenGanancia: 0, cBaseKgVivo: 1000, kilos: 1 });
        assert.strictEqual(evMargen.en_suspenso, true);
        assert.strictEqual(evMargen.motivo_suspenso, MOTIVOS_SUSPENSO.MARGEN_CERO);

        const evPerdida = evaluarEstadoComercialFila({ disponible: true, precioFinal: 1200, margenGanancia: 15, cBaseKgVivo: 1500, kilos: 1 });
        assert.strictEqual(evPerdida.en_suspenso, true);
        assert.strictEqual(evPerdida.motivo_suspenso, MOTIVOS_SUSPENSO.PERDIDA_NETA);

        const evApagada = evaluarEstadoComercialFila({ disponible: false, precioFinal: 0, margenGanancia: 0, cBaseKgVivo: 1500, kilos: 1 });
        assert.strictEqual(evApagada.en_suspenso, false, 'Lista disponible=false nunca entra En Suspenso');
        console.log('✅ Check 3 OK');

        console.log('=== CHECK 4: Exención Consciente (+1.5% sigue vigente, +3.5% caduca automático, $0 rechaza) ===');
        const { calcularCostosVivosCatalogo } = require('../src/produccion/services/costosGrafoService');
        const grafoInit = await calcularCostosVivosCatalogo(client);
        const derivadosArr = Array.from(grafoInit.esDerivadoSet);
        const targetRes = await client.query(`
            SELECT bla.lista_id, bla.articulo_numero, ba.kilos_unidad,
                   COALESCE(ing.id, 0) AS ing_id
            FROM public.bunker_lista_articulos bla
            JOIN public.bunker_articulos ba ON ba.articulo_id = bla.articulo_numero
            JOIN public.bunker_listas_precios lp ON lp.id = bla.lista_id
            LEFT JOIN public.ingredientes ing ON ing.articulo_vinculado_numero = ba.articulo_id
            WHERE bla.disponible = true
              AND lp.activa = true
              AND COALESCE(lp.canal_comercial, 'MAYORISTA') <> 'NODOS'
              AND UPPER(BTRIM(ba.articulo_id)) <> ALL($1::text[])
              AND COALESCE(ba.pack_hijo_codigo, '') = ''
              AND COALESCE(ba.kilos_unidad, 1) > 0
            ORDER BY bla.lista_id ASC, bla.id ASC
            LIMIT 1
        `, [derivadosArr]);
        assert(targetRes.rows.length > 0, 'Debe existir al menos un artículo simple activo en listas B2B');
        const target = targetRes.rows[0];
        const skuT = target.articulo_numero;
        const lidT = Number(target.lista_id);
        const kilosT = Math.max(0.001, Number(target.kilos_unidad || 1));

        // Forzar PRECIO_CERO y verificar rechazo de exención
        await client.query(
            `UPDATE public.bunker_lista_articulos
             SET precio_final = 0, margen_ganancia = 10, disponible = true, en_suspenso = true, motivo_suspenso = 'PRECIO_CERO', exencion_margen_activa = false
             WHERE lista_id = $1 AND articulo_numero = $2`,
            [lidT, skuT]
        );
        let rechazadoZero = false;
        try {
            await aplicarExencionMargenFila(client, { listaId: lidT, articuloNumero: skuT, activa: true, motivo: 'No permitido' });
        } catch (err) {
            rechazadoZero = err.statusCode === 400 || /PRECIO_CERO|\$0/i.test(err.message);
        }
        assert.strictEqual(rechazadoZero, true, 'Exención sobre PRECIO_CERO debe ser rechazada');

        // Forzar PERDIDA_NETA con costo conocido ($1000/kg -> bulto $1000*kilos)
        const baseKg = 2000;
        const costoBultoRef = baseKg * kilosT;
        if (Number(target.ing_id) > 0) {
            await client.query(`UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2`, [baseKg, target.ing_id]);
        }
        await client.query(`UPDATE public.bunker_articulos SET costo_base = $1 WHERE articulo_id = $2`, [costoBultoRef, skuT]);
        await client.query(
            `UPDATE public.bunker_lista_articulos
             SET costo_base_sobrescrito = $3, precio_final = $4, margen_ganancia = 10, disponible = true,
                 costo_tiempo = 0, mano_obra_activa = false, modo_calculo = 'MANUAL',
                 exencion_margen_activa = false, en_suspenso = false, motivo_suspenso = NULL
             WHERE lista_id = $1 AND articulo_numero = $2`,
            [lidT, skuT, baseKg, Number((costoBultoRef * 0.85).toFixed(2))]
        );
        await client.query(`DELETE FROM public.bunker_lista_insumos WHERE lista_articulo_id IN (SELECT id FROM public.bunker_lista_articulos WHERE lista_id = $1 AND articulo_numero = $2)`, [lidT, skuT]);

        await recalcularYPersistirSuspensoBunker(client, { skus: [skuT], listaIds: [lidT] });
        const suspPre = await client.query(
            `SELECT en_suspenso, motivo_suspenso FROM public.bunker_lista_articulos WHERE lista_id = $1 AND articulo_numero = $2`,
            [lidT, skuT]
        );
        assert.strictEqual(suspPre.rows[0].en_suspenso, true, 'Debe quedar En Suspenso por PERDIDA_NETA antes de eximir');

        const resEx = await aplicarExencionMargenFila(client, {
            listaId: lidT,
            articuloNumero: skuT,
            activa: true,
            motivo: 'Prueba automatizada Paquete 2',
            usuario: 'TEST_AUTO'
        });
        assert.strictEqual(resEx.fila.exencion_margen_activa, true);
        assert.strictEqual(resEx.fila.en_suspenso, false, 'Exención aprobada debe levantar en_suspenso');
        assert(Number(resEx.fila.exencion_margen_costo_base_ref) > 0, 'Debe fijar costo_base_ref');

        // Suba +1.5% (dentro de tolerancia 2%) -> sigue exento
        const baseMas15 = Number((baseKg * 1.015).toFixed(4));
        if (Number(target.ing_id) > 0) {
            await client.query(`UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2`, [baseMas15, target.ing_id]);
        }
        await client.query(`UPDATE public.bunker_articulos SET costo_base = $1 WHERE articulo_id = $2`, [baseMas15 * kilosT, skuT]);
        await client.query(`UPDATE public.bunker_lista_articulos SET costo_base_sobrescrito = $3 WHERE lista_id = $1 AND articulo_numero = $2`, [lidT, skuT, baseMas15]);
        await recalcularYPersistirSuspensoBunker(client, { skus: [skuT], listaIds: [lidT] });
        const post15 = await client.query(
            `SELECT en_suspenso, exencion_margen_activa FROM public.bunker_lista_articulos WHERE lista_id = $1 AND articulo_numero = $2`,
            [lidT, skuT]
        );
        assert.strictEqual(post15.rows[0].exencion_margen_activa, true, '+1.5% mantiene exención vigente');
        assert.strictEqual(post15.rows[0].en_suspenso, false, '+1.5% no re-suspende');

        // Suba +3.5% (supera 2%) -> caduca automáticamente y vuelve En Suspenso
        const baseMas35 = Number((baseKg * 1.035).toFixed(4));
        if (Number(target.ing_id) > 0) {
            await client.query(`UPDATE public.ingredientes SET costo_patron = $1 WHERE id = $2`, [baseMas35, target.ing_id]);
        }
        await client.query(`UPDATE public.bunker_articulos SET costo_base = $1 WHERE articulo_id = $2`, [baseMas35 * kilosT, skuT]);
        await client.query(`UPDATE public.bunker_lista_articulos SET costo_base_sobrescrito = $3 WHERE lista_id = $1 AND articulo_numero = $2`, [lidT, skuT, baseMas35]);
        const resRec35 = await recalcularYPersistirSuspensoBunker(client, { skus: [skuT], listaIds: [lidT] });
        const post35 = await client.query(
            `SELECT en_suspenso, exencion_margen_activa, exencion_margen_motivo FROM public.bunker_lista_articulos WHERE lista_id = $1 AND articulo_numero = $2`,
            [lidT, skuT]
        );
        assert(resRec35.exenciones_caducadas.some(x => x.articulo_numero === skuT && x.lista_id === lidT), 'Debe reportar caducidad automática');
        assert.strictEqual(post35.rows[0].exencion_margen_activa, false, '+3.5% debe limpiar exencion_margen_activa');
        assert.strictEqual(post35.rows[0].en_suspenso, true, '+3.5% debe reactivar en_suspenso');
        console.log(`✅ Check 4 OK (SKU ${skuT} en lista ${lidT})`);

        console.log('=== CHECK 5: Presupuestos (:3003) sugerencias y /precios enmascaran En Suspenso ===');
        const reqSug = {
            db: client,
            query: { q: skuT, lista_id: String(lidT), usar_precios_bunker: 'true', limit: '20' }
        };
        const resSug = crearMockRes();
        await obtenerSugerenciasArticulos(reqSug, resSug);
        assert.strictEqual(resSug.resultado.statusCode, 200);
        const sugFound = (resSug.resultado.body?.data || []).find(d => d.articulo_numero === skuT);
        assert(sugFound, `Sugerencias debe seguir mostrando artículo visible [${skuT}]`);
        assert.strictEqual(sugFound.en_suspenso, true, 'Sugerencia debe marcar en_suspenso = true');
        assert.strictEqual(sugFound.requiere_cotizacion, true, 'Sugerencia debe marcar requiere_cotizacion = true');
        assert.strictEqual(Number(sugFound.precio_final), 0, 'Sugerencia suspendida debe enmascarar precio_final a 0');

        const reqPre = {
            db: client,
            query: { articulo_numero: skuT, lista_id: String(lidT), usar_precios_bunker: 'true' }
        };
        const resPre = crearMockRes();
        await obtenerPrecioArticuloCliente(reqPre, resPre);
        assert.strictEqual(resPre.resultado.statusCode, 200);
        assert.strictEqual(resPre.resultado.body?.data?.en_suspenso, true, '/precios debe informar en_suspenso=true');
        assert.strictEqual(resPre.resultado.body?.data?.requiere_cotizacion, true, '/precios debe informar requiere_cotizacion=true');
        assert.strictEqual(Number(resPre.resultado.body?.data?.valor1), 0, '/precios debe enmascarar valor1 a 0');
        console.log('✅ Check 5 OK');

        console.log('=== CHECK 6: PDF Cotización (:3005) enmascara a "Solicitar cotización" sin backfill ===');
        const { buffer: pdfBuf } = await bunkerController.generarPDFCotizacionBuffer({
            lista_id: lidT,
            lista_nombre: 'Lista Test Suspenso',
            cliente_nombre: 'Cliente Prueba',
            modo_precio: 'ambos',
            modo_iva: 'con_iva',
            articulos: [{
                articulo_id: skuT,
                descripcion_generada: `Articulo Prueba Suspenso ${skuT}`,
                iva: 21,
                precio_final: 99999 // even if caller tries passing stale price, setSuspensoDb from DB must mask it
            }]
        }, client);
        const pdfTexto = extraerTextoStreamsPdf(pdfBuf);
        assert(/Solicitar cotizaci/i.test(pdfTexto), 'PDF debe renderizar texto "Solicitar cotización" para artículo En Suspenso');
        assert(!/99\.999|99999/.test(pdfTexto), 'PDF no debe filtrar precio viejo ni backfillear precio roto');
        console.log(`✅ Check 6 OK (PDF ${pdfBuf.length} bytes)`);

        console.log('=== CHECK 7: syncB2BPrecios.js enmascaramiento + fallback columnas ===');
        const masked = enmascararPreciosPayloadB2B({
            enSuspenso: true,
            precioBrutoOriginal: 12500,
            listaIva: 21,
            realIva: 21,
            kilosUnidad: 5
        });
        assert.strictEqual(masked.requiere_cotizacion, true);
        assert.strictEqual(masked.precio_final, 0);
        assert.strictEqual(masked.precio_kilo, 0);
        assert.strictEqual(masked.precio_neto, 0);
        assert.strictEqual(masked.precio_kilo_neto, 0);

        const sinSusp = enmascararPreciosPayloadB2B({
            enSuspenso: false,
            precioBrutoOriginal: 8500,
            listaIva: 21,
            realIva: 21,
            kilosUnidad: 1
        });
        assert.strictEqual(sinSusp.precio_final, 8500);
        assert.strictEqual(sinSusp.requiere_cotizacion, false);

        const filtradoSinCol = filtrarBatchPorFallbackColumnasB2B([
            { articulo_id: 'A1', precio_final: 8500, requiere_cotizacion: false },
            { articulo_id: 'A2', precio_final: 0, requiere_cotizacion: true }
        ], "column 'requiere_cotizacion' does not exist");
        assert.strictEqual(filtradoSinCol.length, 1, 'Cuando Supabase no tiene requiere_cotizacion, no debe enviar filas $0');
        assert.strictEqual(filtradoSinCol[0].articulo_id, 'A1');
        assert.strictEqual(Object.prototype.hasOwnProperty.call(filtradoSinCol[0], 'requiere_cotizacion'), false);
        console.log('✅ Check 7 OK');

        console.log('=== CHECK 8: Protección Canal Nodos (Lista 8) ===');
        const nodosRes = await client.query(`
            SELECT nog.id AS oferta_id, nac.sku_nodo, nog.publicado_tienda, nog.precio_venta_vecino,
                   bla.lista_id, bla.id AS bla_id
            FROM public.nodos_ofertas_gestor nog
            JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
            JOIN public.bunker_lista_articulos bla
              ON TRIM(bla.articulo_numero) = TRIM(nac.sku_nodo)
            JOIN public.bunker_listas_precios lp ON lp.id = bla.lista_id
            WHERE COALESCE(lp.canal_comercial, 'MAYORISTA') = 'NODOS'
            ORDER BY nog.publicado_tienda DESC, nog.id ASC
            LIMIT 1
        `);
        if (nodosRes.rows.length > 0) {
            const nr = nodosRes.rows[0];
            await client.query(
                `UPDATE public.bunker_lista_articulos
                 SET disponible = true, precio_final = 0, margen_ganancia = 0, exencion_margen_activa = false
                 WHERE id = $1`,
                [nr.bla_id]
            );
            await recalcularYPersistirSuspensoBunker(client, { skus: [nr.sku_nodo], listaIds: [nr.lista_id] });
            const syncRes = await nodosBarrialesService.sincronizarCatalogoNodoDesdeBunker(nr.sku_nodo, client);
            assert.strictEqual(syncRes.sincronizado, false);
            assert.strictEqual(syncRes.en_suspenso, true, 'Sincronización Nodos debe abortar con en_suspenso=true');
            const postNog = await client.query(`SELECT publicado_tienda, precio_venta_vecino FROM public.nodos_ofertas_gestor WHERE id = $1`, [nr.oferta_id]);
            assert.strictEqual(postNog.rows[0].publicado_tienda, nr.publicado_tienda, 'Nunca debe apagar oferta en tienda vecinal');
            assert.strictEqual(Number(postNog.rows[0].precio_venta_vecino || 0), Number(nr.precio_venta_vecino || 0), 'Nunca debe pisar precio_venta_vecino');
            console.log(`✅ Check 8 OK (SKU Nodos ${nr.sku_nodo} protegido)`);
        } else {
            console.log('⚠️ Check 8 omitido parcialmente: sin filas en nodos_ofertas_gestor en etiquetas_pruebas');
        }

        await client.query('ROLLBACK');
        client.release();
        client = null;

        console.log('=== CHECK 9: Chequeos estáticos UI, sintaxis JS, cache-busters y política cero wa.me ===');
        const jsFiles = [
            'src/shared/estadoComercialHelper.js',
            'src/produccion/services/costosGrafoService.js',
            'src/produccion/services/nodosBarrialesService.js',
            'src/produccion/controllers/conciliacionController.js',
            'src/produccion/routes/produccion.js',
            'src/produccion/js/components/consolaImpactoCascada.js',
            'src/logistica/services/bunkerService.js',
            'src/logistica/controllers/bunkerController.js',
            'src/logistica/routes/bunker.js',
            'src/logistica/js/listado-bunker.js',
            'src/presupuestos/controllers/presupuestos.js',
            'src/presupuestos/js/presupuestosCreate.js',
            'src/presupuestos/js/detalles-common.js',
            'src/presupuestos/js/presupuestosEdit.js',
            'src/app-etiquetas/routes/crmSeguimientos.js',
            'src/app-etiquetas/routes/crmWhatsappHub.js',
            'src/app-etiquetas/js/crm-whatsapp-hub.js',
            'src/actualizaPrecios/syncB2BPrecios.js'
        ];
        for (const rel of jsFiles) {
            const code = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
            new vm.Script(code, { filename: rel });
        }

        const pizarraHtml = fs.readFileSync(path.join(__dirname, '..', 'src/produccion/pages/pizarra-simulacion.html'), 'utf8');
        const scriptMatches = [...pizarraHtml.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
        assert(scriptMatches.length > 0, 'pizarra-simulacion.html debe tener bloques <script>');
        scriptMatches.forEach((m, idx) => {
            new vm.Script(m[1], { filename: `pizarra-simulacion.html#script-${idx}` });
        });

        const htmlChecks = [
            { rel: 'src/produccion/pages/pizarra-simulacion.html', re: /\?v=20261129_doble_juego_y_ldn2_relacional/ },
            { rel: 'src/logistica/pages/listado-bunker.html', re: /\?v=20261129_doble_juego_y_ldn2_relacional/ },
            { rel: 'src/presupuestos/pages/crear-presupuesto.html', re: /\?v=20261129_paquete2_estado_suspenso/ },
            { rel: 'src/presupuestos/pages/editar-presupuesto.html', re: /\?v=20261129_paquete2_estado_suspenso/ }
        ];
        for (const { rel, re } of htmlChecks) {
            const txt = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
            assert(re.test(txt), `${rel} debe tener cache-buster actualizado (${re})`);
        }

        // Política permanente cero wa.me / mailto: en pantallas administrativas modificadas
        const adminFiles = [
            'src/produccion/pages/pizarra-simulacion.html',
            'src/produccion/js/components/consolaImpactoCascada.js',
            'src/logistica/pages/listado-bunker.html',
            'src/logistica/js/listado-bunker.js',
            'src/presupuestos/js/presupuestosCreate.js',
            'src/presupuestos/js/detalles-common.js',
            'src/presupuestos/js/presupuestosEdit.js',
            'src/app-etiquetas/js/crm-whatsapp-hub.js'
        ];
        for (const rel of adminFiles) {
            const txt = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
            assert(!/\b(wa\.me\/|api\.whatsapp\.com|mailto:)/i.test(txt), `Archivo administrativo ${rel} no debe contener wa.me / api.whatsapp.com / mailto:`);
        }
        console.log('✅ Check 9 OK');
        console.log('🎉 TODOS LOS CHECKS DEL PAQUETE 2 PASARON CORRECTAMENTE.');
    } finally {
        if (client) {
            try { await client.query('ROLLBACK'); } catch (_) {}
            client.release();
        }
        await pool.end();
    }
}

run().catch((err) => {
    console.error('❌ FALLO EN VERIFICADOR PAQUETE 2:', err);
    process.exit(1);
});
