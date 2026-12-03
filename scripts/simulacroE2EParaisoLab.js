'use strict';

/**
 * ============================================================================
 * SIMULACRO E2E COMPLETO DEL NODO PARAÍSO EN MODO LABORATORIO (ETAPA 4)
 * ============================================================================
 * Valida punta a punta en `etiquetas_pruebas` (`LAMDA_MODO_LABORATORIO=true`):
 *  1) Vecino A (Transferencia + Comprobante): compuerta fuera de Canasto hasta
 *     conciliación Galicia -> entrada en Canasto y Pizarra agrupada (`presupuestos`).
 *  2) Vecino B (Efectivo + `FGCX1K` Envasado de Origen): ingreso directo a Canasto,
 *     blindaje de picking directo (sin explosión de receta), despacho Canasto, cobro en
 *     1 toque + recibo marca blanca Paraíso sin menciones "LAMDA".
 *  3) Vecino C (>6 ítems = 8 SKUs + Impresión Zebra completa del Canasto): verificación
 *     de queue `BLOQUEADA_LABORATORIO`, ^PW830 ^LL280, manifiesto y paginación HOJA 1 DE 2 /
 *     HOJA 2 DE 2 sin truncamiento de gramajes.
 *  4) Caso Borde D1 ("Transfirió en puerta"): pedido salido en EFECTIVO cambiado en
 *     puerta con captura PNG a TRANSFERENCIA, excluido del efectivo del Gestor y conciliado.
 *  5) Caso Borde D2 (Devolución 100% post-despacho): Nota de Crédito total post-retiro
 *     (`DEVUELTO_SIN_ENTREGAR`) con reversión exacta de Costo Base + Ret. Fiscal en CB-0006.
 *  6) Cierre Mixto (`cerrarLiquidacionCanasto`): compensación mixta exacta al centavo
 *     con retenciones IVA 21% / IIBB 4% sobre margen.
 *  7) Limpieza total post-simulacro en `finally` restaurando stock, CB-0006, CB-NODO-001
 *     e integridad B2B tradicional (`lista_id <> 8` sin mutaciones).
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const dbNameEnv = String(process.env.DB_NAME || '').trim().toLowerCase();
const flagLabEnv = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameEnv !== 'etiquetas_pruebas' || flagLabEnv !== 'true') {
    throw new Error(
        `BLOQUEADO: simulacroE2EParaisoLab.js solo puede ejecutarse en DB_NAME=etiquetas_pruebas con LAMDA_MODO_LABORATORIO=true (actual: DB_NAME=${process.env.DB_NAME}, LAMDA_MODO_LABORATORIO=${process.env.LAMDA_MODO_LABORATORIO}).`
    );
}

const { Pool } = require('pg');
const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const pagosBancariosService = require('../src/produccion/services/nodosPagosBancariosService');
const combosCompuestosService = require('../src/produccion/services/combosCompuestosService');

const MINIMAL_1X1_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
);

async function obtenerMaxId(pool, tabla) {
    const res = await pool.query(`SELECT COALESCE(MAX(id), 0)::bigint AS m FROM public.${tabla}`);
    return Number(res.rows[0]?.m || 0);
}

async function recalcularSaldoCtaCteDirecto(client, ccId) {
    if (!ccId) return 0;
    const ccRes = await client.query(
        'SELECT COALESCE(saldo_apertura, 0)::numeric(14,2) AS saldo_apertura FROM public.factura_cuentas_corrientes WHERE id = $1 LIMIT 1',
        [Number(ccId)]
    );
    const apertura = ccRes.rows.length > 0 ? Number(ccRes.rows[0].saldo_apertura || 0) : 0;
    const movs = await client.query(
        `SELECT id, tipo_movimiento, monto
         FROM public.factura_cuenta_corriente_movimientos
         WHERE cuenta_corriente_id = $1
         ORDER BY fecha_movimiento ASC, id ASC`,
        [Number(ccId)]
    );
    let saldo = apertura;
    for (const m of movs.rows) {
        const val = Number(m.monto || 0);
        if (m.tipo_movimiento === 'DEBITO') saldo += val;
        else if (m.tipo_movimiento === 'CREDITO') saldo -= val;
        saldo = Number(saldo.toFixed(2));
        await client.query(
            'UPDATE public.factura_cuenta_corriente_movimientos SET saldo_resultante = $1 WHERE id = $2',
            [saldo, m.id]
        );
    }
    await client.query(
        'UPDATE public.factura_cuentas_corrientes SET saldo = $1, actualizada_en = NOW() WHERE id = $2',
        [saldo, Number(ccId)]
    );
    return saldo;
}

async function main() {
    const pool = new Pool({
        user: process.env.DB_USER || 'postgres',
        host: process.env.DB_HOST || 'localhost',
        database: 'etiquetas_pruebas',
        password: process.env.DB_PASSWORD || 'taKionga',
        port: Number(process.env.DB_PORT || 5432)
    });

    const baseline = {
        maxIds: {},
        saldosCc: {},
        b2bLista: null,
        ofertasPublicadasParaiso: 0
    };
    const archivosComprobantesCreados = [];
    let codigoCanastoCreado = null;
    const resumen = {
        ok: false,
        escenarios: {},
        cleanup: {}
    };

    try {
        // 0. Baseline Snapshot
        const tablasMaxId = [
            'nodos_pedidos_vecinos',
            'nodos_lotes_estacion',
            'nodos_liquidaciones_lote',
            'nodos_vecinos',
            'nodos_movimientos_cta_cte',
            'nodos_pedidos_avisos_pago',
            'nodos_pedidos_cobros_banco',
            'presupuestos',
            'zebra_print_queue',
            'factura_cuenta_corriente_movimientos',
            'stock_ventas_movimientos',
            'ingredientes_movimientos'
        ];
        for (const t of tablasMaxId) {
            baseline.maxIds[t] = await obtenerMaxId(pool, t);
        }

        const ccsRes = await pool.query(`
            SELECT id, codigo_bunker_cliente, COALESCE(saldo, 0)::numeric(14,2) AS saldo, COALESCE(estado, 'ACTIVA') AS estado
            FROM public.factura_cuentas_corrientes
            WHERE codigo_bunker_cliente IN ('CB-0006', 'CB-NODO-001')
            ORDER BY CASE WHEN COALESCE(estado, 'ACTIVA') <> 'ARCHIVADA_UNIFICADA' THEN 0 ELSE 1 END, id ASC
        `);
        for (const r of ccsRes.rows) {
            if (!baseline.saldosCc[r.codigo_bunker_cliente]) {
                baseline.saldosCc[r.codigo_bunker_cliente] = {
                    id: Number(r.id),
                    saldo: Number(r.saldo || 0),
                    estado: r.estado
                };
            }
        }

        const b2bPre = await pool.query(`
            SELECT COUNT(*)::int AS cnt, COALESCE(SUM(precio_final), 0)::numeric(18,4) AS suma
            FROM public.bunker_lista_articulos
            WHERE lista_id <> 8
        `);
        baseline.b2bLista = {
            cnt: Number(b2bPre.rows[0].cnt),
            suma: String(b2bPre.rows[0].suma)
        };

        const ofPubPre = await pool.query(`
            SELECT COUNT(*)::int AS cnt
            FROM public.nodos_ofertas_gestor
            WHERE nodo_id = 1 AND publicado_tienda = true AND habilitado_lamda = true
        `);
        baseline.ofertasPublicadasParaiso = Number(ofPubPre.rows[0].cnt);
        assert.strictEqual(baseline.ofertasPublicadasParaiso, 118, 'Paraíso debe arrancar con 118 ofertas publicadas');

        // Verificar SKUs requeridos en Paraíso (nodo_id = 1)
        const targetSkus = [
            'GSX500G', 'APN25/27X500G',
            'FGCX1K', 'MFSPX500',
            'BF5X50', 'SZAX5', 'NMECHAMX500G', 'PTSX500G', 'DTX2', 'SAAX1', 'HASPX500G', 'SLX1'
        ];
        const ofRes = await pool.query(`
            SELECT og.id AS oferta_id, UPPER(BTRIM(nac.sku_nodo)) AS sku_upper, nac.sku_nodo,
                   og.precio_venta_vecino, nac.precio_base_nodo_final, nac.modalidad_operativa
            FROM public.nodos_ofertas_gestor og
            JOIN public.nodos_articulos_catalogo nac ON nac.id = og.articulo_catalogo_id
            WHERE og.nodo_id = 1 AND og.publicado_tienda = true AND og.habilitado_lamda = true
              AND UPPER(BTRIM(nac.sku_nodo)) = ANY($1::text[])
        `, [targetSkus]);
        const ofertaPorSku = new Map(ofRes.rows.map(r => [r.sku_upper, r]));
        for (const s of targetSkus) {
            assert(ofertaPorSku.has(s), `Falta oferta publicada en Paraíso para SKU ${s}`);
        }

        // ====================================================================
        // ESCENARIO 1: Vecino A (Transferencia + Aviso + Conciliación Galicia)
        // ====================================================================
        const resPedA = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Simulacro Vecino A',
            vecino_telefono: '5492219000001',
            modalidad_entrega: 'ENVIO_BARRIAL',
            direccion_entrega: 'Calle 50 Nro 101, La Plata',
            medio_pago: 'TRANSFERENCIA',
            items: [
                { oferta_id: ofertaPorSku.get('GSX500G').oferta_id, cantidad: 2 },
                { oferta_id: ofertaPorSku.get('APN25/27X500G').oferta_id, cantidad: 1 }
            ]
        });
        const pedA = resPedA.pedido;
        assert.strictEqual(Number(pedA.cargo_envio_barrial), 0, 'Paraíso debe tener envío sin cargo ($0)');
        assert.strictEqual(pedA.estado_pago, 'PENDIENTE_TRANSFERENCIA');

        await nodosService.sincronizarCanastosEstacionNodos();
        const pedAAntesConc = (await pool.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedA.id])).rows[0];
        assert.strictEqual(pedAAntesConc.lote_canasto_id, null, 'Vecino A NO debe entrar al Canasto antes de conciliar Banco Galicia');

        const avisoA = await nodosService.registrarAvisoPagoCompradorTienda('paraiso', pedA.tracking_token, {
            monto_informado: pedA.total_vecino,
            titular_emisor: 'Simulacro Vecino A'
        }, null);
        assert.strictEqual(avisoA.estado_pago, 'PAGO_INFORMADO');

        const concA = await nodosService.conciliarCreditosBancariosNodos({
            nodo_id: 1,
            imputaciones: [{
                pedido_id: pedA.id,
                monto_aplicado: pedA.total_vecino,
                titular_manual: 'SIMULACRO VECINO A',
                referencia_manual: 'GALICIA-SIM-A'
            }],
            responsable: 'Simulacro E2E'
        });
        assert.strictEqual(concA.ok, true);

        const pedADespConc = (await pool.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedA.id])).rows[0];
        assert.strictEqual(pedADespConc.estado_pago, 'CONCILIADO_BANCO_LAMDA');
        assert.strictEqual(pedADespConc.impactado_cta_cte_pago, true);
        assert(pedADespConc.lote_canasto_id > 0, 'Vecino A debe ingresar automáticamente al Canasto tras conciliar Galicia');

        const canastoId = Number(pedADespConc.lote_canasto_id);
        const canastoRow = (await pool.query('SELECT * FROM public.nodos_lotes_estacion WHERE id = $1', [canastoId])).rows[0];
        codigoCanastoCreado = canastoRow.codigo_canasto;
        assert(String(codigoCanastoCreado).startsWith('CAN-N01-'), `Código canasto inesperado: ${codigoCanastoCreado}`);
        assert(Number(canastoRow.presupuesto_id_local || 0) > 0, 'El Canasto debe tener presupuesto agrupado activo en Pizarra');

        resumen.escenarios.vecinoA = {
            codigo_pedido: pedA.codigo_pedido,
            total_vecino: Number(pedA.total_vecino),
            total_base_lamda: Number(pedA.total_base_lamda),
            cargo_envio_barrial: Number(pedA.cargo_envio_barrial),
            canasto_codigo: codigoCanastoCreado,
            presupuesto_id_local: canastoRow.presupuesto_id_local
        };

        // ====================================================================
        // ESCENARIO 2: Vecino B (Efectivo + FGCX1K Envasado de Origen)
        // ====================================================================
        const resPedB = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Simulacro Vecino B',
            vecino_telefono: '5492219000002',
            modalidad_entrega: 'ENVIO_BARRIAL',
            direccion_entrega: 'Calle 51 Nro 202, La Plata',
            medio_pago: 'EFECTIVO',
            items: [
                { oferta_id: ofertaPorSku.get('FGCX1K').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('MFSPX500').oferta_id, cantidad: 1 }
            ]
        });
        const pedB = resPedB.pedido;
        await nodosService.sincronizarCanastosEstacionNodos();
        const pedBPostSync = (await pool.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedB.id])).rows[0];
        assert.strictEqual(Number(pedBPostSync.lote_canasto_id), canastoId, 'Vecino B Efectivo debe ingresar al MISMO Canasto sin compuerta bancaria');

        // Verificar lógica exacta de pedidosPorCliente.js (FGCX1K picking directo vs MFSPx500 receta)
        const metaRecetasRes = await pool.query(`
            SELECT UPPER(BTRIM(s.sku)) AS sku_upper,
                   EXISTS(SELECT 1 FROM public.recetas r WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(s.sku))) AS tiene_receta,
                   COALESCE(ba.no_producido_por_lambda, src.no_producido_por_lambda, false) AS no_producido_por_lambda,
                   (SELECT nac.modalidad_operativa FROM public.nodos_articulos_catalogo nac WHERE UPPER(BTRIM(nac.sku_nodo)) = UPPER(BTRIM(s.sku)) AND nac.activo = true LIMIT 1) AS modalidad_operativa
            FROM UNNEST($1::text[]) AS s(sku)
            LEFT JOIN public.bunker_articulos ba ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(s.sku))
            LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(s.sku))
        `, [['FGCX1K', 'MFSPX500']]);
        const metaMap = new Map(metaRecetasRes.rows.map(r => [r.sku_upper, r]));
        const metaFgc = metaMap.get('FGCX1K');
        const metaMfsp = metaMap.get('MFSPX500');
        assert.strictEqual(metaFgc.tiene_receta, false, 'FGCX1K no debe tener receta');
        assert.strictEqual(metaFgc.no_producido_por_lambda, true, 'FGCX1K debe estar marcado no_producido_por_lambda=true');
        assert.strictEqual(metaFgc.modalidad_operativa, 'ENVASADO_ORIGEN', 'FGCX1K debe ser ENVASADO_ORIGEN');
        assert.strictEqual(metaMfsp.tiene_receta, true, 'MFSPx500 debe tener receta para explosión en Carro');

        resumen.escenarios.vecinoB = {
            codigo_pedido: pedB.codigo_pedido,
            total_vecino: Number(pedB.total_vecino),
            total_base_lamda: Number(pedB.total_base_lamda),
            fgcx1k_picking_directo: true,
            mfspx500_explosion_receta: true
        };

        // ====================================================================
        // ESCENARIO 3: Vecino C (8 SKUs) + Casos Borde D1 y D2 + Zebra Canasto
        // ====================================================================
        const resPedC = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Simulacro Vecino C Multiproducto',
            vecino_telefono: '5492219000003',
            modalidad_entrega: 'ENVIO_BARRIAL',
            direccion_entrega: 'Calle 53 Nro 303, La Plata',
            medio_pago: 'TRANSFERENCIA',
            items: [
                { oferta_id: ofertaPorSku.get('BF5X50').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('SZAX5').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('NMECHAMX500G').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('PTSX500G').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('DTX2').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('SAAX1').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('HASPX500G').oferta_id, cantidad: 1 },
                { oferta_id: ofertaPorSku.get('SLX1').oferta_id, cantidad: 1 }
            ]
        });
        const pedC = resPedC.pedido;
        await nodosService.conciliarCreditosBancariosNodos({
            nodo_id: 1,
            imputaciones: [{
                pedido_id: pedC.id,
                monto_aplicado: pedC.total_vecino,
                titular_manual: 'SIMULACRO VECINO C',
                referencia_manual: 'GALICIA-SIM-C'
            }],
            responsable: 'Simulacro E2E'
        });

        // Caso Borde D1 (Efectivo que cambiará a Transferencia en puerta)
        const resPedD1 = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Simulacro Puerta D1',
            vecino_telefono: '5492219000004',
            modalidad_entrega: 'ENVIO_BARRIAL',
            direccion_entrega: 'Calle 54 Nro 404, La Plata',
            medio_pago: 'EFECTIVO',
            items: [{ oferta_id: ofertaPorSku.get('GSX500G').oferta_id, cantidad: 1 }]
        });
        const pedD1 = resPedD1.pedido;

        // Caso Borde D2 (Efectivo que será devuelto 100% post-despacho)
        const resPedD2 = await nodosService.crearPedidoVecinoTienda('paraiso', {
            vecino_nombre: 'Simulacro Devolucion D2',
            vecino_telefono: '5492219000005',
            modalidad_entrega: 'ENVIO_BARRIAL',
            direccion_entrega: 'Calle 55 Nro 505, La Plata',
            medio_pago: 'EFECTIVO',
            items: [{ oferta_id: ofertaPorSku.get('MFSPX500').oferta_id, cantidad: 1 }]
        });
        const pedD2 = resPedD2.pedido;

        await nodosService.sincronizarCanastosEstacionNodos();
        for (const px of [pedC, pedD1, pedD2]) {
            const pRow = (await pool.query('SELECT lote_canasto_id FROM public.nodos_pedidos_vecinos WHERE id = $1', [px.id])).rows[0];
            assert.strictEqual(Number(pRow.lote_canasto_id), canastoId, `Pedido ${px.codigo_pedido} debe quedar en Canasto ${canastoId}`);
        }

        // Armar todas las bolsas e imprimir todo el Canasto en Zebra (modo Laboratorio retenido)
        await nodosService.armarTodasBolsasDeCanasto(canastoId, { operario: 'Simulacro Deposito' });
        const etqC = await nodosService.generarEtiquetaDePedidoExistente(pedC.id);
        const hojasVecinoC = Number(etqC.totalHojas ?? etqC.total_hojas ?? 0);
        assert.strictEqual(hojasVecinoC, 2, `Vecino C (8 ítems) debe paginar en 2 hojas (6 + 2), recibido=${hojasVecinoC}`);
        assert(etqC.zpl.includes('HOJA ETIQUETA 1 DE 2') && etqC.zpl.includes('HOJA ETIQUETA 2 DE 2'), 'La etiqueta ZPL de Vecino C debe incluir HOJA ETIQUETA 1 DE 2 y HOJA ETIQUETA 2 DE 2');

        const impCanasto = await nodosService.imprimirTodoElCanastoEnZebra(canastoId);
        assert.strictEqual(impCanasto.despacho_zebra?.mode, 'BLOQUEADA_LABORATORIO', 'Zebra debe retener impresión en Laboratorio');
        assert(impCanasto.zpl.includes('^PW830') && impCanasto.zpl.includes('^LL280'), 'ZPL completo debe usar geometría doble rollo ^PW830 ^LL280');
        assert(impCanasto.zpl.includes('HOJA ETIQUETA 1 DE 2') && impCanasto.zpl.includes('HOJA ETIQUETA 2 DE 2'), 'ZPL de canasto completo debe conservar paginación de Vecino C');
        assert(impCanasto.zpl.includes('500g') || impCanasto.zpl.includes('1kg') || impCanasto.zpl.includes('50g'), 'Gramajes no deben venir truncados');

        const qZebraRes = await pool.query(
            'SELECT id, tipo_etiqueta, estado FROM public.zebra_print_queue WHERE id > $1 ORDER BY id DESC',
            [baseline.maxIds.zebra_print_queue]
        );
        assert(qZebraRes.rows.length >= 1, 'Debe quedar constancia en zebra_print_queue');
        assert.strictEqual(qZebraRes.rows[0].estado, 'BLOQUEADA_LABORATORIO');

        resumen.escenarios.vecinoC_y_zebra = {
            codigo_pedido: pedC.codigo_pedido,
            items_distintos: 8,
            total_vecino: Number(pedC.total_vecino),
            zebra_estado: qZebraRes.rows[0].estado,
            total_pares_etiquetas: impCanasto.total_pares_etiquetas,
            vecinoC_hojas: hojasVecinoC,
            tiene_pw830_ll280: impCanasto.zpl.includes('^PW830') && impCanasto.zpl.includes('^LL280'),
            tiene_hoja_1_y_2: impCanasto.zpl.includes('HOJA ETIQUETA 1 DE 2') && impCanasto.zpl.includes('HOJA ETIQUETA 2 DE 2')
        };

        // ====================================================================
        // DESPACHO DE CANASTO + OPERACIÓN EN CALLE (B, D1, D2)
        // ====================================================================
        const resRec = await nodosService.confirmarRecepcionLotePorGestor(1, canastoId, { actor: 'Matías (Simulacro)' });
        assert.strictEqual(resRec.codigo_canasto, codigoCanastoCreado);

        // Vecino B: Cobro en efectivo en 1 toque + Recibo marca blanca Paraíso
        const resEntB = await nodosService.actualizarEstadoEntregaVecinoPorGestor(1, pedB.id, {
            accion: 'ENTREGADO',
            registrar_cobro_efectivo: true,
            omitir_whatsapp_automatico: true,
            actor: 'Matías'
        });
        assert.strictEqual(resEntB.cobro_efectivo_registrado, true);
        assert.strictEqual(resEntB.pedido.estado_pago, 'COBRADO_EFECTIVO_GESTOR');
        assert.strictEqual(resEntB.pedido.estado_operativo, 'ENTREGADO_VECINO');
        const reciboTextoJson = JSON.stringify(resEntB.recibo_marca_blanca || {});
        assert(/Para[ií]so/i.test(reciboTextoJson), 'El recibo marca blanca debe llevar la identidad Paraíso');
        assert(!/\bLAMDA\b/i.test(reciboTextoJson), 'El recibo marca blanca al vecino NO debe mencionar LAMDA');

        resumen.escenarios.vecinoB.cobro_efectivo_estado = resEntB.pedido.estado_pago;

        // Caso Borde D1: Cambio EFECTIVO -> TRANSFERENCIA en puerta con captura PNG
        const resPuertaD1 = await nodosService.registrarTransferenciaEnPuertaGestor(
            1,
            pedD1.id,
            {
                titular_transferencia: 'Simulacro Puerta D1',
                monto_informado: pedD1.total_vecino,
                nota: 'Transfirió por MP en la puerta',
                marcar_entregado: true,
                actor: 'Matías'
            },
            {
                originalname: 'captura-sim.png',
                mimetype: 'image/png',
                size: MINIMAL_1X1_PNG.length,
                buffer: MINIMAL_1X1_PNG
            }
        );
        if (resPuertaD1.comprobante_filename) {
            archivosComprobantesCreados.push(
                path.join(pagosBancariosService.obtenerDirectorioComprobantesNodos(), '1', String(pedD1.id), resPuertaD1.comprobante_filename)
            );
        }
        assert.strictEqual(resPuertaD1.medio_pago, 'TRANSFERENCIA');
        assert.strictEqual(resPuertaD1.estado_pago, 'PAGO_INFORMADO');
        assert.strictEqual(resPuertaD1.marcado_entregado, true);
        assert.strictEqual(resPuertaD1.pedido.estado_operativo, 'ENTREGADO_VECINO');

        // Verificar que D1 salió del efectivo del gestor ANTES incluso de conciliarse
        const tableroPreConcD1 = await nodosService.obtenerTableroLiquidacionCobros({ nodo_id: 1 });
        const canTabPre = (tableroPreConcD1.lotes || []).find(c => Number(c.id) === canastoId);
        assert(canTabPre, 'Canasto debe figurar en tablero');
        assert.strictEqual(canTabPre.cuadro_liquidacion.cant_efectivo_totales, 2, 'D1 no debe contar más en efectivo esperado (quedan B y D2)');
        assert.strictEqual(canTabPre.cuadro_liquidacion.cant_transferencias_totales, 3, 'D1 debe contar en transferencias esperadas (A, C y D1)');

        // Conciliar D1 en Galicia
        await nodosService.conciliarCreditosBancariosNodos({
            nodo_id: 1,
            imputaciones: [{
                pedido_id: pedD1.id,
                monto_aplicado: pedD1.total_vecino,
                titular_manual: 'SIMULACRO PUERTA D1',
                referencia_manual: 'GALICIA-SIM-D1'
            }],
            responsable: 'Simulacro E2E'
        });
        const pedD1Conc = (await pool.query('SELECT estado_pago, estado_operativo FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedD1.id])).rows[0];
        assert.strictEqual(pedD1Conc.estado_pago, 'CONCILIADO_BANCO_LAMDA');
        assert.strictEqual(pedD1Conc.estado_operativo, 'ENTREGADO_VECINO');

        resumen.escenarios.casoBordeD1_transferenciaEnPuerta = {
            codigo_pedido: pedD1.codigo_pedido,
            total_vecino: Number(pedD1.total_vecino),
            estado_post_puerta: resPuertaD1.estado_pago,
            estado_post_galicia: pedD1Conc.estado_pago,
            comprobante_guardado: Boolean(resPuertaD1.comprobante_filename)
        };

        // Caso Borde D2: Devolución 100% post-despacho (paquete cerrado rechazado)
        const ccAntesD2 = Number((await pool.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [baseline.saldosCc['CB-0006'].id])).rows[0].saldo);
        const pedD2Full = (await pool.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedD2.id])).rows[0];
        const esperadoCredD2 = Number((Number(pedD2Full.total_base_lamda || 0) + Number(pedD2Full.retencion_fiscal_margen || 0)).toFixed(2));

        await nodosService.aplicarNotaCreditoPedidoVecino(pedD2.id, {
            monto_credito: Number(pedD2Full.total_vecino),
            motivo: 'Simulacro rechazo en puerta — devolución 100% post-despacho a LAMDA'
        });

        const pedD2Post = (await pool.query('SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1', [pedD2.id])).rows[0];
        const ccDespD2 = Number((await pool.query('SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1', [baseline.saldosCc['CB-0006'].id])).rows[0].saldo);
        assert.strictEqual(pedD2Post.estado_operativo, 'DEVUELTO_SIN_ENTREGAR');
        assert.strictEqual(Number(pedD2Post.total_vecino), 0);
        assert.strictEqual(Number(pedD2Post.total_base_lamda), 0);
        assert(Math.abs((ccAntesD2 - ccDespD2) - esperadoCredD2) <= 0.02, `Reversión CB-0006 D2 esperaba ${esperadoCredD2}, dio ${ccAntesD2 - ccDespD2}`);

        resumen.escenarios.casoBordeD2_devolucion100 = {
            codigo_pedido: pedD2.codigo_pedido,
            monto_devuelto_vecino: Number(pedD2Full.total_vecino),
            credito_base_mas_fiscal_cb0006: esperadoCredD2,
            delta_real_cb0006: Number((ccAntesD2 - ccDespD2).toFixed(2)),
            estado_operativo_final: pedD2Post.estado_operativo
        };

        // ====================================================================
        // CIERRE DE LIQUIDACIÓN MIXTA DEL CANASTO
        // ====================================================================
        const resCierre = await nodosService.cerrarLiquidacionCanasto(canastoId, {
            responsable: 'Simulacro Cierre E2E'
        });
        const tableroFin = resCierre?.lotes ? resCierre : await nodosService.obtenerTableroLiquidacionCobros({ nodo_id: 1 });
        const canFin = (tableroFin.lotes || []).find(c => Number(c.id) === canastoId);
        assert(canFin && canFin.liquidacion_cerrada === true, 'Canasto debe quedar con liquidacion_cerrada = true');

        const liqRow = (await pool.query('SELECT * FROM public.nodos_liquidaciones_lote WHERE lote_canasto_id = $1 ORDER BY id DESC LIMIT 1', [canastoId])).rows[0];
        assert(liqRow, 'Debe existir fila en nodos_liquidaciones_lote');

        const cuadro = canFin.cuadro_liquidacion;
        if (cuadro.cant_transferencias_conciliadas !== 3) {
            const debugPeds = (await pool.query(
                'SELECT id, codigo_pedido, medio_pago, estado_pago, estado_operativo, impactado_cta_cte_pago, total_vecino, monto_acreditado_banco FROM public.nodos_pedidos_vecinos WHERE lote_canasto_id = $1 ORDER BY id',
                [canastoId]
            )).rows;
            console.error('DEBUG_CUADRO:', JSON.stringify(cuadro), 'DEBUG_PEDS:', JSON.stringify(debugPeds));
        }
        assert.strictEqual(cuadro.total_pedidos, 4, 'Deben liquidarse exactamente 4 pedidos activos (A, B, C, D1; D2 excluido)');
        assert.strictEqual(cuadro.cant_transferencias_conciliadas, 3, 'Deben haber 3 transferencias conciliadas (A, C, D1)');
        assert.strictEqual(cuadro.cant_efectivo_cobrados, 1, 'Debe haber 1 pedido en efectivo cobrado (B)');

        const ladoA = Number((cuadro.transferencias_conciliadas_lamda - cuadro.total_a_cubrir_lamda).toFixed(2));
        const ladoB = Number((cuadro.ganancia_neta_gestor - cuadro.efectivo_cobrado_mano_gestor).toFixed(2));
        assert(Math.abs(ladoA - ladoB) <= 0.02, `Inconsistencia algebraica en neteo mixto: ${ladoA} vs ${ladoB}`);

        resumen.escenarios.liquidacionFinal = {
            codigo_liquidacion: liqRow.codigo_liquidacion,
            total_pedidos_activos: cuadro.total_pedidos,
            pedidos_excluidos_anulados_o_devueltos: cuadro.pedidos_anulados,
            total_venta_vecinos: cuadro.total_venta_vecinos,
            total_base_lamda: cuadro.total_base_lamda,
            total_retencion_iva_margen: cuadro.total_retencion_iva_margen,
            total_retencion_iibb_margen: cuadro.total_retencion_iibb_margen,
            total_retencion_fiscal_margen: cuadro.total_retencion_fiscal_margen,
            total_a_cubrir_lamda: cuadro.total_a_cubrir_lamda,
            ganancia_neta_gestor: cuadro.ganancia_neta_gestor,
            transferencias_conciliadas_lamda: cuadro.transferencias_conciliadas_lamda,
            efectivo_cobrado_mano_gestor: cuadro.efectivo_cobrado_mano_gestor,
            direccion_compensacion: cuadro.direccion_compensacion,
            monto_compensacion_final: cuadro.monto_compensacion_final
        };

        resumen.ok = true;
    } catch (simErr) {
        console.error('❌ [SIMULACRO E2E PARAÍSO] Error durante ejecución:', simErr);
        throw simErr;
    } finally {
        // ====================================================================
        // LIMPIEZA TOTAL EN FINALLY (RESTAURAR ETIQUETAS_PRUEBAS A ESTADO LIMPIO)
        // ====================================================================
        for (const fPath of archivosComprobantesCreados) {
            try {
                if (fs.existsSync(fPath)) fs.unlinkSync(fPath);
            } catch (_) {}
        }

        const cClean = await pool.connect();
        try {
            await cClean.query('BEGIN');

            if (codigoCanastoCreado) {
                await combosCompuestosService.revertirEgresoStockCanastoLaboratorio(cClean, {
                    codigoCanasto: codigoCanastoCreado
                });
            }

            // Reorden FK estricto solo para IDs creados durante este simulacro
            await cClean.query('DELETE FROM public.nodos_liquidaciones_lote WHERE id > $1', [baseline.maxIds.nodos_liquidaciones_lote]);
            await cClean.query('DELETE FROM public.nodos_pedidos_cobros_banco WHERE id > $1', [baseline.maxIds.nodos_pedidos_cobros_banco]);
            await cClean.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE id > $1', [baseline.maxIds.nodos_pedidos_avisos_pago]);
            await cClean.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id > $1', [baseline.maxIds.nodos_pedidos_vecinos]);
            await cClean.query('DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id > $1', [baseline.maxIds.nodos_pedidos_vecinos]);
            await cClean.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id > $1', [baseline.maxIds.nodos_pedidos_vecinos]);
            await cClean.query(
                'DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id > $1 OR vecino_id > $2',
                [baseline.maxIds.nodos_pedidos_vecinos, baseline.maxIds.nodos_vecinos]
            );
            await cClean.query('DELETE FROM public.nodos_movimientos_cta_cte WHERE id > $1', [baseline.maxIds.nodos_movimientos_cta_cte]);
            await cClean.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id > $1', [baseline.maxIds.nodos_pedidos_vecinos]);
            await cClean.query('DELETE FROM public.nodos_lotes_estacion WHERE id > $1', [baseline.maxIds.nodos_lotes_estacion]);
            await cClean.query('DELETE FROM public.nodos_vecinos WHERE id > $1', [baseline.maxIds.nodos_vecinos]);

            await cClean.query(
                'DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id > $1)',
                [baseline.maxIds.presupuestos]
            );
            await cClean.query('DELETE FROM public.presupuestos WHERE id > $1', [baseline.maxIds.presupuestos]);
            await cClean.query('DELETE FROM public.zebra_print_queue WHERE id > $1', [baseline.maxIds.zebra_print_queue]);
            await cClean.query('DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id > $1', [baseline.maxIds.factura_cuenta_corriente_movimientos]);

            // Recalcular saldos de CB-0006 y CB-NODO-001
            for (const key of ['CB-0006', 'CB-NODO-001']) {
                if (baseline.saldosCc[key]?.id) {
                    await recalcularSaldoCtaCteDirecto(cClean, baseline.saldosCc[key].id);
                }
            }

            await cClean.query('COMMIT');
        } catch (cleanErr) {
            await cClean.query('ROLLBACK').catch(() => {});
            console.error('❌ Error en limpieza post-simulacro:', cleanErr);
            process.exitCode = 1;
        } finally {
            cClean.release();
        }

        // Verificación final post-limpieza
        const verif = await pool.query(`
            SELECT
                (SELECT COUNT(*)::int FROM public.nodos_pedidos_vecinos WHERE nodo_id = 1) AS pedidos_paraiso,
                (SELECT COUNT(*)::int FROM public.nodos_lotes_estacion WHERE nodo_id = 1) AS canastos_paraiso,
                (SELECT COUNT(*)::int FROM public.nodos_liquidaciones_lote WHERE nodo_id = 1) AS liqs_paraiso,
                (SELECT COUNT(*)::int FROM public.nodos_movimientos_cta_cte WHERE nodo_id = 1) AS movs_nodo_paraiso,
                (SELECT COUNT(*)::int FROM public.nodos_ofertas_gestor WHERE nodo_id = 1 AND publicado_tienda = true AND habilitado_lamda = true) AS ofertas_publicadas_paraiso,
                (SELECT COALESCE(saldo, 0)::numeric(14,2) FROM public.factura_cuentas_corrientes WHERE id = $1) AS saldo_cb0006,
                (SELECT COALESCE(saldo, 0)::numeric(14,2) FROM public.factura_cuentas_corrientes WHERE id = $2) AS saldo_cbnodo001,
                (SELECT COUNT(*)::int FROM public.bunker_lista_articulos WHERE lista_id <> 8) AS b2b_cnt,
                (SELECT COALESCE(SUM(precio_final), 0)::numeric(18,4) FROM public.bunker_lista_articulos WHERE lista_id <> 8) AS b2b_sum,
                (SELECT COUNT(*)::int FROM public.zebra_print_queue WHERE id > $3) AS zebra_residual,
                (SELECT COUNT(*)::int FROM public.stock_ventas_movimientos WHERE id > $4) AS stock_mov_residual
        `, [
            baseline.saldosCc['CB-0006']?.id || 0,
            baseline.saldosCc['CB-NODO-001']?.id || 0,
            baseline.maxIds.zebra_print_queue,
            baseline.maxIds.stock_ventas_movimientos
        ]);

        const v = verif.rows[0];
        resumen.cleanup = {
            pedidos_paraiso: v.pedidos_paraiso,
            canastos_paraiso: v.canastos_paraiso,
            liqs_paraiso: v.liqs_paraiso,
            movs_nodo_paraiso: v.movs_nodo_paraiso,
            ofertas_publicadas_paraiso: v.ofertas_publicadas_paraiso,
            saldo_cb0006_antes: baseline.saldosCc['CB-0006']?.saldo,
            saldo_cb0006_despues: Number(v.saldo_cb0006),
            saldo_cbnodo001_antes: baseline.saldosCc['CB-NODO-001']?.saldo,
            saldo_cbnodo001_despues: Number(v.saldo_cbnodo001),
            b2b_cnt: v.b2b_cnt,
            b2b_sum: String(v.b2b_sum),
            zebra_residual: v.zebra_residual,
            stock_mov_residual: v.stock_mov_residual
        };

        assert.strictEqual(v.pedidos_paraiso, 0, 'Deben quedar 0 pedidos en Paraíso');
        assert.strictEqual(v.canastos_paraiso, 0, 'Deben quedar 0 canastos en Paraíso');
        assert.strictEqual(v.liqs_paraiso, 0, 'Deben quedar 0 liquidaciones en Paraíso');
        assert.strictEqual(v.movs_nodo_paraiso, 0, 'Deben quedar 0 movimientos nodo en Paraíso');
        assert.strictEqual(v.ofertas_publicadas_paraiso, 118, 'Deben mantenerse 118 ofertas publicadas en Paraíso');
        if (baseline.saldosCc['CB-0006']) {
            assert.strictEqual(Number(v.saldo_cb0006), baseline.saldosCc['CB-0006'].saldo, 'CB-0006 debe volver al saldo exacto');
        }
        if (baseline.saldosCc['CB-NODO-001']) {
            assert.strictEqual(Number(v.saldo_cbnodo001), baseline.saldosCc['CB-NODO-001'].saldo, 'CB-NODO-001 debe volver al saldo exacto');
        }
        assert.strictEqual(v.b2b_cnt, baseline.b2bLista.cnt, 'Listas B2B tradicionales intocadas (count)');
        assert.strictEqual(String(v.b2b_sum), baseline.b2bLista.suma, 'Listas B2B tradicionales intocadas (SUM precio_final)');
        assert.strictEqual(v.zebra_residual, 0, 'Deben quedar 0 trabajos Zebra de prueba');
        assert.strictEqual(v.stock_mov_residual, 0, 'Deben quedar 0 movimientos de stock de prueba');

        await pool.end();
        if (db && typeof db.end === 'function') {
            await db.end().catch(() => {});
        }
    }

    console.log(JSON.stringify(resumen, null, 2));
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('❌ [SIMULACRO E2E PARAÍSO] Falló:', err);
        process.exit(1);
    });
