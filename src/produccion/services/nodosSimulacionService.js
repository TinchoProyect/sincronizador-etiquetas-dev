'use strict';

/**
 * Motor Backend de Simulación 1-Clic en MODO PRUEBA (Sandbox) para Nodos
 * ----------------------------------------------------------------------
 * Permite entrenar de punta a punta a operadores y administración sobre los
 * 3 perfiles operativos (VECINOS, REDES, LOCALES) operando exclusivamente
 * sobre registros con `es_simulacion = true` en Nodos con `modo_prueba = true`.
 *
 * Invariantes de seguridad:
 *  - Rechaza con HTTP 403 (`MODO_PRUEBA_REQUERIDO`) si `nodo.modo_prueba !== true`
 *    o si la entidad no tiene `es_simulacion = true`.
 *  - Jamás toca stock real, Banco Galicia, Cuenta Corriente operativa (`factura_*`),
 *    Pool de Logística (`:3005`), impresiones físicas Zebra (`:3099`), paquetería
 *    paga externa ni Catálogo Maestro (`bunker_articulos` / `nodos_articulos_catalogo`).
 */

const db = require('../config/database');
const nodosBarrialesService = require('./nodosBarrialesService');
const combosCompuestosService = require('./combosCompuestosService');
const recibosMarcaBlancaService = require('./nodosRecibosMarcaBlancaService');

const ACCIONES_HITO_VALIDAS = Object.freeze([
    'APROBAR_PAGO_SIMULADO',
    'PREPARADO_EN_LAMDA',
    'EN_CAMINO_AL_NODO',
    'DESPACHADO_SIMULADO',
    'RECIBIDO_EN_NODO',
    'ENTREGADO_SIMULADO',
    'SIMULAR_CIERRE_LIQUIDACION'
]);

function crearErrorHttp(mensaje, statusCode = 400, code = null) {
    const err = new Error(mensaje);
    err.statusCode = statusCode;
    if (code) err.code = code;
    return err;
}

function round2(v) {
    return Number((Number(v) || 0).toFixed(2));
}

function normalizarAccionHito(accionRaw = '') {
    const clean = String(accionRaw || '').trim().toUpperCase();
    if (!ACCIONES_HITO_VALIDAS.includes(clean)) {
        throw crearErrorHttp(
            `Acción simulada inválida ("${accionRaw}"). Valores permitidos: ${ACCIONES_HITO_VALIDAS.join(', ')}.`,
            400,
            'ACCION_SIMULADA_INVALIDA'
        );
    }
    return clean;
}

function esPedidoPerfilFulfillment(ped = {}, nodo = {}) {
    const modUpper = String(ped.modalidad_entrega || '').trim().toUpperCase();
    if (['PAQUETERIA_DOMICILIO', 'PAQUETERIA_SUCURSAL', 'ENCOMIENDA', 'ENVIO_POSTAL'].includes(modUpper)) {
        return true;
    }
    if (ped.envio_postal_id) return true;
    const modulos = nodosBarrialesService.resolverModulosActivosNodo(nodo);
    return Boolean(modulos.despacho_desde_lamda) && !Boolean(modulos.canasto_consolidado);
}

function construirZplRotuloPostalSimulado(ped = {}, ep = {}, numeroTracking = '') {
    const marca = String(ped.nombre_marca || 'Tienda').replace(/[^\x20-\x7E]/g, '').slice(0, 32);
    const dest = String(ep?.destinatario_nombre || ped.vecino_nombre || 'Cliente').replace(/[^\x20-\x7E]/g, '').slice(0, 34);
    const loc = String(ep?.localidad_nombre || ped.direccion_entrega || 'Destino').replace(/[^\x20-\x7E]/g, '').slice(0, 34);
    const cp = String(ep?.cp_destino || '1900').replace(/[^A-Z0-9]/gi, '').slice(0, 10);
    return [
        '^XA',
        '^CI28',
        '^FO30,30^GB750,560,3^FS',
        '^FO50,55^A0N,34,34^FDMODO PRUEBA - SIN VALIDEZ POSTAL^FS',
        `^FO50,105^A0N,28,28^FDTienda: ${marca}^FS`,
        `^FO50,145^A0N,26,26^FDPedido: ${String(ped.codigo_pedido || '')} | Guia: ${String(numeroTracking || '')}^FS`,
        `^FO50,185^A0N,24,24^FDDestinatario: ${dest}^FS`,
        `^FO50,220^A0N,24,24^FDDestino: ${loc} (CP ${cp})^FS`,
        '^XZ'
    ].join('\n');
}

async function cargarPedidoConContextoSandbox(pedidoId, opciones = {}) {
    const pid = Number(pedidoId || 0);
    if (!pid) throw crearErrorHttp('ID de pedido inválido.', 400);

    const res = await db.query(
        `SELECT npv.*,
                nm.slug AS nodo_slug, nm.nombre_marca, nm.gestor_nombre, nm.activo AS nodo_activo,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                nm.perfil_operativo, nm.modulos_activos, nm.config_empaque,
                nm.alicuota_iva_margen_pct AS nodo_alicuota_iva_margen_pct,
                nm.alicuota_iibb_margen_pct AS nodo_alicuota_iibb_margen_pct,
                nm.codigo_bunker_cliente, nm.cliente_madre_bunker_id,
                nm.codigo_bunker_cliente_madre, nm.usar_cuenta_madre_unificada,
                npep.id AS envio_postal_id, npep.operador_postal AS postal_operador,
                npep.numero_tracking AS postal_numero_tracking, npep.estado_envio AS postal_estado_envio,
                npep.costo_flete_lamda AS postal_costo_flete_lamda,
                npep.costo_envio_cliente AS postal_costo_envio_cliente
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         LEFT JOIN public.nodos_pedidos_envios_postales npep ON npep.pedido_id = npv.id
         WHERE npv.id = $1::int
         LIMIT 1`,
        [pid]
    );
    if (res.rows.length === 0) {
        throw crearErrorHttp('Pedido vecinal no encontrado.', 404);
    }
    const ped = res.rows[0];
    if (ped.nodo_activo === false) {
        throw crearErrorHttp('El Nodo se encuentra archivado.', 403);
    }
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(ped.nodo_id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('Este pedido no pertenece a tu tienda.', 403, 'NODO_NO_AUTORIZADO');
    }
    if (!Boolean(ped.nodo_modo_prueba) || !Boolean(ped.es_simulacion)) {
        throw crearErrorHttp(
            'La simulación 1-clic solo está habilitada para pedidos simulados mientras el Nodo está en MODO PRUEBA.',
            403,
            'MODO_PRUEBA_REQUERIDO'
        );
    }
    if (['ANULADO', 'DEVUELTO_SIN_ENTREGAR'].includes(String(ped.estado_operativo || '').toUpperCase())) {
        throw crearErrorHttp(`El pedido #${ped.codigo_pedido} está ${ped.estado_operativo} y no puede avanzar.`, 400);
    }
    return ped;
}

async function asegurarNodoSandboxActivo(nodoId, opciones = {}) {
    const nid = Number(nodoId || 0);
    if (!nid) throw crearErrorHttp('ID de Nodo inválido.', 400);
    const res = await db.query('SELECT * FROM public.nodos_maestro WHERE id = $1::int LIMIT 1', [nid]);
    if (res.rows.length === 0) {
        throw crearErrorHttp('Nodo no encontrado.', 404);
    }
    const nodo = res.rows[0];
    if (nodo.activo === false) {
        throw crearErrorHttp('Este Nodo se encuentra archivado.', 403);
    }
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(nodo.id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('No autorizado para operar sobre otro Nodo.', 403, 'NODO_NO_AUTORIZADO');
    }
    if (!Boolean(nodo.modo_prueba)) {
        throw crearErrorHttp(
            'El Nodo está en modo ACTIVO (Producción). La auto-simulación es exclusiva del MODO PRUEBA.',
            403,
            'MODO_PRUEBA_REQUERIDO'
        );
    }
    return nodo;
}

