'use strict';

/**
 * Test E2E — Empaque en Mesa de Armado, Política por Nodo, Reversión Stock
 * y Lote Agrupado ET-LAMDA al CMD-OFF.
 * 100% SOLO LABORATORIO (`DB_NAME=etiquetas_pruebas`, `LAMDA_MODO_LABORATORIO=true`).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLab = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbName !== 'etiquetas_pruebas' || modoLab !== 'true') {
    console.error('❌ [TEST-EMPAQUE] Bloqueado por seguridad: requiere DB_NAME=etiquetas_pruebas y LAMDA_MODO_LABORATORIO=true.');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');

const PROD_URL = 'http://127.0.0.1:3002';
const GW_URL = 'http://127.0.0.1:3005';
const TEL_TEST = '5492219988123';

async function httpJson(url, method = 'GET', body = null, headers = {}) {
    const h = { ...headers };
    if (body !== null && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const r = await fetch(url, {
        method,
        headers: h,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}
    return { status: r.status, text, json };
}

async function main() {
    console.log('🧪 [TEST-EMPAQUE] Iniciando verificación E2E contra :3002 y :3005 (etiquetas_pruebas)...');

    const createdPedidos = [];
    const createdPresupuestos = [];
    const createdZebraIds = [];
    let tempIngGestorId = null;
    let pulphaId = null;
    let pulphaConfigOriginal = null;
    let mansoId = null;
    let mansoConfigOriginal = null;
    let stock199Original = null;
    let ccPulphaPreTest = null;

    try {
        // Pre-condición: leer Pulpha, su cuenta corriente y stock inicial de id=199
        const pulRow = (await db.query(
            `SELECT id, slug, gestor_token, codigo_bunker_cliente, cliente_operativo_id, config_empaque
             FROM public.nodos_maestro
             WHERE LOWER(slug) = 'pulpha'
             LIMIT 1`
        )).rows[0];
        assert(pulRow, 'Debe existir nodo pulpha en etiquetas_pruebas');
        pulphaId = Number(pulRow.id);
        pulphaConfigOriginal = pulRow.config_empaque ? JSON.parse(JSON.stringify(pulRow.config_empaque)) : {};

        const ccRow = (await db.query(
            `SELECT id, saldo FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
            [pulRow.codigo_bunker_cliente]
        )).rows[0];
        if (ccRow) {
            ccPulphaPreTest = { id: Number(ccRow.id), saldo: ccRow.saldo };
        }

        const ing199Pre = (await db.query(
            `SELECT id, codigo, nombre, rol_ingrediente, es_insumo, es_envase_fraccionamiento,
                    habilitado_solicitud_nodos, stock_actual, costo_patron
             FROM public.ingredientes
             WHERE id = 199
             LIMIT 1`
        )).rows[0];
        assert(ing199Pre, 'Debe existir ingrediente id=199');
        stock199Original = Number(ing199Pre.stock_actual || 0);
        const zebraPreStart = Number((await db.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.zebra_print_queue`)).rows[0].m);

        // =========================================================================
        // 1. Saneamiento Insumo id=199 & GET /api/produccion/insumos-empaque
        // =========================================================================
        assert.strictEqual(ing199Pre.nombre, 'Bolsa papel madera 38 x 25,5 cm', 'Nombre saneado de id=199');
        assert.strictEqual(Number(ing199Pre.codigo), 98300928, 'Código 98300928 intacto');
        assert.strictEqual(ing199Pre.rol_ingrediente, 'INSUMO_EMPAQUE', 'rol_ingrediente = INSUMO_EMPAQUE');
        assert.strictEqual(Boolean(ing199Pre.es_insumo), true, 'es_insumo = true');
        assert.strictEqual(Boolean(ing199Pre.es_envase_fraccionamiento), false, 'es_envase_fraccionamiento = false');
        assert.strictEqual(Boolean(ing199Pre.habilitado_solicitud_nodos), false, 'habilitado_solicitud_nodos = false');
        assert.strictEqual(Number(ing199Pre.costo_patron), 300, 'costo_patron neto = 300.00');

        const solicGestor = await nodosService.obtenerCatalogoIngredientesSolicitablesGestor();
        assert(!solicGestor.some(x => Number(x.id) === 199), 'id=199 no debe aparecer en obtenerCatalogoIngredientesSolicitablesGestor');

        const insEmpProd = await httpJson(`${PROD_URL}/api/produccion/insumos-empaque`);
        assert.strictEqual(insEmpProd.status, 200, `GET /insumos-empaque :3002 devolvió ${insEmpProd.status}`);
        const insProdItems = insEmpProd.json?.data || insEmpProd.json?.items || [];
        assert(insProdItems.some(x => Number(x.id) === 199), 'id=199 debe aparecer en GET :3002 /insumos-empaque');

        const insEmpGw = await httpJson(`${GW_URL}/api/produccion/insumos-empaque`);
        assert.strictEqual(insEmpGw.status, 200, `GET /insumos-empaque :3005 devolvió ${insEmpGw.status}`);
        const insGwItems = insEmpGw.json?.data || insEmpGw.json?.items || [];
        assert(insGwItems.some(x => Number(x.id) === 199), 'id=199 debe aparecer en GET :3005 /insumos-empaque');
        console.log('✅ [1/5] Insumo id=199 saneado, excluido de solicitud gestores y expuesto en /insumos-empaque (:3002 y :3005).');

        // =========================================================================
        // 2. Pulpha (LAMDA_ESTANDAR, FIJO_PRUDENCIAL, $300 + 21% = $363)
        // =========================================================================
        const portalPul = await httpJson(`${GW_URL}/api/produccion/nodos/portal/pulpha`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPul.status, 200);
        const ofertasPulOrdenadas = (portalPul.json?.ofertas_publicadas || [])
            .filter(o => !o.es_combo && Number(o.stock_disponible || 0) >= 1)
            .sort((a, b) => Number(b.stock_disponible || 0) - Number(a.stock_disponible || 0));
        const ofertaPul = ofertasPulOrdenadas[0] || (portalPul.json?.ofertas_publicadas || [])[0];
        assert(ofertaPul && Number(ofertaPul.stock_disponible || 0) >= 5, `Debe haber oferta publicada con stock >= 5 en Pulpha (disponible=${ofertaPul?.stock_disponible})`);

        // Asegurar configuración estándar esperada antes de testear escenario 2
        const putCfgStd = await httpJson(`${PROD_URL}/api/produccion/nodos/${pulphaId}/config-empaque`, 'PUT', {
            modalidad: 'LAMDA_ESTANDAR',
            insumo_id: 199,
            criterio_cobro: 'FIJO_PRUDENCIAL',
            costo_unitario_neto: 300,
            alicuota_iva_pct: 21
        });
        assert.strictEqual(putCfgStd.status, 200, `PUT config-empaque falló: ${putCfgStd.text}`);

        // Helper para crear un pedido confirmado en Pulpha listo en Armar_Pedido
        const crearPedidoPulphaArmar = async (modalidad = 'PAQUETERIA_DOMICILIO') => {
            const extraPostal = modalidad === 'PAQUETERIA_DOMICILIO' ? {
                latitud: -34.9205,
                longitud: -57.9536,
                gps_origen: 'VECINO_PIN_MAPA',
                domicilio_alias: 'Casa',
                domicilio_icono: 'CASA',
                franja_codigo: 'TARDE',
                postal: {
                    opcion_id: 'RUTA_LOCAL_ABIERTA:0',
                    operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                    modalidad_postal: 'DOMICILIO',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 50',
                    altura: '321',
                    latitud: -34.9205,
                    longitud: -57.9536
                }
            } : {};
            const pRes = await nodosService.crearPedidoVecinoTienda('pulpha', {
                vecino_nombre: 'Test Empaque Pulpha',
                vecino_telefono: TEL_TEST,
                modalidad_entrega: modalidad,
                medio_pago: 'TRANSFERENCIA',
                ...extraPostal,
                items: [{ oferta_id: ofertaPul.oferta_id, cantidad: 1 }]
            });
            const pid = Number(pRes.pedido.id);
            createdPedidos.push(pid);
            await db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET estado_pago = 'CONCILIADO_BANCO_LAMDA',
                     impactado_cta_cte_pago = true,
                     reserva_stock_estado = 'CONFIRMADA',
                     estado_operativo = 'EN_PREPARACION',
                     secuencia_operativa_lamda = 'Imprimir'
                 WHERE id = $1`,
                [pid]
            );
            await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: pulRow.cliente_operativo_id });
            const mir = (await db.query(`SELECT codigo_pedido, presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid])).rows[0];
            assert(mir?.presupuesto_id_local, 'Debe generar presupuesto_id_local');
            const presId = Number(mir.presupuesto_id_local);
            createdPresupuestos.push(presId);
            // Pasar a Armar_Pedido (simula hoja impresa)
            const stepArmar = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(presId)],
                nueva_secuencia: 'Armar_Pedido'
            });
            assert.strictEqual(stepArmar.status, 200, `Armar_Pedido falló: ${stepArmar.text}`);
            return { pid, presId, codigo_pedido: mir.codigo_pedido };
        };

        const mansoRow = (await db.query(
            `SELECT id, cliente_operativo_id, config_empaque
             FROM public.nodos_maestro
             WHERE LOWER(slug) = 'manso'
             LIMIT 1`
        )).rows[0];
        if (mansoRow && mansoRow.id) {
            mansoId = Number(mansoRow.id);
            mansoConfigOriginal = mansoRow.config_empaque ? JSON.parse(JSON.stringify(mansoRow.config_empaque)) : {};
        }

        // 2A. Pedido individual en Manso (Correo Argentino: no auto-debita CC en Pedido_Listo) para validar deducción + rollback 100% completo (stock + NPV)
        if (mansoRow && mansoRow.id) {
            await httpJson(`${PROD_URL}/api/produccion/nodos/${mansoId}/config-empaque`, 'PUT', {
                modalidad: 'LAMDA_ESTANDAR',
                insumo_id: 199,
                criterio_cobro: 'FIJO_PRUDENCIAL',
                costo_unitario_neto: 300,
                alicuota_iva_pct: 21
            });
            const portalMan = await httpJson(`${GW_URL}/api/produccion/nodos/portal/manso`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
            const ofertaMan = (portalMan.json?.ofertas_publicadas || []).find(o => !o.es_combo && Number(o.stock_disponible || 0) >= 2)
                || (portalMan.json?.ofertas_publicadas || []).find(o => Number(o.stock_disponible || 0) >= 1);
            assert(ofertaMan, 'Debe haber oferta con stock en manso');
            const pManRes = await nodosService.crearPedidoVecinoTienda('manso', {
                vecino_nombre: 'Test Empaque Pulpha',
                vecino_telefono: TEL_TEST,
                destinatario_dni: '30123456',
                vecino_email: 'test.empaque@example.com',
                modalidad_entrega: 'PAQUETERIA_DOMICILIO',
                medio_pago: 'TRANSFERENCIA',
                codigo_postal: '1900',
                postal: {
                    destinatario_dni: '30123456',
                    operador_postal: 'CORREO_ARGENTINO',
                    modalidad_postal: 'DOMICILIO',
                    codigo_postal: '1900',
                    provincia_codigo: 'AR-B',
                    provincia_nombre: 'Buenos Aires',
                    localidad_nombre: 'La Plata',
                    calle: 'Calle 12',
                    altura: '850'
                },
                items: [{ oferta_id: ofertaMan.oferta_id, cantidad: 1 }]
            });
            const pid2A = Number(pManRes.pedido.id);
            createdPedidos.push(pid2A);
            await db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET estado_pago = 'CONCILIADO_BANCO_LAMDA',
                     impactado_cta_cte_pago = true,
                     reserva_stock_estado = 'CONFIRMADA',
                     estado_operativo = 'EN_PREPARACION',
                     secuencia_operativa_lamda = 'Imprimir'
                 WHERE id = $1`,
                [pid2A]
            );
            await nodosService.sincronizarNodosConCircuitoOperativoLamda(null, { clienteOperativoId: mansoRow.cliente_operativo_id });
            const mir2A = (await db.query(`SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid2A])).rows[0];
            const pres2A = Number(mir2A.presupuesto_id_local);
            createdPresupuestos.push(pres2A);
            await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(pres2A)],
                nueva_secuencia: 'Armar_Pedido'
            });
            const close2A = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(pres2A)],
                nueva_secuencia: 'Pedido_Listo',
                empaque_bolsas_cantidad: 1,
                origen_cierre: 'VERIFICACION_CONTINUA'
            });
            assert.strictEqual(close2A.status, 200, `Pedido_Listo 2A falló: ${close2A.text}`);

            const stkPost2A = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
            assert.strictEqual(stkPost2A, stock199Original - 1, `Stock id=199 debe bajar en 1 (${stock199Original} -> ${stock199Original - 1})`);
            const npv2A = (await db.query(`SELECT empaque_modalidad, empaque_cantidad_usada, empaque_cantidad_facturada, costo_empaque_neto, iva_empaque, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid2A])).rows[0];
            assert.strictEqual(npv2A.empaque_modalidad, 'LAMDA_ESTANDAR');
            assert.strictEqual(Number(npv2A.empaque_cantidad_usada), 1);
            assert.strictEqual(Number(npv2A.costo_empaque_lamda), 363);

            // Rollback a Armar_Pedido (idempotente)
            const rb1 = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(pres2A)],
                nueva_secuencia: 'Armar_Pedido'
            });
            assert.strictEqual(rb1.status, 200);
            const stkPostRb = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
            assert.strictEqual(stkPostRb, stock199Original, 'Rollback a Armar_Pedido debe restaurar stock atomically');
            const empRegAfterRb = (await db.query(`SELECT id FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = $1`, [pres2A])).rows;
            assert.strictEqual(empRegAfterRb.length, 0, 'Rollback debe eliminar registro de presupuestos_empaques_insumos');
            const npv2ARb = (await db.query(`SELECT empaque_modalidad, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pid2A])).rows[0];
            assert.strictEqual(npv2ARb.empaque_modalidad, null);
            assert.strictEqual(Number(npv2ARb.costo_empaque_lamda), 0);

            const rb2 = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(pres2A)],
                nueva_secuencia: 'Armar_Pedido'
            });
            assert.strictEqual(rb2.status, 200);
            const stkPostRb2 = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
            assert.strictEqual(stkPostRb2, stock199Original, 'Segundo rollback debe ser idempotente');
        }

        // 2B. Pedido PAQUETERIA_DOMICILIO (SOLO_RUTA_LOCAL) en Pulpha con CMD-BOLSA-1 -> descuenta 1 stock + debita CC CB-NODO-005 con $363
        const ped2B = await crearPedidoPulphaArmar('PAQUETERIA_DOMICILIO');
        const close2B = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(ped2B.presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 1,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        assert.strictEqual(close2B.status, 200);
        const stkPost2B = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        assert.strictEqual(stkPost2B, stock199Original - 1, 'Pedido Pulpha debe descontar 1 bolsa de id=199');
        const npv2B = (await db.query(`SELECT estado_operativo, debito_cta_cte_registrado, movimiento_cc_id, costo_empaque_neto, iva_empaque, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped2B.pid])).rows[0];
        assert.strictEqual(npv2B.estado_operativo, 'LISTO_RUTA_LAMDA', 'Pulpha local debe pasar a LISTO_RUTA_LAMDA');
        assert.strictEqual(Boolean(npv2B.debito_cta_cte_registrado), true);
        assert(npv2B.movimiento_cc_id, 'Debe registrar movimiento CC CB-NODO-005');
        assert.strictEqual(Number(npv2B.costo_empaque_neto), 300);
        assert.strictEqual(Number(npv2B.iva_empaque), 63);
        assert.strictEqual(Number(npv2B.costo_empaque_lamda), 363);
        const ccMov2B = (await db.query(`SELECT metadatos FROM public.factura_cuenta_corriente_movimientos WHERE id = $1`, [npv2B.movimiento_cc_id])).rows[0];
        assert.strictEqual(Number(ccMov2B?.metadatos?.costo_empaque_lamda || 0), 363, 'Movimiento CB-NODO-005 debe incluir $363 de empaque');

        // 2C. CMD-SIN-BOLSA (cantidad 0) bajo FIJO_PRUDENCIAL -> 0 stock descontado pero $363 prudencial; bajo CONSUMO_REAL -> $0
        const stkBefore2C = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        const ped2C = await crearPedidoPulphaArmar('PAQUETERIA_DOMICILIO');
        const close2C = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(ped2C.presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 0,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        assert.strictEqual(close2C.status, 200);
        const stkAfter2C = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
        assert.strictEqual(stkAfter2C, stkBefore2C, 'CMD-SIN-BOLSA no descuenta stock de id=199');
        const npv2C = (await db.query(`SELECT empaque_cantidad_usada, empaque_cantidad_facturada, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped2C.pid])).rows[0];
        assert.strictEqual(Number(npv2C.empaque_cantidad_usada), 0);
        assert.strictEqual(Number(npv2C.empaque_cantidad_facturada), 1, 'FIJO_PRUDENCIAL factura 1 aunque no se use bolsa');
        assert.strictEqual(Number(npv2C.costo_empaque_lamda), 363);

        await httpJson(`${PROD_URL}/api/produccion/nodos/${pulphaId}/config-empaque`, 'PUT', {
            modalidad: 'LAMDA_ESTANDAR',
            insumo_id: 199,
            criterio_cobro: 'CONSUMO_REAL',
            costo_unitario_neto: 300,
            alicuota_iva_pct: 21
        });
        const ped2D = await crearPedidoPulphaArmar('PAQUETERIA_DOMICILIO');
        await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(ped2D.presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 0,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        const npv2D = (await db.query(`SELECT empaque_cantidad_facturada, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped2D.pid])).rows[0];
        assert.strictEqual(Number(npv2D.empaque_cantidad_facturada), 0, 'CONSUMO_REAL factura 0 si empaque_bolsas_cantidad=0');
        assert.strictEqual(Number(npv2D.costo_empaque_lamda), 0);
        console.log('✅ [2/5] Flujo Pulpha LAMDA_ESTANDAR ($363 CC), rollback idempotente y FIJO_PRUDENCIAL vs CONSUMO_REAL verificados.');

        // =========================================================================
        // 3. PROPIO_GESTOR + Auditoría estricta 0-"LAMDA" en /gestor/pulpha
        // =========================================================================
        const codTemp = 9999000 + Math.floor(Math.random() * 900);
        const insProp = (await db.query(
            `INSERT INTO public.ingredientes (
                codigo, nombre, unidad_medida, costo_patron, stock_actual, es_insumo,
                es_envase_fraccionamiento, habilitado_solicitud_nodos, rol_ingrediente, activo
             ) VALUES ($1, $2, 'unidad', 0.00, 50, true, false, false, 'INSUMO_EMPAQUE', true)
             RETURNING id, stock_actual`,
            [codTemp, 'Bolsa Propia Test Gestor Pulpha']
        )).rows[0];
        tempIngGestorId = Number(insProp.id);

        const putPropio = await httpJson(`${PROD_URL}/api/produccion/nodos/${pulphaId}/config-empaque`, 'PUT', {
            modalidad: 'PROPIO_GESTOR',
            insumo_id: tempIngGestorId,
            criterio_cobro: 'FIJO_PRUDENCIAL',
            costo_unitario_neto: 999, // El backend debe forzar $0 en PROPIO_GESTOR
            alicuota_iva_pct: 21
        });
        assert.strictEqual(putPropio.status, 200, `PUT PROPIO_GESTOR falló: ${putPropio.text}`);
        assert.strictEqual(Number(putPropio.json?.config_empaque?.costo_unitario_neto), 0, 'PROPIO_GESTOR debe forzar neto = 0');

        const ped3 = await crearPedidoPulphaArmar('PAQUETERIA_DOMICILIO');
        const close3 = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
            presupuestos_ids: [String(ped3.presId)],
            nueva_secuencia: 'Pedido_Listo',
            empaque_bolsas_cantidad: 1,
            origen_cierre: 'VERIFICACION_CONTINUA'
        });
        assert.strictEqual(close3.status, 200);
        const stkPropPost = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = $1`, [tempIngGestorId])).rows[0].stock_actual);
        assert.strictEqual(stkPropPost, 49, 'Insumo propio del Gestor debe descontar 1 (50 -> 49)');
        const npv3 = (await db.query(`SELECT empaque_modalidad, costo_empaque_lamda FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped3.pid])).rows[0];
        assert.strictEqual(npv3.empaque_modalidad, 'PROPIO_GESTOR');
        assert.strictEqual(Number(npv3.costo_empaque_lamda), 0, 'Cargo al gestor por PROPIO_GESTOR debe ser $0.00');

        // Verificar portal gestor autenticado (?vista=gestor&t=gestor_token) con 0 ocurrencias de "LAMDA" en empaque_politica
        const portalPropGw = await httpJson(`${GW_URL}/api/produccion/nodos/portal/pulpha?vista=gestor&t=${encodeURIComponent(pulRow.gestor_token)}`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPropGw.status, 200);
        const polEmp = portalPropGw.json?.nodo?.empaque_politica;
        assert(polEmp && polEmp.modalidad === 'PROPIO_GESTOR', 'empaque_politica debe estar presente con modalidad PROPIO_GESTOR en vista gestor');
        assert.strictEqual(/lamda/i.test(JSON.stringify(polEmp)), false, `empaque_politica no puede contener "LAMDA": ${JSON.stringify(polEmp)}`);
        assert.strictEqual(portalPropGw.json?.nodo?.config_empaque, undefined, 'config_empaque crudo no debe exponerse en portal gestor');

        // Confirmar que en vista pública de tienda (sin token gestor) tampoco se filtra config_empaque
        const portalPubSinToken = await httpJson(`${GW_URL}/api/produccion/nodos/portal/pulpha`, 'GET', null, { 'X-Forwarded-Host': 'tienda.lamdaser.com' });
        assert.strictEqual(portalPubSinToken.status, 200);
        assert.strictEqual(portalPubSinToken.json?.nodo?.config_empaque, undefined, 'config_empaque crudo no debe exponerse al comprador final');
        assert.strictEqual(portalPubSinToken.json?.nodo?.empaque_politica, undefined, 'empaque_politica interna no se expone al comprador final');

        // Verificar también la tarjeta nueva en nodo-panel-gestor.html
        const gestorHtml = fs.readFileSync(path.resolve(__dirname, '../src/produccion/pages/nodo-panel-gestor.html'), 'utf8');
        const cardMatch = gestorHtml.match(/const cardPoliticaEmpaque =[\s\S]*?: '';/);
        assert(cardMatch, 'Debe existir cardPoliticaEmpaque en nodo-panel-gestor.html');
        assert.strictEqual(/lamda/i.test(cardMatch[0]), false, 'La tarjeta cardPoliticaEmpaque de nodo-panel-gestor.html no debe contener "LAMDA"');
        console.log('✅ [3/5] PROPIO_GESTOR ($0, stock propio) y 0-"LAMDA" en portal + nodo-panel-gestor.html verificados.');

        // =========================================================================
        // 4. Lote ET-LAMDA al CMD-OFF para 3 pedidos tradicionales de LAMDA
        // =========================================================================
        const cliTrad = (await db.query(`SELECT cliente_id FROM public.clientes WHERE cliente_id < 9000 ORDER BY cliente_id ASC LIMIT 1`)).rows[0];
        assert(cliTrad, 'Debe existir cliente tradicional');
        const skuSimple = ofertaPul.sku_nodo;
        const tsBatch = Date.now();
        const tradPresIds = [];
        const zebraPreBatch = Number((await db.query(`SELECT COALESCE(MAX(id), 0) AS m FROM public.zebra_print_queue`)).rows[0].m);

        for (let i = 1; i <= 3; i++) {
            const ext = `TEST-TRD-EMP-${tsBatch}-${i}`;
            const ins = (await db.query(
                `INSERT INTO public.presupuestos (id_presupuesto_ext, id_cliente, fecha, estado, secuencia, activo, estado_logistico)
                 VALUES ($1, $2, CURRENT_DATE, 'Presupuesto/Orden', 'Armar_Pedido', true, 'PENDIENTE')
                 RETURNING id`,
                [ext, String(cliTrad.cliente_id)]
            )).rows[0];
            const tid = Number(ins.id);
            tradPresIds.push(tid);
            createdPresupuestos.push(tid);
            await db.query(
                `INSERT INTO public.presupuestos_detalles (id_presupuesto, id_presupuesto_ext, articulo, cantidad)
                 VALUES ($1, $2, $3, 1)`,
                [tid, ext, skuSimple]
            );
            const cTrad = await httpJson(`${PROD_URL}/api/produccion/actualizar-secuencia`, 'POST', {
                presupuestos_ids: [String(tid)],
                nueva_secuencia: 'Pedido_Listo',
                origen_cierre: 'VERIFICACION_CONTINUA'
            });
            assert.strictEqual(cTrad.status, 200);
        }

        const zMid = (await db.query(`SELECT id FROM public.zebra_print_queue WHERE id > $1`, [zebraPreBatch])).rows;
        assert.strictEqual(zMid.length, 0, 'Cerrar pedidos tradicionales en VERIFICACION_CONTINUA NO debe disparar etiquetas Zebra individuales');

        // Disparo agrupado al finalizar con CMD-OFF
        const loteRes = await httpJson(`${PROD_URL}/api/produccion/etiquetas/lamda-manual`, 'POST', {
            textoPrincipal: 'LAMDA',
            textoSecundario: '221-6615746',
            cantidad: 3,
            origen: 'VERIFICACION_CONTINUA_CMD_OFF'
        });
        assert.strictEqual(loteRes.status, 200, `POST /etiquetas/lamda-manual falló: ${loteRes.text}`);
        assert.strictEqual(Number(loteRes.json?.cantidad_etiquetas), 3);
        assert.strictEqual(Number(loteRes.json?.filas_rollo), 2, '3 etiquetas deben consumir ceil(3/2) = 2 filas');

        const zPostBatch = (await db.query(`SELECT id, estado, tipo_etiqueta, zpl_payload FROM public.zebra_print_queue WHERE id > $1 ORDER BY id ASC`, [zebraPreBatch])).rows;
        assert.strictEqual(zPostBatch.length, 1, 'El disparo agrupado al CMD-OFF debe generar exactamente 1 job en zebra_print_queue');
        createdZebraIds.push(Number(zPostBatch[0].id));
        assert.strictEqual(zPostBatch[0].estado, 'BLOQUEADA_LABORATORIO', 'En Laboratorio debe quedar bloqueado en BLOQUEADA_LABORATORIO');
        const zplLote = String(zPostBatch[0].zpl_payload || '');
        const bloquesXa = (zplLote.match(/\^XA/g) || []).length;
        const logosGfa = (zplLote.match(/\^GFA/g) || []).length;
        assert.strictEqual(bloquesXa, 2, `Lote de 3 etiquetas debe contener exactamente 2 bloques ^XA..^XZ (obtenido: ${bloquesXa})`);
        assert.strictEqual(logosGfa, 3, `Lote de 3 etiquetas debe contener exactamente 3 logos ^GFA (fila 2 impar solo izquierda) (obtenido: ${logosGfa})`);
        console.log('✅ [4/5] Acumulación 0-Zebra en cierres tradicionales + lote agrupado CMD-OFF (cantidad=3 => 2 bloques ^XA, 3 ^GFA) verificado.');

        // =========================================================================
        // 5. Stickers Zebra de Comandos de Mesa
        // =========================================================================
        const stkMesaRes = await httpJson(`${PROD_URL}/api/produccion/etiquetas/comandos-mesa`, 'POST', { incluir_on_off: true });
        assert.strictEqual(stkMesaRes.status, 200, `POST /etiquetas/comandos-mesa falló: ${stkMesaRes.text}`);
        const zMesa = (await db.query(
            `SELECT id, zpl_payload FROM public.zebra_print_queue WHERE id > $1 AND tipo_etiqueta = 'COMANDOS_MESA_ARMADO' ORDER BY id DESC LIMIT 1`,
            [zebraPreBatch]
        )).rows[0];
        if (zMesa) createdZebraIds.push(Number(zMesa.id));
        const zplCmd = String(stkMesaRes.json?.zpl || zMesa?.zpl_payload || '');
        for (const cmd of ['CMD-BOLSA-1', 'CMD-BOLSA-2', 'CMD-SIN-BOLSA', 'CMD-ON', 'CMD-OFF', '98300928']) {
            assert(zplCmd.includes(cmd), `ZPL de comandos de mesa debe incluir código ${cmd}`);
        }
        console.log('✅ [5/5] Stickers de comandos de mesa ZPL verificados (CMD-BOLSA-1/2, CMD-SIN-BOLSA, CMD-ON, CMD-OFF, 98300928).');

        console.log('🎉 [TEST-EMPAQUE] TODOS LOS ESCENARIOS E2E PASARON AL 100%.');
    } finally {
        // Restaurar configuración original de Pulpha y Manso
        if (pulphaId && pulphaConfigOriginal) {
            await db.query(
                `UPDATE public.nodos_maestro SET config_empaque = $2::jsonb WHERE id = $1`,
                [pulphaId, JSON.stringify(pulphaConfigOriginal)]
            ).catch(() => {});
        }
        if (mansoId && mansoConfigOriginal) {
            await db.query(
                `UPDATE public.nodos_maestro SET config_empaque = $2::jsonb WHERE id = $1`,
                [mansoId, JSON.stringify(mansoConfigOriginal)]
            ).catch(() => {});
        }
        // Limpiar zebra_print_queue generados por este test
        if (createdZebraIds.length > 0) {
            await db.query(`DELETE FROM public.zebra_print_queue WHERE id = ANY($1::int[])`, [createdZebraIds]).catch(() => {});
        }
        await db.query(`DELETE FROM public.zebra_print_queue WHERE descripcion ILIKE '%Test Empaque Pulpha%'`).catch(() => {});
        // Limpiar movimientos y stock de presupuestos temporales
        if (createdPresupuestos.length > 0) {
            const empRows = (await db.query(
                `SELECT movimiento_ingrediente_id FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`,
                [createdPresupuestos]
            ).catch(() => ({ rows: [] }))).rows;
            const movIds = empRows.map(r => Number(r.movimiento_ingrediente_id)).filter(Boolean);
            await db.query(`DELETE FROM public.presupuestos_empaques_insumos WHERE presupuesto_id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
            if (movIds.length > 0) {
                await db.query(`DELETE FROM public.ingredientes_movimientos WHERE id = ANY($1::int[])`, [movIds]).catch(() => {});
            }
        }
        if (createdPedidos.length > 0) {
            const cods = (await db.query(
                `SELECT codigo_pedido, movimiento_cc_id FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`,
                [createdPedidos]
            ).catch(() => ({ rows: [] }))).rows;
            const codsArr = cods.map(r => r.codigo_pedido).filter(Boolean);
            const movCcIds = cods.map(r => Number(r.movimiento_cc_id)).filter(Boolean);
            if (codsArr.length > 0) {
                await db.query(`DELETE FROM public.stock_ventas_movimientos WHERE referencia_pedido_codigo = ANY($1::text[])`, [codsArr]).catch(() => {});
            }
            if (movCcIds.length > 0) {
                await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE id = ANY($1::int[])`, [movCcIds]).catch(() => {});
            }
            await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
            await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])`, [createdPedidos]).catch(() => {});
        }
        if (createdPresupuestos.length > 0) {
            const exts = (await db.query(
                `SELECT id_presupuesto_ext FROM public.presupuestos WHERE id = ANY($1::int[])`,
                [createdPresupuestos]
            ).catch(() => ({ rows: [] }))).rows.map(r => r.id_presupuesto_ext).filter(Boolean);
            if (exts.length > 0) {
                await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto_ext = ANY($1::text[])`, [exts]).catch(() => {});
            }
            await db.query(`DELETE FROM public.presupuestos WHERE id = ANY($1::int[])`, [createdPresupuestos]).catch(() => {});
        }
        if (tempIngGestorId) {
            await db.query(`DELETE FROM public.ingredientes_movimientos WHERE ingrediente_id = $1`, [tempIngGestorId]).catch(() => {});
            await db.query(`DELETE FROM public.ingredientes WHERE id = $1`, [tempIngGestorId]).catch(() => {});
        }
        if (ccPulphaPreTest) {
            await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $2 WHERE id = $1`, [ccPulphaPreTest.id, ccPulphaPreTest.saldo]).catch(() => {});
        }
        await db.query(`DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219988123'))`, [TEL_TEST]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp IN ($1, '2219988123')`, [TEL_TEST]).catch(() => {});

        // Verificación final de limpieza
        if (stock199Original !== null) {
            const stkFinal = Number((await db.query(`SELECT stock_actual FROM public.ingredientes WHERE id = 199`)).rows[0].stock_actual);
            if (stkFinal !== stock199Original) {
                await db.query(`UPDATE public.ingredientes SET stock_actual = $1 WHERE id = 199`, [stock199Original]).catch(() => {});
            }
        }
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-EMPAQUE] FALLÓ:', err);
    process.exit(1);
});
