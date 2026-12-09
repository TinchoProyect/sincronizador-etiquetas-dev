'use strict';

/**
 * Suite Exhaustiva E2E — Switch de Validación Manual de Pago ("Llave con Tapa de Seguridad")
 * -----------------------------------------------------------------------------------------
 * 100% SOLO LABORATORIO (`LAMDA_MODO_LABORATORIO=true`, `DB_NAME=etiquetas_pruebas`).
 * Valida punta a punta contra Gateway (:3005), Producción/Nodos (:3002) y Presupuestos (:3003).
 */

const assert = require('assert');
const path = require('path');

try {
    require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
} catch (_) {}

const dbNameActual = String(process.env.DB_NAME || '').trim().toLowerCase();
const modoLabActual = String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase();
if (dbNameActual !== 'etiquetas_pruebas' || modoLabActual !== 'true') {
    console.error('❌ [TEST-VAL-MANUAL] Bloqueado por seguridad: requiere LAMDA_MODO_LABORATORIO="true" y DB_NAME="etiquetas_pruebas".');
    process.exit(1);
}

const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const recibosService = require('../src/produccion/services/nodosRecibosMarcaBlancaService');

const GW_URL = 'http://127.0.0.1:3005';
const PROD_URL = 'http://127.0.0.1:3002';
const PRESU_URL = 'http://127.0.0.1:3003';
const SLUG_PULPHA = 'pulpha';
const TEL_TEST = '2215558899';
const PIN_LP = { lat: -34.9214, lng: -57.9545 };

function afirmarSinLamdaRecursivo(obj, ruta = 'root', ignorar = new Set()) {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
        assert.strictEqual(
            /\blamda\b/i.test(obj) || /lamda-lp/i.test(obj),
            false,
            `Violación Marca Blanca en ${ruta}: "${obj}"`
        );
        return;
    }
    if (Array.isArray(obj)) {
        obj.forEach((v, i) => afirmarSinLamdaRecursivo(v, `${ruta}[${i}]`, ignorar));
        return;
    }
    if (typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
            if (ignorar.has(k)) continue;
            assert.strictEqual(/\blamda\b/i.test(k), false, `Clave LAMDA en ${ruta}.${k}`);
            afirmarSinLamdaRecursivo(v, `${ruta}.${k}`, ignorar);
        }
    }
}

async function apiReq(baseUrl, method, urlPath, body = null, headersExtra = {}) {
    const headers = { 'Content-Type': 'application/json', ...headersExtra };
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers,
        body: body !== null ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = {};
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    return { status: res.status, json, headers: res.headers };
}