async function _asegurarPagoSimuladoAprobado(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || 'Simulador MODO PRUEBA').trim();
    const esEfectivo = String(ped.medio_pago || '').toUpperCase() === 'EFECTIVO';
    let reciboPreview = null;

    if (!esEfectivo) {
        if (!ped.impactado_cta_cte_pago && !['CONCILIADO_BANCO_LAMDA', 'CORTESIA_BONIFICADA'].includes(String(ped.estado_pago || '').toUpperCase())) {
            await nodosBarrialesService.conciliarPagoPedidoVecino(pid, {
                titular_transferencia: ped.titular_transferencia || ped.vecino_nombre,
                comprobante_referencia: `SIM-TRF-${ped.codigo_pedido}`,
                responsable: actor,
                omitir_whatsapp_automatico: true
            });
        }
    } else {
        if (opciones.marcar_cobrado_efectivo === true && !ped.impactado_cta_cte_pago) {
            await nodosBarrialesService.conciliarPagoPedidoVecino(pid, {
                medio_pago: 'EFECTIVO',
                comprobante_referencia: `SIM-EFVO-${ped.codigo_pedido}`,
                responsable: actor,
                omitir_whatsapp_automatico: true
            });
            reciboPreview = await recibosMarcaBlancaService.obtenerDatosReciboMarcaBlanca(pid).catch(() => null);
        } else {
            await nodosBarrialesService.sincronizarCanastosEstacionNodos();
        }
    }

    return {
        pedido: await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' }),
        recibo_marca_blanca: reciboPreview
    };
}

async function _asegurarPreparadoEnLamda(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || 'Simulador Depósito LAMDA').trim();
    const esEfectivo = String(ped.medio_pago || '').toUpperCase() === 'EFECTIVO';

    // Para transferencia, aprobar pago simulado antes de armar; efectivo entra directo al canasto.
    let actual = ped;
    if (!esEfectivo && !actual.impactado_cta_cte_pago) {
        const resPago = await _asegurarPagoSimuladoAprobado(actual, { actor });
        actual = resPago.pedido;
    } else if (!actual.lote_canasto_id && !esPedidoPerfilFulfillment(actual, actual)) {
        await nodosBarrialesService.sincronizarCanastosEstacionNodos();
        actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    }

    const hitoActual = Number(actual.hito_tracking_actual || 1);
    const esFulfillment = esPedidoPerfilFulfillment(actual, actual);
    let etiquetaPreview = null;

    if (hitoActual < 3) {
        if (esFulfillment) {
            const resEmp = await nodosBarrialesService.marcarEmpaqueFulfillmentPedido(pid, {
                operario: actor
            });
            etiquetaPreview = resEmp?.etiqueta || null;
        } else {
            const resArm = await nodosBarrialesService.armarBolsaPedidoVecino(pid, {
                operario: actor
            });
            etiquetaPreview = resArm?.etiqueta || null;
        }
        actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    } else {
        etiquetaPreview = esFulfillment
            ? await nodosBarrialesService.generarEtiquetaFulfillmentMarcaBlanca(pid).catch(() => null)
            : await nodosBarrialesService.generarEtiquetaDePedidoExistente(pid).catch(() => null);
    }

    return {
        pedido: actual,
        etiqueta_preview: etiquetaPreview ? { ...etiquetaPreview, simulated_sandbox: true } : null
    };
}

async function _asegurarDespachadoOEnCamino(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || 'Simulador Despacho LAMDA').trim();
    const resPrep = await _asegurarPreparadoEnLamda(ped, { actor });
    const actual = resPrep.pedido;
    const esFulfillment = esPedidoPerfilFulfillment(actual, actual);

    if (esFulfillment) {
        let despachoResultado = null;
        if (!actual.debito_cta_cte_registrado || Number(actual.hito_tracking_actual || 1) < 4) {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                const pedRes = await client.query(
                    `SELECT npv.*,
                            nm.slug AS nodo_slug, nm.nombre_marca, nm.gestor_nombre,
                            nm.perfil_operativo, nm.modulos_activos, nm.config_empaque,
                            nm.alicuota_iva_margen_pct AS nodo_alicuota_iva_margen_pct,
                            nm.alicuota_iibb_margen_pct AS nodo_alicuota_iibb_margen_pct,
                            nm.codigo_bunker_cliente, nm.cliente_madre_bunker_id,
                            nm.codigo_bunker_cliente_madre, nm.usar_cuenta_madre_unificada
                     FROM public.nodos_pedidos_vecinos npv
                     JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                     WHERE npv.id = $1::int
                     FOR UPDATE OF npv`,
                    [pid]
                );
                const pedLocked = pedRes.rows[0];
                const epRes = await client.query(
                    'SELECT * FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1::int LIMIT 1 FOR UPDATE',
                    [pid]
                );
                const epActual = epRes.rows[0] || null;
                const trackingSim = epActual?.numero_tracking && String(epActual.numero_tracking).startsWith('SIM-PAQ-')
                    ? epActual.numero_tracking
                    : `SIM-PAQ-${String(pedLocked.codigo_pedido || pid).replace(/[^A-Z0-9]/gi, '').slice(-10)}-${pid}`;
                const operadorPostal = epActual?.operador_postal || 'CORREO_ARGENTINO';
                const costoFlete = Number(
                    opciones.costo_flete_lamda !== undefined
                        ? opciones.costo_flete_lamda
                        : (epActual?.costo_flete_lamda ?? epActual?.costo_envio_cliente ?? pedLocked.cargo_envio_barrial ?? 0)
                );

                despachoResultado = await nodosBarrialesService.ejecutarAsientoDespachoFulfillment(
                    client,
                    pedLocked,
                    epActual,
                    {
                        operador_postal: operadorPostal,
                        numero_tracking: trackingSim,
                        url_tracking_carrier: null
                    },
                    costoFlete,
                    actor,
                    {
                        modo_imposicion: 'SIMULADO',
                        proveedor_api: 'SIMULADOR_SANDBOX',
                        id_externo_carrier: `SIM-EXT-${pid}`,
                        estado_envio: 'DESPACHADO'
                    }
                );

                const zplSample = construirZplRotuloPostalSimulado(pedLocked, epActual, trackingSim);
                await client.query(
                    `UPDATE public.nodos_pedidos_envios_postales
                     SET rotulo_formato = 'ZPL',
                         rotulo_contenido = $1,
                         updated_at = NOW()
                     WHERE pedido_id = $2::int`,
                    [zplSample, pid]
                );

                await client.query('COMMIT');
            } catch (err) {
                await client.query('ROLLBACK');
                throw err;
            } finally {
                client.release();
            }
        }

        const pedPost = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
        const rotuloPreview = await nodosBarrialesService.obtenerRotuloCarrierFulfillment(pid).catch(() => null);
        return {
            pedido: pedPost,
            despacho: despachoResultado,
            rotulo_preview: rotuloPreview
        };
    }

    // Perfil Canasto (VECINOS / LOCALES): en camino al nodo SIN entrar al Pool de Logística (:3005)
    if (!actual.lote_canasto_id) {
        await nodosBarrialesService.sincronizarCanastosEstacionNodos();
    }
    const pedCan = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    const yaEnCaminoRes = await db.query(
        `SELECT 1 FROM public.nodos_pedidos_eventos_tracking
         WHERE pedido_id = $1::int AND estado_operativo = 'EN_CAMINO_AL_NODO_SIMULADO'
         LIMIT 1`,
        [pid]
    );
    if (yaEnCaminoRes.rowCount === 0 && Number(pedCan.hito_tracking_actual || 1) < 4) {
        await db.query(
            `INSERT INTO public.nodos_pedidos_eventos_tracking (
                pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
             ) VALUES ($1::int, $2::int, 3, 'EN_CAMINO_AL_NODO_SIMULADO', 'SIMULACION_MODO_PRUEBA', $3, $4)`,
            [
                pid,
                pedCan.nodo_id,
                actor,
                `🧪 [Simulación] En camino hacia ${pedCan.nombre_marca} (sin ingreso al Pool de choferes)`
            ]
        );
    }
    if (pedCan.lote_canasto_id) {
        await db.query(
            `UPDATE public.nodos_lotes_estacion
             SET ubicacion_deposito = CASE WHEN estado_canasto = 'ENTREGADO_AL_GESTOR' THEN ubicacion_deposito ELSE 'EN_CAMINO_NODO_SIMULADO' END,
                 updated_at = NOW()
             WHERE id = $1::int`,
            [pedCan.lote_canasto_id]
        );
    }
    await db.query(
        `UPDATE public.nodos_pedidos_vecinos
         SET en_hoja_ruta = false,
             id_ruta_lamda = NULL,
             estado_entrega_lamda = NULL,
             updated_at = NOW()
         WHERE id = $1::int`,
        [pid]
    );

    return {
        pedido: await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' })
    };
}

async function _asegurarCanastoListoParaRecepcion(canastoId, actor = 'Simulador Depósito LAMDA') {
    const cid = Number(canastoId || 0);
    if (!cid) return;
    const pendRes = await db.query(
        `SELECT id, medio_pago, impactado_cta_cte_pago, hito_tracking_actual
         FROM public.nodos_pedidos_vecinos
         WHERE lote_canasto_id = $1::int
           AND COALESCE(estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
           AND COALESCE(es_simulacion, false) = true
         ORDER BY id ASC`,
        [cid]
    );
    for (const row of pendRes.rows) {
        if (String(row.medio_pago || '').toUpperCase() !== 'EFECTIVO' && !row.impactado_cta_cte_pago) {
            await nodosBarrialesService.conciliarPagoPedidoVecino(row.id, {
                responsable: actor,
                omitir_whatsapp_automatico: true
            });
        }
    }
    if (pendRes.rows.some(r => Number(r.hito_tracking_actual || 1) < 3)) {
        await nodosBarrialesService.armarTodasBolsasDeCanasto(cid, { operario: actor });
    }
}

async function _asegurarRecibidoEnNodo(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || ped.gestor_nombre || 'Simulador Recepción').trim();
    const esFulfillment = esPedidoPerfilFulfillment(ped, ped);

    if (esFulfillment) {
        const resDesp = await _asegurarDespachadoOEnCamino(ped, { actor, costo_flete_lamda: opciones.costo_flete_lamda });
        const actual = resDesp.pedido;
        if (Number(actual.hito_tracking_actual || 1) < 5) {
            await db.query(
                `UPDATE public.nodos_pedidos_envios_postales
                 SET estado_envio = 'EN_TRANSITO',
                     updated_at = NOW()
                 WHERE pedido_id = $1::int`,
                [pid]
            );
            await nodosBarrialesService.registrarTransicionHitoPedidoVecino(db, pid, 5, {
                estadoOverride: 'EN_TRANSITO_CORREO',
                origen: 'SIMULACION_MODO_PRUEBA',
                actor,
                detalle: `🧪 [Simulación] Envío postal #${actual.codigo_pedido} en tránsito hacia destinatario`
            });
        }
        return { pedido: await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' }) };
    }

    const resCam = await _asegurarDespachadoOEnCamino(ped, { actor });
    const actual = resCam.pedido;
    if (!actual.lote_canasto_id) {
        throw crearErrorHttp(`El pedido simulado #${actual.codigo_pedido} no pudo agruparse en un canasto simulado.`, 400);
    }

    await _asegurarCanastoListoParaRecepcion(actual.lote_canasto_id, actor);

    const canRes = await db.query(
        'SELECT id, estado_canasto, debito_cta_cte_registrado FROM public.nodos_lotes_estacion WHERE id = $1::int LIMIT 1',
        [actual.lote_canasto_id]
    );
    const canasto = canRes.rows[0];
    if (canasto && !(canasto.estado_canasto === 'ENTREGADO_AL_GESTOR' && canasto.debito_cta_cte_registrado)) {
        await nodosBarrialesService.confirmarRetiroCanastoPorGestor(actual.lote_canasto_id, {
            retirado_por: actor,
            origen_evento: 'SIMULACION_MODO_PRUEBA'
        });
    } else if (Number(actual.hito_tracking_actual || 1) < 4) {
        await nodosBarrialesService.registrarTransicionHitoPedidoVecino(db, pid, 4, {
            origen: 'SIMULACION_MODO_PRUEBA',
            actor,
            detalle: `🧪 [Simulación] Recibido en ${actual.nombre_marca}`
        });
    }

    return { pedido: await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' }) };
}

async function _asegurarEntregadoSimulado(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || ped.gestor_nombre || 'Simulador Entrega').trim();
    const esFulfillment = esPedidoPerfilFulfillment(ped, ped);

    if (esFulfillment) {
        const resDesp = await _asegurarDespachadoOEnCamino(ped, { actor, costo_flete_lamda: opciones.costo_flete_lamda });
        const actual = resDesp.pedido;
        if (Number(actual.hito_tracking_actual || 1) < 6) {
            await nodosBarrialesService.marcarEntregaFinalPostalPedido(pid, { actor });
        }
        return { pedido: await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' }) };
    }

    const resRec = await _asegurarRecibidoEnNodo(ped, { actor });
    let actual = resRec.pedido;
    let reciboPreview = null;

    if (String(actual.medio_pago || '').toUpperCase() === 'EFECTIVO' && !actual.impactado_cta_cte_pago && opciones.registrar_cobro_efectivo !== false) {
        await nodosBarrialesService.conciliarPagoPedidoVecino(pid, {
            medio_pago: 'EFECTIVO',
            comprobante_referencia: `SIM-EFVO-${actual.codigo_pedido}`,
            responsable: actor,
            omitir_whatsapp_automatico: true
        });
        reciboPreview = await recibosMarcaBlancaService.obtenerDatosReciboMarcaBlanca(pid).catch(() => null);
        actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    }

    if (Number(actual.hito_tracking_actual || 1) < 6) {
        await nodosBarrialesService.registrarTransicionHitoPedidoVecino(db, pid, 6, {
            origen: 'SIMULACION_MODO_PRUEBA',
            actor,
            detalle: `🧪 [Simulación] Entregado a ${actual.vecino_nombre}`
        });
        actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    }

    if (!reciboPreview && actual.impactado_cta_cte_pago) {
        reciboPreview = await recibosMarcaBlancaService.obtenerDatosReciboMarcaBlanca(pid).catch(() => null);
    }

    return {
        pedido: actual,
        recibo_marca_blanca: reciboPreview
    };
}

async function _cerrarLiquidacionSimuladaPedido(ped, opciones = {}) {
    const pid = Number(ped.id);
    const actor = String(opciones.actor || 'Simulador Liquidación LAMDA').trim();
    const esFulfillment = esPedidoPerfilFulfillment(ped, ped);

    if (esFulfillment) {
        const resDesp = await _asegurarDespachadoOEnCamino(ped, { actor, costo_flete_lamda: opciones.costo_flete_lamda });
        let actual = resDesp.pedido;
        let liquidacion = null;
        if (!actual.liquidacion_id) {
            const resCorte = await nodosBarrialesService.generarCorteLiquidacionFulfillment(actual.nodo_id, {
                pedido_ids: opciones.solo_este_pedido ? [pid] : undefined,
                observaciones: opciones.observaciones || `🧪 [Simulación] Corte Fulfillment #${actual.codigo_pedido}`
            });
            liquidacion = resCorte?.corte || null;
            actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
        } else {
            const liqRes = await db.query('SELECT * FROM public.nodos_liquidaciones_lote WHERE id = $1::int LIMIT 1', [actual.liquidacion_id]);
            liquidacion = liqRes.rows[0] || null;
        }
        return { pedido: actual, liquidacion };
    }

    const resRec = await _asegurarRecibidoEnNodo(ped, { actor });
    let actual = resRec.pedido;
    if (!actual.lote_canasto_id) {
        throw crearErrorHttp(`El pedido #${actual.codigo_pedido} no posee canasto simulado asociado.`, 400);
    }

    const canPreRes = await db.query('SELECT * FROM public.nodos_lotes_estacion WHERE id = $1::int LIMIT 1', [actual.lote_canasto_id]);
    const canPre = canPreRes.rows[0];
    if (canPre && !canPre.liquidacion_cerrada) {
        await nodosBarrialesService.cerrarLiquidacionCanasto(canPre.id, {
            responsable: actor,
            observaciones: opciones.observaciones || `🧪 [Simulación] Liquidación Canasto ${canPre.codigo_canasto}`
        });
        actual = await cargarPedidoConContextoSandbox(pid, { origen: 'INTERNO' });
    }

    const liqRes = await db.query(
        `SELECT * FROM public.nodos_liquidaciones_lote
         WHERE lote_canasto_id = $1::int AND COALESCE(es_simulacion, false) = true
         ORDER BY id DESC LIMIT 1`,
        [actual.lote_canasto_id]
    );
    return {
        pedido: actual,
        liquidacion: liqRes.rows[0] || null
    };
}

/**
 * Ejecuta una transición simulada 1-clic sobre un pedido en MODO_PRUEBA.
 * @param {number} pedidoId
 * @param {string} accionRaw
 * @param {Object} opciones - `{ origen: 'ADMIN'|'GESTOR', nodo_id_restringido, actor, ... }`
 */
async function ejecutarAccionSimuladaPedido(pedidoId, accionRaw, opciones = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const accion = normalizarAccionHito(accionRaw);
    const ped = await cargarPedidoConContextoSandbox(pedidoId, opciones);
    const perfilOperativo = String(ped.perfil_operativo || 'VECINOS').toUpperCase();

    let res = {};
    if (accion === 'APROBAR_PAGO_SIMULADO') {
        res = await _asegurarPagoSimuladoAprobado(ped, opciones);
    } else if (accion === 'PREPARADO_EN_LAMDA') {
        res = await _asegurarPreparadoEnLamda(ped, opciones);
    } else if (accion === 'EN_CAMINO_AL_NODO' || accion === 'DESPACHADO_SIMULADO') {
        res = await _asegurarDespachadoOEnCamino(ped, opciones);
    } else if (accion === 'RECIBIDO_EN_NODO') {
        res = await _asegurarRecibidoEnNodo(ped, opciones);
    } else if (accion === 'ENTREGADO_SIMULADO') {
        res = await _asegurarEntregadoSimulado(ped, opciones);
    } else if (accion === 'SIMULAR_CIERRE_LIQUIDACION') {
        res = await _cerrarLiquidacionSimuladaPedido(ped, opciones);
    }

    const simuladorGanancias = await obtenerSimuladorGananciasModoPrueba(ped.nodo_id);
    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        accion,
        perfil_operativo: perfilOperativo,
        origen: String(opciones.origen || 'ADMIN').toUpperCase(),
        pedido: res.pedido || ped,
        etiqueta_preview: res.etiqueta_preview || null,
        rotulo_preview: res.rotulo_preview || null,
        despacho: res.despacho || null,
        recibo_marca_blanca: res.recibo_marca_blanca || null,
        liquidacion: res.liquidacion || null,
        simulador_ganancias: simuladorGanancias
    };
}