async function limpiarFixtures(pulphaId = null) {
    const pedRes = await db.query(
        `SELECT id, codigo_pedido, presupuesto_id_local, vecino_id FROM public.nodos_pedidos_vecinos WHERE vecino_telefono = $1`,
        [TEL_TEST]
    );
    for (const r of pedRes.rows) {
        if (r.presupuesto_id_local) {
            await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto = $1`, [r.presupuesto_id_local]).catch(() => {});
            await db.query(`DELETE FROM public.presupuestos WHERE id = $1`, [r.presupuesto_id_local]).catch(() => {});
        }
        if (r.codigo_pedido) {
            await db.query(`DELETE FROM public.presupuestos_detalles WHERE id_presupuesto IN (SELECT id FROM public.presupuestos WHERE id_presupuesto_ext = $1)`, [r.codigo_pedido]).catch(() => {});
            await db.query(`DELETE FROM public.presupuestos WHERE id_presupuesto_ext = $1`, [r.codigo_pedido]).catch(() => {});
        }
        await db.query(`DELETE FROM public.factura_cuenta_corriente_movimientos WHERE metadatos->>'pedido_id' = $1 OR descripcion LIKE $2`, [String(r.id), `%#${r.codigo_pedido}%`]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_items WHERE pedido_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_reservas_temporales_lineas WHERE pedido_id = $1`, [r.id]).catch(() => {});
        await db.query(`DELETE FROM public.nodos_pedidos_vecinos WHERE id = $1`, [r.id]).catch(() => {});
    }
    await db.query(
        `DELETE FROM public.nodos_tienda_carritos_activos WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`,
        [TEL_TEST]
    ).catch(() => {});
    await db.query(
        `DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id IN (SELECT id FROM public.nodos_vecinos WHERE telefono_whatsapp = $1)`,
        [TEL_TEST]
    ).catch(() => {});
    await db.query(`DELETE FROM public.nodos_vecinos WHERE telefono_whatsapp = $1`, [TEL_TEST]).catch(() => {});

    if (pulphaId) {
        // Garantizar llave apagada por defecto y recalcular cuenta corriente propia de Pulpha
        const pulRow = (await db.query(`SELECT modulos_activos, codigo_bunker_cliente FROM public.nodos_maestro WHERE id = $1`, [pulphaId])).rows[0];
        if (pulRow) {
            const mod = { ...(pulRow.modulos_activos || {}), permitir_validacion_pago_manual: false };
            await db.query(`UPDATE public.nodos_maestro SET modulos_activos = $1::jsonb WHERE id = $2`, [JSON.stringify(mod), pulphaId]);
            const ccRes = await db.query(`SELECT id FROM public.factura_cuentas_corrientes WHERE codigo_bunker_cliente = $1`, [pulRow.codigo_bunker_cliente]);
            for (const ccr of ccRes.rows) {
                const sRes = await db.query(
                    `SELECT COALESCE(SUM(CASE WHEN tipo_movimiento = 'DEBITO' THEN monto ELSE -monto END), 0)::numeric(14,2) AS saldo
                     FROM public.factura_cuenta_corriente_movimientos WHERE cuenta_corriente_id = $1`,
                    [ccr.id]
                );
                await db.query(`UPDATE public.factura_cuentas_corrientes SET saldo = $1 WHERE id = $2`, [sRes.rows[0].saldo, ccr.id]);
            }
        }
    }
}

async function main() {
    let pulphaId = null;
    console.log('🧪 [TEST-VAL-MANUAL] Iniciando suite E2E Switch Validación Manual de Pago...');

    try {
        const nodosRes = await db.query(`SELECT id, slug, perfil_operativo, modulos_activos, codigo_bunker_cliente, gestor_token FROM public.nodos_maestro WHERE activo = true ORDER BY id`);
        assert(nodosRes.rows.length > 0, 'Debe haber nodos activos en etiquetas_pruebas');

        for (const nr of nodosRes.rows) {
            const eff = nodosService.resolverModulosActivosNodo(nr);
            assert.strictEqual(eff.permitir_validacion_pago_manual, false, `Nodo ${nr.slug} debe iniciar con permitir_validacion_pago_manual = false`);
            if (String(nr.slug).toLowerCase() === SLUG_PULPHA) {
                pulphaId = Number(nr.id);
            }
        }
        assert(pulphaId, 'Debe existir nodo pulpha');
        const pulphaInfo = nodosRes.rows.find(x => Number(x.id) === pulphaId);
        let gestorToken = pulphaInfo.gestor_token;
        if (!gestorToken) {
            gestorToken = await nodosService.generarGestorTokenNodo(pulphaId);
        }

        await limpiarFixtures(pulphaId);
        console.log('✅ [1/8] Todos los nodos inician con permitir_validacion_pago_manual = false.');

        // 2. Obtener 1 oferta publicada de Pulpha vía Gateway :3005
        const portalPub = await apiReq(GW_URL, 'GET', `/api/produccion/nodos/portal/${SLUG_PULPHA}`);
        assert.strictEqual(portalPub.status, 200);
        const ofertasPub = portalPub.json.ofertas_publicadas || [];
        const oferta = ofertasPub.find(o => Number(o.stock_disponible ?? 10) >= 3) || ofertasPub[0];
        assert(oferta && oferta.oferta_id, 'Debe existir una oferta publicada en Pulpha');
        assert.strictEqual(portalPub.json.nodo?.permitir_validacion_pago_manual, undefined, 'Vista pública tienda no debe exponer flags de gestor');

        const cotRes = await apiReq(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/cotizar-envio`, {
            latitud: PIN_LP.lat,
            longitud: PIN_LP.lng,
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert.strictEqual(cotRes.status, 200);
        const op1 = (cotRes.json.opciones || [])[0];
        assert(op1, 'Debe haber opción de entrega local para Pulpha');

        // Crear Pedido #1 en Stand-by vía Gateway :3005
        const ped1Resp = await apiReq(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Amiga Prueba Lab',
            vecino_telefono: TEL_TEST,
            vecino_email: 'amiga.test@example.com',
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_LP.lat,
            longitud: PIN_LP.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            marcar_domicilio_default: true,
            franja_codigo: 'TARDE',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 12',
                altura: '850',
                latitud: PIN_LP.lat,
                longitud: PIN_LP.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(ped1Resp.status === 200 || ped1Resp.status === 201, `Crear pedido debe devolver 200/201: ${JSON.stringify(ped1Resp.json)}`);
        const ped1Id = Number(ped1Resp.json.pedido_id || ped1Resp.json.pedido?.id);
        const ped1Cod = ped1Resp.json.codigo_pedido || ped1Resp.json.pedido?.codigo_pedido;
        const ped1TrackToken = ped1Resp.json.tracking_token || ped1Resp.json.pedido?.tracking_token;
        assert(ped1Id && ped1Cod && ped1TrackToken);
        console.log(`✅ [2/8] Pedido Stand-by #${ped1Cod} (ID ${ped1Id}) creado vía Gateway :3005.`);

        // 3. Validar bloqueos HTTP 403 con switch OFF (por defecto)
        const blkGestorOff = await apiReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${pulphaId}/pedidos/${ped1Id}/validar-pago-manual`,
            { motivo_codigo: 'A_CUENTA_CONFIANZA', observacion: 'Intento sin llave' },
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(blkGestorOff.status, 403, `Gestor con switch OFF debe dar 403 (dio ${blkGestorOff.status})`);

        const blkPcOff = await apiReq(
            PROD_URL,
            'POST',
            `/api/produccion/nodos/pedidos/${ped1Id}/validar-pago-manual`,
            { motivo_codigo: 'A_CUENTA_CONFIANZA' }
        );
        assert.strictEqual(blkPcOff.status, 403, `PC Depósito con switch OFF debe dar 403 (dio ${blkPcOff.status})`);

        const blkHostPub = await apiReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/pedidos/${ped1Id}/validar-pago-manual`,
            { motivo_codigo: 'A_CUENTA_CONFIANZA' },
            { Host: 'tienda.lamdaser.com' }
        );
        assert.strictEqual(blkHostPub.status, 403, `Endpoint PC desde host público debe dar 403 (dio ${blkHostPub.status})`);

        // Confirmar que Presupuestos (:3003) y Tablero Depósito (:3002) ven flag false
        const presuOffRes = await apiReq(PRESU_URL, 'GET', '/api/presupuestos?estado=Standby');
        assert.strictEqual(presuOffRes.status, 200);
        const filaStandbyOff = (presuOffRes.json.data || presuOffRes.json || []).find(x => Number(x.nodo_pedido_id) === ped1Id);
        assert(filaStandbyOff, 'Pedido Stand-by debe figurar en :3003/api/presupuestos?estado=Standby');
        assert.strictEqual(Boolean(filaStandbyOff.nodo_permitir_validacion_pago_manual), false);

        const tabOffRes = await apiReq(PROD_URL, 'GET', '/api/produccion/nodos/deposito/tablero');
        assert.strictEqual(tabOffRes.status, 200);
        const ordOff = (tabOffRes.json.fulfillment_paqueteria?.ordenes || []).find(o => Number(o.id) === ped1Id);
        assert(ordOff, 'Pedido Stand-by debe figurar en /deposito/tablero');
        assert.strictEqual(ordOff.habilitado_armado, false);
        assert.strictEqual(ordOff.permitir_validacion_pago_manual, false);
        console.log('✅ [3/8] Switch OFF bloqueado (HTTP 403 en Gestor, PC y Host Público) + flags en false.');

        // 4. Encender llave por Gateway :3005 preservando el resto de la config de Pulpha
        const toggleOnRes = await apiReq(
            GW_URL,
            'PUT',
            `/api/produccion/nodos/gestor/${pulphaId}/config-logistica`,
            { permitir_validacion_pago_manual: true },
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(toggleOnRes.status, 200, `Toggle ON debe dar 200: ${JSON.stringify(toggleOnRes.json)}`);

        const portalGestorOn = await apiReq(
            GW_URL,
            'GET',
            `/api/produccion/nodos/portal/${SLUG_PULPHA}?vista=gestor`,
            null,
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(portalGestorOn.status, 200);
        assert.strictEqual(portalGestorOn.json.nodo?.permitir_validacion_pago_manual, true);
        assert.strictEqual(portalGestorOn.json.nodo?.modulos_activos?.permitir_validacion_pago_manual, true);
        assert.strictEqual(portalGestorOn.json.nodo?.modulos_activos?.ruta_local_captura_abierta, true, 'No debe pisar ruta_local_captura_abierta');
        assert.strictEqual(portalGestorOn.json.nodo?.cobertura_nacional_activa, false, 'No debe pisar cobertura_nacional_activa');

        const infoModalOn = await apiReq(PROD_URL, 'GET', `/api/produccion/nodos/pedidos/${ped1Id}/validacion-manual-info`);
        assert.strictEqual(infoModalOn.status, 200);
        assert.strictEqual(infoModalOn.json.permitir_validacion_pago_manual, true);
        assert.strictEqual(infoModalOn.json.codigo_pedido, ped1Cod);

        const presuOnRes = await apiReq(PRESU_URL, 'GET', '/api/presupuestos?estado=Standby');
        const filaStandbyOn = (presuOnRes.json.data || presuOnRes.json || []).find(x => Number(x.nodo_pedido_id) === ped1Id);
        assert.strictEqual(Boolean(filaStandbyOn?.nodo_permitir_validacion_pago_manual), true);
        console.log('✅ [4/8] Llave ON preservando config comercial + expuesta en Gestor, PC Presupuestos y Depósito.');

        // 5. Baselines financieros antes de validar manualmente
        const bankBefore = Number((await db.query(`SELECT COUNT(*)::int AS c FROM public.fin_movimientos_bancarios`)).rows[0].c);
        const cobrosBefore = Number((await db.query(`SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_cobros_banco`)).rows[0].c);
        const cb38Before = (await db.query(
            `SELECT cc.id, cc.saldo, (SELECT COUNT(*)::int FROM public.factura_cuenta_corriente_movimientos m WHERE m.cuenta_corriente_id = cc.id) AS movs
             FROM public.factura_cuentas_corrientes cc WHERE cc.codigo_bunker_cliente = 'CB-0038' LIMIT 1`
        )).rows[0];
        const cb05Before = (await db.query(
            `SELECT cc.id, cc.saldo FROM public.factura_cuentas_corrientes cc WHERE cc.codigo_bunker_cliente = $1 LIMIT 1`,
            [pulphaInfo.codigo_bunker_cliente]
        )).rows[0];

        // 6. Ejecutar validación manual vía Gateway :3005
        const obsTxt = 'Amiga - cobra Martín aparte';
        const valRes = await apiReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${pulphaId}/pedidos/${ped1Id}/validar-pago-manual`,
            { motivo_codigo: 'A_CUENTA_CONFIANZA', observacion: obsTxt },
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(valRes.status, 200, `Validar pago manual debe devolver 200: ${JSON.stringify(valRes.json)}`);
        assert.strictEqual(valRes.json.pago_confirmado, true);
        assert.strictEqual(valRes.json.validacion_pago_manual?.metodo_validacion, 'MANUAL_GESTOR');
        assert.strictEqual(valRes.json.validacion_pago_manual?.motivo_codigo, 'A_CUENTA_CONFIANZA');
        assert.strictEqual(valRes.json.validacion_pago_manual?.observacion, obsTxt);

        // Verificar BD: pedido, presupuesto espejo, extractos bancarios, CB-0038, auditoría signo = 0
        const pedPost = (await db.query(`SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1`, [ped1Id])).rows[0];
        assert.strictEqual(pedPost.impactado_cta_cte_pago, true);
        assert.strictEqual(pedPost.estado_pago, 'COBRADO_EFECTIVO_GESTOR');
        assert.strictEqual(pedPost.reserva_stock_estado, 'CONFIRMADA');
        assert.strictEqual(pedPost.reserva_stock_expira_at, null);
        assert.strictEqual(pedPost.estado_operativo, 'EN_PREPARACION');
        assert.strictEqual(pedPost.validacion_pago_manual_json?.metodo_validacion, 'MANUAL_GESTOR');
        assert.strictEqual(pedPost.validacion_pago_manual_json?.observacion, obsTxt);

        const presMirror = (await db.query(`SELECT estado, secuencia, activo FROM public.presupuestos WHERE id = $1`, [pedPost.presupuesto_id_local])).rows[0];
        assert(presMirror, 'Debe existir presupuesto espejo');
        assert.strictEqual(presMirror.estado, 'Presupuesto/Orden');
        assert.notStrictEqual(presMirror.secuencia, 'Standby', 'El presupuesto debe haber salido de Standby');
        assert.strictEqual(presMirror.activo, true);

        const bankAfter = Number((await db.query(`SELECT COUNT(*)::int AS c FROM public.fin_movimientos_bancarios`)).rows[0].c);
        const cobrosAfter = Number((await db.query(`SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_cobros_banco`)).rows[0].c);
        assert.strictEqual(bankAfter, bankBefore, 'NO debe insertar movimientos en fin_movimientos_bancarios');
        assert.strictEqual(cobrosAfter, cobrosBefore, 'NO debe insertar filas en nodos_pedidos_cobros_banco');

        const cb38After = (await db.query(
            `SELECT cc.saldo, (SELECT COUNT(*)::int FROM public.factura_cuenta_corriente_movimientos m WHERE m.cuenta_corriente_id = cc.id) AS movs
             FROM public.factura_cuentas_corrientes cc WHERE cc.id = $1`,
            [cb38Before.id]
        )).rows[0];
        assert.strictEqual(Number(cb38After.saldo), Number(cb38Before.saldo), 'Saldo de CB-0038 intacto');
        assert.strictEqual(Number(cb38After.movs), Number(cb38Before.movs), 'Movimientos de CB-0038 intactos');

        const cb05PostVal = (await db.query(`SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1`, [cb05Before.id])).rows[0];
        assert.strictEqual(Number(cb05PostVal.saldo), Number(cb05Before.saldo), 'CB-NODO-005 no inventa crédito bancario al validar manual');

        const movAudit = (await db.query(
            `SELECT * FROM public.nodos_movimientos_cta_cte WHERE pedido_vecino_id = $1 AND tipo_movimiento = 'VALIDACION_PAGO_MANUAL_GESTOR'`,
            [ped1Id]
        )).rows[0];
        assert(movAudit && Number(movAudit.signo) === 0, 'Debe registrar auditoría signo = 0 en nodos_movimientos_cta_cte');

        // Reintento duplicado -> HTTP 409 idempotente
        const dupRes = await apiReq(
            GW_URL,
            'POST',
            `/api/produccion/nodos/gestor/${pulphaId}/pedidos/${ped1Id}/validar-pago-manual`,
            { motivo_codigo: 'A_CUENTA_CONFIANZA' },
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(dupRes.status, 409, `Reintento sobre pedido ya pagado debe dar 409 (dio ${dupRes.status})`);
        console.log('✅ [5/8] Validación manual aplicada: out of Standby, 1x stock CONFIRMADA, 0 filas banco, CB-0038 intacto, 409 duplicado.');

        // 7. Mesa de Armado (/deposito/tablero) -> ZPL Marca Blanca -> Despacho Local -> Pool NL- + Débito CB-NODO-005
        const tabOnRes = await apiReq(PROD_URL, 'GET', '/api/produccion/nodos/deposito/tablero');
        const ordOn = (tabOnRes.json.fulfillment_paqueteria?.ordenes || []).find(o => Number(o.id) === ped1Id);
        assert(ordOn && ordOn.habilitado_armado === true && ordOn.pago_confirmado === true, 'Mesa de armado debe habilitar despacho');

        const zplRes = await apiReq(PROD_URL, 'GET', `/api/produccion/nodos/deposito/fulfillment/${ped1Id}/etiqueta-zpl`);
        assert.strictEqual(zplRes.status, 200);
        const zplCara = zplRes.json.zpl_cara_cliente || zplRes.json.zpl || '';
        assert(zplCara.includes('Pulpha') || zplCara.includes(ped1Cod), 'ZPL cara cliente debe identificar al Nodo/pedido');
        assert.strictEqual(/\blamda\b/i.test(zplCara), false, 'ZPL cara cliente Marca Blanca no debe mencionar LAMDA');

        const empRes = await apiReq(PROD_URL, 'POST', `/api/produccion/nodos/deposito/fulfillment/${ped1Id}/empaquetar`, { desmarcar: false });
        assert.strictEqual(empRes.status, 200);

        const despRes = await apiReq(PROD_URL, 'POST', `/api/produccion/nodos/deposito/fulfillment/${ped1Id}/despachar`, {
            operador_postal: 'LOGISTICA_LOCAL_LAMDA',
            numero_tracking: `ENV-${ped1Cod}`,
            costo_flete_lamda: 0
        });
        assert.strictEqual(despRes.status, 200, `Despacho local debe devolver 200: ${JSON.stringify(despRes.json)}`);

        const pendLogRes = await apiReq(GW_URL, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        assert.strictEqual(pendLogRes.status, 200);
        const itemsPool = Array.isArray(pendLogRes.json) ? pendLogRes.json : (pendLogRes.json.presupuestos || pendLogRes.json.pendientes || pendLogRes.json.data || []);
        const paradaNl = itemsPool.find(x => String(x.id) === `NL-${ped1Id}` || Number(x.nodo_pedido_id) === ped1Id);
        assert(paradaNl, 'El pedido liberado debe aparecer en Pool Logística como parada NL-');

        // Confirmar que CB-NODO-005 debitó base LAMDA normalmente y CB-0038 siguió intacta
        const cb05PostDesp = (await db.query(`SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1`, [cb05Before.id])).rows[0];
        assert(Number(cb05PostDesp.saldo) > Number(cb05Before.saldo), 'Al despachar en Mesa de Armado debe debitar costo base en CB-NODO-005');
        const cb38PostDesp = (await db.query(`SELECT saldo FROM public.factura_cuentas_corrientes WHERE id = $1`, [cb38Before.id])).rows[0];
        assert.strictEqual(Number(cb38PostDesp.saldo), Number(cb38Before.saldo), 'CB-0038 intacta incluso después del despacho');

        // 8. Tracking público y Recibo Marca Blanca (0-"LAMDA", sin nota interna ni "Efectivo en mano")
        const segRes = await apiReq(GW_URL, 'GET', `/api/produccion/nodos/seguimiento/${encodeURIComponent(ped1TrackToken)}`);
        assert.strictEqual(segRes.status, 200);
        assert.strictEqual(segRes.json.pedido?.pago_confirmado, true);
        afirmarSinLamdaRecursivo(segRes.json, 'seguimiento', new Set(['logo_original_base64', 'alias_bancario_display', 'alias']));
        assert.strictEqual(JSON.stringify(segRes.json).includes(obsTxt), false, 'Seguimiento público NO debe filtrar nota interna');

        const datosRec = await recibosService.obtenerDatosReciboMarcaBlanca(ped1Id);
        assert.strictEqual(datosRec.pago_confirmado, true);
        assert.strictEqual(datosRec.medio_pago_label, 'Pago confirmado');
        assert.strictEqual(datosRec.etiqueta_total, 'IMPORTE TOTAL ABONADO');
        const pngRes = await fetch(`${PROD_URL}/api/produccion/nodos/pedidos/${ped1Id}/recibo-marca-blanca.png?tt=${encodeURIComponent(ped1TrackToken)}`);
        assert.strictEqual(pngRes.status, 200, 'Recibo PNG debe devolver HTTP 200');
        console.log('✅ [6/8] ZPL Marca Blanca (0-LAMDA), Pool NL-, débito CB-NODO-005, tracking y recibo PNG OK.');

        // 9. Motivo inválido mientras switch sigue ON -> HTTP 400
        const ped2Resp = await apiReq(GW_URL, 'POST', `/api/produccion/nodos/tienda/${SLUG_PULPHA}/pedido`, {
            vecino_nombre: 'Segundo Pedido Test',
            vecino_telefono: TEL_TEST,
            modalidad_entrega: 'PAQUETERIA_DOMICILIO',
            medio_pago: 'TRANSFERENCIA',
            latitud: PIN_LP.lat,
            longitud: PIN_LP.lng,
            gps_origen: 'VECINO_PIN_MAPA',
            domicilio_alias: 'Casa',
            domicilio_icono: 'CASA',
            franja_codigo: 'MANANA',
            postal: {
                opcion_id: op1.opcion_id,
                operador_postal: 'ENVIO_LOCAL_PROGRAMADO',
                modalidad_postal: 'DOMICILIO',
                provincia_codigo: 'AR-B',
                provincia_nombre: 'Buenos Aires',
                localidad_nombre: 'La Plata',
                calle: 'Calle 14',
                altura: '900',
                latitud: PIN_LP.lat,
                longitud: PIN_LP.lng
            },
            items: [{ oferta_id: oferta.oferta_id, cantidad: 1 }]
        });
        assert(ped2Resp.status === 200 || ped2Resp.status === 201, `Crear ped2: ${JSON.stringify(ped2Resp.json)}`);
        const ped2Id = Number(ped2Resp.json.pedido_id || ped2Resp.json.pedido?.id);

        const badMotivoRes = await apiReq(
            PROD_URL,
            'POST',
            `/api/produccion/nodos/pedidos/${ped2Id}/validar-pago-manual`,
            { motivo_codigo: 'INVENTADO' }
        );
        assert.strictEqual(badMotivoRes.status, 400, `Motivo inválido debe dar 400 (dio ${badMotivoRes.status})`);

        // 10. Apagar llave nuevamente -> nuevo pedido bloqueado 403, pedido 1 ya liberado sigue en Pool NL-
        const toggleOffRes = await apiReq(
            GW_URL,
            'PUT',
            `/api/produccion/nodos/gestor/${pulphaId}/config-logistica`,
            { permitir_validacion_pago_manual: false },
            { 'x-gestor-token': gestorToken }
        );
        assert.strictEqual(toggleOffRes.status, 200);

        const blkPed2Off = await apiReq(
            PROD_URL,
            'POST',
            `/api/produccion/nodos/pedidos/${ped2Id}/validar-pago-manual`,
            { motivo_codigo: 'EFECTIVO_DIRECTO' }
        );
        assert.strictEqual(blkPed2Off.status, 403, 'Al apagar switch, nuevos pedidos vuelven a bloquearse con HTTP 403');

        const pendLogRes2 = await apiReq(GW_URL, 'GET', '/api/logistica/rutas/presupuestos-disponibles');
        const itemsPool2 = Array.isArray(pendLogRes2.json) ? pendLogRes2.json : (pendLogRes2.json.presupuestos || pendLogRes2.json.pendientes || pendLogRes2.json.data || []);
        assert(itemsPool2.some(x => String(x.id) === `NL-${ped1Id}` || Number(x.nodo_pedido_id) === ped1Id), 'El pedido ya liberado debe mantenerse en el circuito tras apagar la llave');
        console.log('✅ [7/8] Apagado de llave vuelve a bloquear nuevos pedidos (403) manteniendo en ruta los ya liberados.');

        console.log('✅ [8/8] Suite testValidacionPagoManualNodos completada 100% EXITOSA.');
    } finally {
        await limpiarFixtures(pulphaId);
        // Verificar que NB-1005/1006/1007 de Martín siguen intactos
        const labMart = await db.query(`SELECT codigo_pedido, estado_pago FROM public.nodos_pedidos_vecinos WHERE codigo_pedido IN ('NB-1005','NB-1006','NB-1007') ORDER BY codigo_pedido`);
        console.log('🧹 Limpieza completada. Pedidos Lab Martín intactos:', JSON.stringify(labMart.rows));
        await db.end().catch(() => {});
    }
}

main().catch((err) => {
    console.error('❌ [TEST-VAL-MANUAL] FALLÓ:', err);
    process.exit(1);
});