/**
 * Ejecuta una acción simulada 1-clic sobre un canasto entero `SIM-CAN-*` en MODO_PRUEBA.
 */
async function ejecutarAccionSimuladaCanasto(canastoId, accionRaw, opciones = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const cid = Number(canastoId || 0);
    if (!cid) throw crearErrorHttp('ID de canasto inválido.', 400);
    const accion = normalizarAccionHito(accionRaw);

    const canRes = await db.query(
        `SELECT nle.*, nm.slug, nm.nombre_marca, nm.gestor_nombre, nm.activo AS nodo_activo,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba, nm.perfil_operativo
         FROM public.nodos_lotes_estacion nle
         JOIN public.nodos_maestro nm ON nm.id = nle.nodo_id
         WHERE nle.id = $1::int
         LIMIT 1`,
        [cid]
    );
    if (canRes.rows.length === 0) {
        throw crearErrorHttp('Canasto no encontrado.', 404);
    }
    const canasto = canRes.rows[0];
    if (canasto.nodo_activo === false) {
        throw crearErrorHttp('El Nodo se encuentra archivado.', 403);
    }
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(canasto.nodo_id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('Este canasto no pertenece a tu tienda.', 403, 'NODO_NO_AUTORIZADO');
    }
    if (!Boolean(canasto.nodo_modo_prueba) || !Boolean(canasto.es_simulacion)) {
        throw crearErrorHttp(
            'La simulación por canasto solo está habilitada sobre lotes SIM-CAN-* mientras el Nodo está en MODO PRUEBA.',
            403,
            'MODO_PRUEBA_REQUERIDO'
        );
    }

    const actor = String(opciones.actor || 'Simulador Canasto LAMDA').trim();
    const pedsCanRes = await db.query(
        `SELECT id FROM public.nodos_pedidos_vecinos
         WHERE lote_canasto_id = $1::int
           AND COALESCE(estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
           AND COALESCE(es_simulacion, false) = true
         ORDER BY id ASC`,
        [cid]
    );

    let etiquetaCanasto = null;
    let liquidacion = null;

    if (accion === 'APROBAR_PAGO_SIMULADO') {
        await nodosBarrialesService.conciliarTodosLosPagosPendientesCanasto(cid);
    } else if (accion === 'PREPARADO_EN_LAMDA') {
        await _asegurarCanastoListoParaRecepcion(cid, actor);
        etiquetaCanasto = await nodosBarrialesService.generarEtiquetaQrMaestroCanasto(cid).catch(() => null);
    } else if (accion === 'EN_CAMINO_AL_NODO' || accion === 'DESPACHADO_SIMULADO') {
        await _asegurarCanastoListoParaRecepcion(cid, actor);
        for (const p of pedsCanRes.rows) {
            await ejecutarAccionSimuladaPedido(p.id, 'EN_CAMINO_AL_NODO', { ...opciones, actor });
        }
    } else if (accion === 'RECIBIDO_EN_NODO') {
        await _asegurarCanastoListoParaRecepcion(cid, actor);
        if (!(canasto.estado_canasto === 'ENTREGADO_AL_GESTOR' && canasto.debito_cta_cte_registrado)) {
            await nodosBarrialesService.confirmarRetiroCanastoPorGestor(cid, {
                retirado_por: actor || canasto.gestor_nombre,
                origen_evento: 'SIMULACION_MODO_PRUEBA'
            });
        }
    } else if (accion === 'ENTREGADO_SIMULADO') {
        for (const p of pedsCanRes.rows) {
            await ejecutarAccionSimuladaPedido(p.id, 'ENTREGADO_SIMULADO', { ...opciones, actor });
        }
    } else if (accion === 'SIMULAR_CIERRE_LIQUIDACION') {
        await _asegurarCanastoListoParaRecepcion(cid, actor);
        if (!canasto.liquidacion_cerrada) {
            await nodosBarrialesService.cerrarLiquidacionCanasto(cid, {
                responsable: actor,
                observaciones: opciones.observaciones || `🧪 [Simulación] Cierre de Canasto ${canasto.codigo_canasto}`
            });
        }
        const liqRes = await db.query(
            `SELECT * FROM public.nodos_liquidaciones_lote
             WHERE lote_canasto_id = $1::int AND COALESCE(es_simulacion, false) = true
             ORDER BY id DESC LIMIT 1`,
            [cid]
        );
        liquidacion = liqRes.rows[0] || null;
    }

    const canActualRes = await db.query('SELECT * FROM public.nodos_lotes_estacion WHERE id = $1::int LIMIT 1', [cid]);
    const simuladorGanancias = await obtenerSimuladorGananciasModoPrueba(canasto.nodo_id);
    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        accion,
        canasto: canActualRes.rows[0] || canasto,
        pedidos_afectados: pedsCanRes.rowCount,
        etiqueta_canasto: etiquetaCanasto ? { ...etiquetaCanasto, simulated_sandbox: true } : null,
        liquidacion,
        simulador_ganancias: simuladorGanancias
    };
}

/**
 * Liquida todas las operaciones simuladas elegibles de un Nodo (canastos abiertos y/o cortes fulfillment).
 */
async function ejecutarCierreLiquidacionSimuladaNodo(nodoId, opciones = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const nodo = await asegurarNodoSandboxActivo(nodoId, opciones);
    const actor = String(opciones.actor || nodo.gestor_nombre || 'Simulador Liquidación').trim();
    const liquidacionesCreadas = [];

    // 1. Cerrar canastos simulados abiertos si existen
    const cansAbiertos = await db.query(
        `SELECT id, codigo_canasto
         FROM public.nodos_lotes_estacion
         WHERE nodo_id = $1::int
           AND COALESCE(es_simulacion, false) = true
           AND COALESCE(liquidacion_cerrada, false) = false
         ORDER BY id ASC`,
        [nodo.id]
    );
    for (const c of cansAbiertos.rows) {
        const resCan = await ejecutarAccionSimuladaCanasto(c.id, 'SIMULAR_CIERRE_LIQUIDACION', {
            ...opciones,
            actor
        });
        if (resCan.liquidacion) {
            liquidacionesCreadas.push(resCan.liquidacion);
        }
    }

    // 2. Conciliar/despachar y cortar pedidos individuales Fulfillment simulados abiertos
    const pedsFulRes = await db.query(
        `SELECT npv.id
         FROM public.nodos_pedidos_vecinos npv
         WHERE npv.nodo_id = $1::int
           AND npv.lote_canasto_id IS NULL
           AND npv.liquidacion_id IS NULL
           AND COALESCE(npv.es_simulacion, false) = true
           AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
         ORDER BY npv.id ASC`,
        [nodo.id]
    );
    if (pedsFulRes.rowCount > 0) {
        for (const row of pedsFulRes.rows) {
            const pedFull = await cargarPedidoConContextoSandbox(row.id, { origen: 'INTERNO' });
            await _asegurarDespachadoOEnCamino(pedFull, { actor, costo_flete_lamda: opciones.costo_flete_lamda });
        }
        const resCorte = await nodosBarrialesService.generarCorteLiquidacionFulfillment(nodo.id, {
            observaciones: opciones.observaciones || `🧪 [Simulación] Corte integral en Modo Prueba (${nodo.nombre_marca})`
        });
        if (resCorte?.corte) {
            liquidacionesCreadas.push(resCorte.corte);
        }
    }

    const simuladorGanancias = await obtenerSimuladorGananciasModoPrueba(nodo.id);
    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        cantidad_liquidaciones: liquidacionesCreadas.length,
        liquidaciones: liquidacionesCreadas,
        simulador_ganancias: simuladorGanancias
    };
}

/**
 * Resuelve en Modo Prueba una propuesta de fracción (`SIM-PROP-*`) usando exclusivamente
 * cálculos en solo lectura sobre el motor real de costos, sin tocar el Catálogo Maestro ni Búnker.
 */
async function cotizarYAprobarPropuestaFraccionSimulada(propuestaId, payload = {}, opciones = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const pid = Number(propuestaId || 0);
    if (!pid) throw crearErrorHttp('ID de propuesta inválido.', 400);

    const propRes = await db.query(
        `SELECT npf.*,
                nm.slug AS nodo_slug, nm.nombre_marca, nm.activo AS nodo_activo,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                COALESCE(nm.margen_gestor_default_pct, 30.00) AS margen_gestor_default_pct,
                COALESCE(nm.alicuota_iva_margen_pct, 21.00) AS alicuota_iva_margen_pct,
                COALESCE(nm.alicuota_iibb_margen_pct, 4.00) AS alicuota_iibb_margen_pct
         FROM public.nodos_propuestas_fracciones npf
         JOIN public.nodos_maestro nm ON nm.id = npf.nodo_solicitante_id
         WHERE npf.id = $1::int
         LIMIT 1`,
        [pid]
    );
    if (propRes.rows.length === 0) {
        throw crearErrorHttp('Propuesta de fracción no encontrada.', 404);
    }
    const prop = propRes.rows[0];
    if (prop.nodo_activo === false) {
        throw crearErrorHttp('El Nodo solicitante está archivado.', 403);
    }
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(prop.nodo_solicitante_id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('No autorizado para resolver solicitudes de otro Nodo.', 403, 'NODO_NO_AUTORIZADO');
    }
    if (!Boolean(prop.es_simulacion) || !Boolean(prop.nodo_modo_prueba)) {
        throw crearErrorHttp(
            'La cotización simulada solo aplica a solicitudes SIM-PROP-* de Nodos en MODO PRUEBA.',
            403,
            'MODO_PRUEBA_REQUERIDO'
        );
    }
    if (['ANULADA', 'DESCARTADA'].includes(String(prop.estado || '').toUpperCase())) {
        throw crearErrorHttp(`La solicitud ${prop.codigo_propuesta} fue anulada o descartada.`, 400);
    }

    const rechazar = Boolean(payload.rechazar) || String(payload.accion || '').trim().toUpperCase() === 'RECHAZAR';
    if (rechazar) {
        const motivo = String(payload.respuesta_lamda || payload.motivo || 'Rechazada en simulación de práctica.').trim().slice(0, 600);
        const simJsonRechazo = {
            simulacion: true,
            tipo: 'FRACCION',
            estado: 'RECHAZADA_SIMULADA',
            motivo,
            evaluado_por: String(payload.actor || (opciones.origen === 'GESTOR' ? 'Auto-simulación Gestor' : 'Administración LAMDA')).trim(),
            evaluado_at: new Date().toISOString()
        };
        const updRech = await db.query(
            `UPDATE public.nodos_propuestas_fracciones
             SET estado = 'RECHAZADA_SIMULADA',
                 respuesta_lamda = $2,
                 simulacion_cotizacion_json = $3::jsonb,
                 articulo_catalogo_id = NULL,
                 updated_at = NOW()
             WHERE id = $1::int
             RETURNING *`,
            [pid, motivo, JSON.stringify(simJsonRechazo)]
        );
        return {
            ok: true,
            simulated: true,
            simulated_sandbox: true,
            propuesta: updRech.rows[0]
        };
    }

    // Lectura pura del ingrediente y anatomía oficial (0% escritura en Búnker / Catálogo)
    const ingComercial = prop.ingrediente_sugerido_id
        ? await nodosBarrialesService.resolverIngredientePorRolDeterminista(db, prop.ingrediente_sugerido_id).catch(() => null)
        : null;
    const ingFinalId = Number(ingComercial?.id || prop.ingrediente_sugerido_id || 0) || null;
    const kilosUnidad = Math.max(0.01, Number(payload.kilos_unidad || prop.kilos_sugeridos || 0.25));

    const anatomia = await nodosBarrialesService.previsualizarAnatomiaCotizacionNodo({
        ingrediente_origen_id: ingFinalId,
        kilos_unidad: kilosUnidad,
        flujo_lamda: Number(prop.flujo_sugerido || 2),
        sku_nodo: prop.articulo_bunker_sugerido_codigo || null
    });

    let costoInsumoKg = Number(payload.costo_insumo_kg ?? ingComercial?.costo_patron ?? 0);
    if (!costoInsumoKg && ingFinalId) {
        const ingCostoRes = await db.query(
            'SELECT COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron FROM public.ingredientes WHERE id = $1::int LIMIT 1',
            [ingFinalId]
        );
        costoInsumoKg = Number(ingCostoRes.rows[0]?.costo_patron || 0);
    }

    const envaseId = Number(payload.insumo_envase_id || prop.insumo_envase_sugerido_id || anatomia.insumo_envase_id || 0) || null;
    let costoEnvase = Number(payload.costo_envase_unitario ?? 0);
    if (envaseId && !payload.costo_envase_unitario) {
        const envRes = await db.query(
            'SELECT COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron FROM public.ingredientes WHERE id = $1::int AND COALESCE(es_insumo, false) = true LIMIT 1',
            [envaseId]
        );
        costoEnvase = Number(envRes.rows[0]?.costo_patron || 0);
    }

    let valorHora = Number(payload.valor_hora_aplicado || 0);
    if (!valorHora) {
        const tarRes = await db.query(
            'SELECT valor_hora FROM public.colaboradores_tarifas ORDER BY COALESCE(activo, true) DESC, id ASC LIMIT 1'
        );
        valorHora = Number(tarRes.rows[0]?.valor_hora || 4500);
    }

    const calc = nodosBarrialesService.calcularEstructuraCostosNodo({
        kilos_unidad: kilosUnidad,
        costo_insumo_kg: costoInsumoKg,
        costo_envase_unitario: costoEnvase,
        segundos_fraccionamiento: Number(payload.segundos_fraccionamiento || prop.segundos_estimados || anatomia.segundos_nativos || 300),
        valor_hora_aplicado: valorHora,
        margen_lamda_pct: Number(payload.margen_lamda_pct ?? anatomia.margen_lamda_sugerido_pct ?? 25),
        iva_pct: Number(payload.iva_pct ?? 21),
        margen_sugerido_gestor_pct: Number(prop.margen_gestor_default_pct || 30),
        alicuota_iva_margen_pct: Number(prop.alicuota_iva_margen_pct ?? 21),
        alicuota_iibb_margen_pct: Number(prop.alicuota_iibb_margen_pct ?? 4)
    });

    const baseLamda = Number(calc.precio_base_nodo_final || 0);
    const precioExplicit = Number(payload.precio_sugerido_vecino || 0);
    const precioObj = Number(prop.precio_objetivo_vecino || 0);
    const opcionesMargen = precioExplicit >= baseLamda && precioExplicit > 0
        ? { modo: 'precio', precio_tienda: precioExplicit }
        : (precioObj > baseLamda
            ? { modo: 'precio', precio_tienda: precioObj }
            : { modo: 'margen', margen_pct: Number(payload.margen_gestor_pct ?? prop.margen_gestor_default_pct ?? 30) });

    const ofertaCalc = nodosBarrialesService.calcularPrecioYGananciaNetaOfertaNodo({
        costo_base_lamda: baseLamda,
        alicuota_iva_margen_pct: Number(prop.alicuota_iva_margen_pct ?? 21),
        alicuota_iibb_margen_pct: Number(prop.alicuota_iibb_margen_pct ?? 4),
        ...opcionesMargen
    });

    const notaRespuesta = String(
        payload.respuesta_lamda ||
        `🧪 Cotización simulada aprobada: Costo Base $${baseLamda.toLocaleString('es-AR')} · Sugerido Tienda $${ofertaCalc.precio_tienda.toLocaleString('es-AR')} · Ganancia neta estimada $${ofertaCalc.ganancia_neta_nodo.toLocaleString('es-AR')} (${ofertaCalc.margen_pct}%). (Práctica sin alta en catálogo real).`
    ).trim().slice(0, 800);

    const simulacionCotizacionJson = {
        simulacion: true,
        tipo: 'FRACCION',
        estado: 'APROBADA_SIMULADA',
        sku_referencia_virtual: anatomia.sku_nativo || prop.articulo_bunker_sugerido_codigo || null,
        nomenclatura_oficial_referencia: anatomia.nomenclatura_bunker || prop.nombre_sugerido,
        kilos_unidad: calc.kilos_unidad,
        costo_insumo_kg: calc.costo_insumo_kg,
        costo_insumo_fraccion: calc.costo_insumo_fraccion,
        costo_envase_aplicado: calc.costo_envase_aplicado,
        costo_mano_obra_aplicado: calc.costo_mano_obra_aplicado,
        costo_puro_total: calc.costo_puro_total,
        margen_lamda_pct: calc.margen_lamda_pct,
        precio_base_nodo_neto: calc.precio_base_nodo_neto,
        iva_pct: calc.iva_pct,
        precio_base_nodo_final: baseLamda,
        precio_sugerido_vecino: ofertaCalc.precio_tienda,
        margen_sugerido_gestor_pct: ofertaCalc.margen_pct,
        excedente_bruto_unidad: ofertaCalc.excedente_bruto,
        retencion_fiscal_unitaria: ofertaCalc.retencion_fiscal_unitaria,
        ganancia_neta_estimada_unidad: ofertaCalc.ganancia_neta_nodo,
        alicuota_iva_margen_pct: ofertaCalc.alicuota_iva_pct,
        alicuota_iibb_margen_pct: ofertaCalc.alicuota_iibb_pct,
        evaluado_por: String(payload.actor || (opciones.origen === 'GESTOR' ? 'Auto-simulación Gestor' : 'Administración LAMDA')).trim(),
        evaluado_at: new Date().toISOString()
    };

    const updRes = await db.query(
        `UPDATE public.nodos_propuestas_fracciones
         SET estado = 'APROBADA_SIMULADA',
             respuesta_lamda = $2,
             simulacion_cotizacion_json = $3::jsonb,
             articulo_catalogo_id = NULL,
             updated_at = NOW()
         WHERE id = $1::int
         RETURNING *`,
        [pid, notaRespuesta, JSON.stringify(simulacionCotizacionJson)]
    );

    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        propuesta: updRes.rows[0],
        cotizacion_simulada: simulacionCotizacionJson
    };
}

/**
 * Resuelve en Modo Prueba una solicitud de Combo (`SIM-CMB-*`) usando
 * validación/cálculo 100% en solo lectura (`validarYEnriquecerComponentesCombo` +
 * `calcularEstructuraCostosCombo`), sin insertar en `bunker_diccionario`, Búnker ni Catálogo.
 */
async function cotizarYAprobarPropuestaComboSimulada(propuestaComboId, payload = {}, opciones = {}) {
    await combosCompuestosService.asegurarEsquemaCombosCompuestos();

    const pid = Number(propuestaComboId || 0);
    if (!pid) throw crearErrorHttp('ID de propuesta de combo inválido.', 400);

    const propRes = await db.query(
        `SELECT npc.*,
                nm.slug AS nodo_slug, nm.nombre_marca, nm.activo AS nodo_activo,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                COALESCE(nm.margen_gestor_default_pct, 30.00) AS margen_gestor_default_pct,
                COALESCE(nm.alicuota_iva_margen_pct, 21.00) AS alicuota_iva_margen_pct,
                COALESCE(nm.alicuota_iibb_margen_pct, 4.00) AS alicuota_iibb_margen_pct
         FROM public.nodos_propuestas_combos npc
         JOIN public.nodos_maestro nm ON nm.id = npc.nodo_solicitante_id
         WHERE npc.id = $1::int
         LIMIT 1`,
        [pid]
    );
    if (propRes.rows.length === 0) {
        throw crearErrorHttp('Solicitud de combo no encontrada.', 404);
    }
    const prop = propRes.rows[0];
    if (prop.nodo_activo === false) {
        throw crearErrorHttp('El Nodo solicitante está archivado.', 403);
    }
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(prop.nodo_solicitante_id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('No autorizado para resolver solicitudes de otro Nodo.', 403, 'NODO_NO_AUTORIZADO');
    }
    if (!Boolean(prop.es_simulacion) || !Boolean(prop.nodo_modo_prueba)) {
        throw crearErrorHttp(
            'La cotización simulada de combos solo aplica a solicitudes SIM-CMB-* de Nodos en MODO PRUEBA.',
            403,
            'MODO_PRUEBA_REQUERIDO'
        );
    }
    if (['ANULADA', 'DESCARTADA'].includes(String(prop.estado || '').toUpperCase())) {
        throw crearErrorHttp(`La solicitud ${prop.codigo_propuesta} fue anulada o descartada.`, 400);
    }

    const rechazar = Boolean(payload.rechazar) || String(payload.accion || '').trim().toUpperCase() === 'RECHAZAR';
    if (rechazar) {
        const motivo = String(payload.respuesta_lamda || payload.motivo || 'Combo rechazado en simulación de práctica.').trim().slice(0, 600);
        const simJsonRechazo = {
            simulacion: true,
            tipo: 'COMBO',
            estado: 'RECHAZADA_SIMULADA',
            motivo,
            evaluado_por: String(payload.actor || (opciones.origen === 'GESTOR' ? 'Auto-simulación Gestor' : 'Administración LAMDA')).trim(),
            evaluado_at: new Date().toISOString()
        };
        const updRech = await db.query(
            `UPDATE public.nodos_propuestas_combos
             SET estado = 'RECHAZADA_SIMULADA',
                 respuesta_lamda = $2,
                 simulacion_cotizacion_json = $3::jsonb,
                 articulo_catalogo_id = NULL,
                 combo_sku_creado = NULL,
                 updated_at = NOW()
             WHERE id = $1::int
             RETURNING *`,
            [pid, motivo, JSON.stringify(simJsonRechazo)]
        );
        return {
            ok: true,
            simulated: true,
            simulated_sandbox: true,
            propuesta: updRech.rows[0]
        };
    }

    const itemsRes = await db.query(
        `SELECT componente_articulo_id, articulo_catalogo_hijo_id, cantidad, orden
         FROM public.nodos_propuestas_combos_items
         WHERE propuesta_combo_id = $1::int
         ORDER BY orden ASC, id ASC`,
        [pid]
    );
    const validado = await combosCompuestosService.validarYEnriquecerComponentesCombo(db, itemsRes.rows);

    let costoEnvase = Number(payload.costo_envase_aplicado || 0);
    if (!costoEnvase && payload.insumo_envase_id) {
        const envRes = await db.query(
            'SELECT COALESCE(costo_patron, 0)::numeric(14,2) AS costo_patron FROM public.ingredientes WHERE id = $1::int LIMIT 1',
            [Number(payload.insumo_envase_id)]
        );
        costoEnvase = Number(envRes.rows[0]?.costo_patron || 0);
    }

    let valorHora = Number(payload.valor_hora_aplicado || 0);
    if (!valorHora) {
        const tarRes = await db.query(
            'SELECT valor_hora FROM public.colaboradores_tarifas ORDER BY COALESCE(activo, true) DESC, id ASC LIMIT 1'
        );
        valorHora = Number(tarRes.rows[0]?.valor_hora || 4500);
    }

    const estructura = combosCompuestosService.calcularEstructuraCostosCombo({
        componentes: validado.componentes,
        modo_precio_combo: payload.modo_precio_combo || 'COSTO_MAS_MARGEN',
        costo_envase_aplicado: costoEnvase,
        segundos_armado: Number(payload.segundos_fraccionamiento ?? payload.segundos_armado ?? 180),
        valor_hora_aplicado: valorHora,
        margen_lamda_pct: Number(payload.margen_lamda_pct ?? 25),
        ajuste_comercial_combo_pct: Number(payload.ajuste_comercial_combo_pct ?? 0),
        cargo_pack_combo: Number(payload.cargo_pack_combo ?? 0),
        iva_pct: Number(payload.iva_pct ?? validado.iva_sugerido_pct ?? 21),
        alicuota_iibb_lamda_pct: Number(payload.alicuota_iibb_lamda_pct ?? 4),
        margen_sugerido_gestor_pct: Number(prop.margen_gestor_default_pct || 30),
        precio_manual_override: payload.precio_manual_override
    });

    const baseLamda = Number(estructura.precio_base_nodo_final || 0);
    const precioExplicit = Number(payload.precio_sugerido_vecino || 0);
    const precioObj = Number(prop.precio_objetivo_vecino || 0);
    const opcionesMargen = precioExplicit >= baseLamda && precioExplicit > 0
        ? { modo: 'precio', precio_tienda: precioExplicit }
        : (precioObj > baseLamda
            ? { modo: 'precio', precio_tienda: precioObj }
            : { modo: 'margen', margen_pct: Number(payload.margen_gestor_pct ?? prop.margen_gestor_default_pct ?? 30) });

    const ofertaCalc = nodosBarrialesService.calcularPrecioYGananciaNetaOfertaNodo({
        costo_base_lamda: baseLamda,
        alicuota_iva_margen_pct: Number(prop.alicuota_iva_margen_pct ?? 21),
        alicuota_iibb_margen_pct: Number(prop.alicuota_iibb_margen_pct ?? 4),
        ...opcionesMargen
    });

    const notaRespuesta = String(
        payload.respuesta_lamda ||
        `🧪 Combo simulado aprobado: Costo Base $${baseLamda.toLocaleString('es-AR')} · Sugerido Tienda $${ofertaCalc.precio_tienda.toLocaleString('es-AR')} · Ganancia neta estimada $${ofertaCalc.ganancia_neta_nodo.toLocaleString('es-AR')} (${ofertaCalc.margen_pct}%). (Práctica sin alta en catálogo real).`
    ).trim().slice(0, 800);

    const simulacionCotizacionJson = {
        simulacion: true,
        tipo: 'COMBO',
        estado: 'APROBADA_SIMULADA',
        firma_composicion: validado.firma_composicion,
        kilos_unidad_total: validado.kilos_unidad_total,
        unidades_hijas_totales: validado.unidades_hijas_totales,
        costo_componentes: estructura.costo_componentes,
        suma_bases_hijos: estructura.suma_bases_hijos,
        costo_envase_aplicado: estructura.costo_envase_aplicado,
        costo_mano_obra_aplicado: estructura.costo_mano_obra_aplicado,
        costo_puro_total: estructura.costo_puro_total,
        margen_lamda_pct: estructura.margen_lamda_pct,
        precio_base_nodo_neto: estructura.precio_base_nodo_neto,
        iva_pct: estructura.iva_pct,
        precio_base_nodo_final: baseLamda,
        precio_sugerido_vecino: ofertaCalc.precio_tienda,
        margen_sugerido_gestor_pct: ofertaCalc.margen_pct,
        excedente_bruto_unidad: ofertaCalc.excedente_bruto,
        retencion_fiscal_unitaria: ofertaCalc.retencion_fiscal_unitaria,
        ganancia_neta_estimada_unidad: ofertaCalc.ganancia_neta_nodo,
        alicuota_iva_margen_pct: ofertaCalc.alicuota_iva_pct,
        alicuota_iibb_margen_pct: ofertaCalc.alicuota_iibb_pct,
        componentes: (validado.componentes || []).map(c => ({
            sku: c.componente_articulo_id,
            nombre_oficial: c.descripcion_generada || c.nombre_publico || c.componente_articulo_id,
            cantidad: Number(c.cantidad || 1),
            precio_base_nodo_hijo: Number(c.precio_base_nodo_hijo || 0)
        })),
        evaluado_por: String(payload.actor || (opciones.origen === 'GESTOR' ? 'Auto-simulación Gestor' : 'Administración LAMDA')).trim(),
        evaluado_at: new Date().toISOString()
    };

    const updRes = await db.query(
        `UPDATE public.nodos_propuestas_combos
         SET estado = 'APROBADA_SIMULADA',
             respuesta_lamda = $2,
             simulacion_cotizacion_json = $3::jsonb,
             articulo_catalogo_id = NULL,
             combo_sku_creado = NULL,
             updated_at = NOW()
         WHERE id = $1::int
         RETURNING *`,
        [pid, notaRespuesta, JSON.stringify(simulacionCotizacionJson)]
    );

    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        propuesta: updRes.rows[0],
        cotizacion_simulada: simulacionCotizacionJson
    };
}

function _normalizarResumenDesdeFulfillment(res, extra = {}) {
    return {
        cantidad_ordenes: Number(res.cantidad_ordenes || 0),
        subtotal_productos: round2(res.subtotal_productos),
        envio_cobrado_clientes: round2(res.envio_cobrado_clientes),
        total_vecino: round2(res.total_ingresos_brutos),
        total_base_lamda: round2(res.costo_base_lamda),
        retencion_iva_margen: round2(res.retencion_iva_margen),
        retencion_iibb_margen: round2(res.retencion_iibb_margen),
        retencion_fiscal_margen: round2(res.retencion_fiscal_margen),
        costo_empaque_neto: round2(res.costo_empaque_neto),
        iva_empaque: round2(res.iva_empaque),
        costo_empaque_lamda: round2(res.costo_empaque_lamda),
        costo_flete_lamda: round2(res.costo_flete_lamda),
        cobertura_fiscal_flete: round2(res.cobertura_fiscal_flete),
        ganancia_neta_gestor: round2(res.utilidad_neta_creador),
        total_transferencias_lamda: round2(res.total_transferencias_lamda),
        total_efectivo_mano_gestor: round2(res.total_efectivo_mano_gestor),
        direccion_compensacion: res.direccion_compensacion || 'SALDADO_EXACTO',
        monto_compensacion_final: round2(res.monto_compensacion_final),
        ...extra
    };
}

function _normalizarResumenDesdeCanasto(cuadro, pedidos = [], extra = {}) {
    const costoFlete = round2(pedidos.reduce((acc, p) => acc + Number(p.costo_flete_lamda ?? p.postal_costo_flete_lamda ?? 0), 0));
    const cobFlete = round2(pedidos.reduce((acc, p) => acc + Number(p.postal_cobertura_fiscal_flete || 0), 0));
    return {
        cantidad_ordenes: Number(cuadro.total_pedidos || 0),
        subtotal_productos: round2(cuadro.total_subtotal_productos),
        envio_cobrado_clientes: round2(cuadro.total_envios_barriales_gestor),
        total_vecino: round2(cuadro.total_venta_vecinos),
        total_base_lamda: round2(cuadro.total_base_lamda),
        retencion_iva_margen: round2(cuadro.total_retencion_iva_margen),
        retencion_iibb_margen: round2(cuadro.total_retencion_iibb_margen),
        retencion_fiscal_margen: round2(cuadro.total_retencion_fiscal_margen),
        costo_empaque_neto: round2(cuadro.total_costo_empaque_neto),
        iva_empaque: round2(cuadro.total_iva_empaque),
        costo_empaque_lamda: round2(cuadro.total_costo_empaque_lamda),
        costo_flete_lamda: costoFlete,
        cobertura_fiscal_flete: cobFlete,
        ganancia_neta_gestor: round2(cuadro.ganancia_neta_gestor),
        total_transferencias_lamda: round2(cuadro.transferencias_esperadas),
        total_efectivo_mano_gestor: round2(cuadro.efectivo_esperado),
        direccion_compensacion: cuadro.direccion_compensacion || 'SALDADO_EXACTO',
        monto_compensacion_final: round2(cuadro.monto_compensacion_final),
        ...extra
    };
}

/**
 * Calcula y consolida en tiempo real las ganancias, márgenes, retenciones y
 * costos simulados de un Nodo utilizando exactamente la matemática real de liquidación.
 */
async function obtenerSimuladorGananciasModoPrueba(nodoId, opciones = {}) {
    await nodosBarrialesService.asegurarEsquemaNodosBarriales();

    const nid = Number(nodoId || 0);
    if (!nid) throw crearErrorHttp('ID de Nodo inválido.', 400);

    const nodoRes = await db.query('SELECT * FROM public.nodos_maestro WHERE id = $1::int LIMIT 1', [nid]);
    if (nodoRes.rows.length === 0) {
        throw crearErrorHttp('Nodo no encontrado.', 404);
    }
    const nodo = nodoRes.rows[0];
    if (opciones.origen === 'GESTOR' && opciones.nodo_id_restringido && Number(nodo.id) !== Number(opciones.nodo_id_restringido)) {
        throw crearErrorHttp('No autorizado para consultar ganancias de otro Nodo.', 403, 'NODO_NO_AUTORIZADO');
    }

    const [pedsRes, cansRes, liqsRes, movsRes, propFraccRes, propCmbRes] = await Promise.all([
        db.query(
            `SELECT npv.*,
                    nle.codigo_canasto, COALESCE(nle.liquidacion_cerrada, false) AS canasto_liquidacion_cerrada,
                    npep.operador_postal AS postal_operador,
                    npep.numero_tracking AS postal_numero_tracking,
                    npep.costo_envio_cliente AS postal_costo_envio_cliente,
                    npep.costo_flete_lamda AS postal_costo_flete_lamda,
                    COALESCE(npep.cobertura_fiscal_flete, 0) AS postal_cobertura_fiscal_flete
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_lotes_estacion nle ON nle.id = npv.lote_canasto_id
             LEFT JOIN public.nodos_pedidos_envios_postales npep ON npep.pedido_id = npv.id
             WHERE npv.nodo_id = $1::int
               AND COALESCE(npv.es_simulacion, false) = true
               AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
             ORDER BY npv.id DESC`,
            [nid]
        ),
        db.query(
            `SELECT * FROM public.nodos_lotes_estacion
             WHERE nodo_id = $1::int AND COALESCE(es_simulacion, false) = true
             ORDER BY id DESC`,
            [nid]
        ),
        db.query(
            `SELECT * FROM public.nodos_liquidaciones_lote
             WHERE nodo_id = $1::int AND COALESCE(es_simulacion, false) = true
             ORDER BY id DESC`,
            [nid]
        ),
        db.query(
            `SELECT COALESCE(SUM(COALESCE(signo, 0) * COALESCE(monto, 0)), 0)::numeric(14,2) AS saldo_simulado,
                    COUNT(*)::int AS cantidad_movimientos
             FROM public.nodos_movimientos_cta_cte
             WHERE nodo_id = $1::int AND COALESCE(es_simulacion, false) = true`,
            [nid]
        ),
        db.query(
            `SELECT estado, COUNT(*)::int AS cnt
             FROM public.nodos_propuestas_fracciones
             WHERE nodo_solicitante_id = $1::int AND COALESCE(es_simulacion, false) = true
             GROUP BY estado`,
            [nid]
        ),
        db.query(
            `SELECT estado, COUNT(*)::int AS cnt
             FROM public.nodos_propuestas_combos
             WHERE nodo_solicitante_id = $1::int AND COALESCE(es_simulacion, false) = true
             GROUP BY estado`,
            [nid]
        )
    ]);

    const ordenes = pedsRes.rows;
    const modulosNodo = nodosBarrialesService.resolverModulosActivosNodo(nodo);
    const usaCanastos = Boolean(modulosNodo.canasto_consolidado);

    const ordenesCerradas = ordenes.filter(o => Boolean(o.liquidacion_id) || Boolean(o.canasto_liquidacion_cerrada));
    const ordenesEnCurso = ordenes.filter(o => !o.liquidacion_id && !o.canasto_liquidacion_cerrada);

    const calcularBloque = (lista) => {
        if (!usaCanastos || lista.some(o => esPedidoPerfilFulfillment(o, nodo))) {
            const resFul = nodosBarrialesService.calcularResumenCorteFulfillment(lista, nodo);
            return _normalizarResumenDesdeFulfillment(resFul);
        }
        const canastoCtx = {
            alicuota_iva_margen_pct: nodo.alicuota_iva_margen_pct,
            alicuota_iibb_margen_pct: nodo.alicuota_iibb_margen_pct
        };
        const cuadro = nodosBarrialesService.calcularCuadroLiquidacionCanasto(canastoCtx, lista);
        return _normalizarResumenDesdeCanasto(cuadro, lista);
    };

    const acumulado = calcularBloque(ordenes);
    const enCurso = calcularBloque(ordenesEnCurso);
    const cerradas = calcularBloque(ordenesCerradas);

    const detalleCanastos = cansRes.rows.map(c => {
        const pedsCan = ordenes.filter(o => Number(o.lote_canasto_id) === Number(c.id));
        const cuadro = nodosBarrialesService.calcularCuadroLiquidacionCanasto({ ...c, ...nodo }, pedsCan);
        return {
            id: Number(c.id),
            codigo_canasto: c.codigo_canasto,
            estado_canasto: c.estado_canasto,
            liquidacion_cerrada: Boolean(c.liquidacion_cerrada),
            liquidacion_id: c.liquidacion_id ? Number(c.liquidacion_id) : null,
            ..._normalizarResumenDesdeCanasto(cuadro, pedsCan)
        };
    });

    const margenNetoEfectivoPct = acumulado.total_vecino > 0
        ? round2((acumulado.ganancia_neta_gestor / acumulado.total_vecino) * 100)
        : 0;

    const propsFraccMap = Object.fromEntries(propFraccRes.rows.map(r => [r.estado, Number(r.cnt)]));
    const propsCmbMap = Object.fromEntries(propCmbRes.rows.map(r => [r.estado, Number(r.cnt)]));

    return {
        ok: true,
        simulated: true,
        nodo_id: Number(nodo.id),
        slug: nodo.slug,
        nombre_marca: nodo.nombre_marca,
        perfil_operativo: String(nodo.perfil_operativo || 'VECINOS').toUpperCase(),
        modo_prueba: Boolean(nodo.modo_prueba),
        alicuota_iva_margen_pct: Number(nodo.alicuota_iva_margen_pct ?? 21),
        alicuota_iibb_margen_pct: Number(nodo.alicuota_iibb_margen_pct ?? 4),
        total_vecino: acumulado.total_vecino,
        subtotal_productos: acumulado.subtotal_productos,
        envio_cobrado_clientes: acumulado.envio_cobrado_clientes,
        total_base_lamda: acumulado.total_base_lamda,
        retencion_iva_margen: acumulado.retencion_iva_margen,
        retencion_iibb_margen: acumulado.retencion_iibb_margen,
        retencion_fiscal_margen: acumulado.retencion_fiscal_margen,
        costo_empaque_neto: acumulado.costo_empaque_neto,
        iva_empaque: acumulado.iva_empaque,
        costo_empaque_lamda: acumulado.costo_empaque_lamda,
        costo_flete_lamda: acumulado.costo_flete_lamda,
        cobertura_fiscal_flete: acumulado.cobertura_fiscal_flete,
        ganancia_neta_gestor: acumulado.ganancia_neta_gestor,
        ganancia_en_curso: enCurso.ganancia_neta_gestor,
        ganancia_liquidada: cerradas.ganancia_neta_gestor,
        margen_neto_efectivo_pct: margenNetoEfectivoPct,
        direccion_compensacion: acumulado.direccion_compensacion,
        monto_compensacion_final: acumulado.monto_compensacion_final,
        cantidad_ordenes: acumulado.cantidad_ordenes,
        cantidad_en_curso: enCurso.cantidad_ordenes,
        cantidad_liquidadas: cerradas.cantidad_ordenes,
        saldo_cta_cte_simulado: round2(movsRes.rows[0]?.saldo_simulado || 0),
        cantidad_movimientos_cta_cte_simulados: Number(movsRes.rows[0]?.cantidad_movimientos || 0),
        en_curso: enCurso,
        cerradas,
        liquidaciones_simuladas: liqsRes.rows,
        detalle_canastos: detalleCanastos,
        detalle_ordenes: ordenes.map(o => ({
            id: Number(o.id),
            codigo_pedido: o.codigo_pedido,
            vecino_nombre: o.vecino_nombre,
            modalidad_entrega: o.modalidad_entrega,
            medio_pago: o.medio_pago,
            estado_pago: o.estado_pago,
            estado_operativo: o.estado_operativo,
            hito_tracking_actual: Number(o.hito_tracking_actual || 1),
            total_vecino: round2(o.total_vecino),
            total_base_lamda: round2(o.total_base_lamda),
            retencion_fiscal_margen: round2(o.retencion_fiscal_margen),
            costo_empaque_lamda: round2(o.costo_empaque_lamda),
            costo_flete_lamda: round2(o.costo_flete_lamda ?? o.postal_costo_flete_lamda ?? 0),
            ganancia_neta_estimada: round2(
                Number(o.total_vecino || 0)
                - Number(o.total_base_lamda || 0)
                - Number(o.retencion_fiscal_margen || 0)
                - Number(o.costo_empaque_lamda || 0)
                - Number(o.costo_flete_lamda ?? o.postal_costo_flete_lamda ?? 0)
                - Number(o.postal_cobertura_fiscal_flete || 0)
            ),
            liquidacion_id: o.liquidacion_id ? Number(o.liquidacion_id) : null,
            codigo_canasto: o.codigo_canasto || null
        })),
        propuestas_simuladas_resumen: {
            fracciones: propsFraccMap,
            combos: propsCmbMap
        }
    };
}

module.exports = {
    ACCIONES_HITO_VALIDAS,
    ejecutarAccionSimuladaPedido,
    ejecutarAccionSimuladaCanasto,
    ejecutarCierreLiquidacionSimuladaNodo,
    cotizarYAprobarPropuestaFraccionSimulada,
    cotizarYAprobarPropuestaComboSimulada,
    obtenerSimuladorGananciasModoPrueba
};
