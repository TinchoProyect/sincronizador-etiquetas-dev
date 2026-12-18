'use strict';

/**
 * Puente Idempotente hacia "sistema-gestion-proveedores-2" (Supabase Compras/Proveedores).
 * Deriva únicamente el SOBRANTE NO VENDIDO al arribo a depósito hacia el circuito
 * tradicional de compras / cuenta corriente con el productor (0% comisión Pool).
 *
 * BLINDAJE DE LABORATORIO:
 * En DB_NAME === 'etiquetas_pruebas' o LAMDA_MODO_LABORATORIO === 'true', JAMÁS
 * escribe en Supabase Producción: simula la derivación localmente como 'SIMULADO_LAB'.
 */

const { supabaseFetch } = require('../../produccion/utils/supabaseHelper');

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

async function registrarEventoRemanente(db, {
    campanaId,
    actorId,
    actorNombre,
    tipoEvento,
    estadoAnterior,
    estadoNuevo,
    payload
}) {
    await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, estado_anterior, estado_nuevo,
            visible_cliente, payload
         ) VALUES ($1,'LAMDA_ADMIN',$2,$3,$4,'REMANENTE',$5,$6,FALSE,$7::jsonb)`,
        [
            Number(campanaId),
            actorId !== null && actorId !== undefined ? String(actorId) : null,
            String(actorNombre || 'Operador LAMDA').slice(0, 140),
            String(tipoEvento),
            estadoAnterior || null,
            estadoNuevo || null,
            JSON.stringify(payload || {})
        ]
    );
}

const SUPABASE_REST_URL = 'https://wofttcnpipozwupmpuul.supabase.co/rest/v1';

function esModoLaboratorioPuente() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1' || process.env.NODE_ENV === 'test';
}

async function postSupabaseRest(pathWithQuery, body, serviceKey) {
    const url = `${SUPABASE_REST_URL}${pathWithQuery}`;
    const headers = {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
    };
    const resp = await supabaseFetch(
        url,
        {
            method: 'POST',
            headers,
            body: JSON.stringify(body)
        },
        1,
        400,
        8000
    );
    if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        throw new Error(`Supabase HTTP ${resp.status}: ${txt.slice(0, 300)}`);
    }
    const data = await resp.json().catch(() => ([]));
    return Array.isArray(data) ? data[0] : data;
}

/**
 * Deriva idempotente del remanente no vendido en el Pool al arribo a depósito LAMDA.
 * @param {import('pg').Pool | import('pg').PoolClient} db
 */
async function derivarRemanenteAComprasLamda(db, {
    campanaId,
    cajasSobrantes = null,
    costoUnitarioNeto = null,
    modalidadPago = 'CONSIGNACION_A_ROTACION',
    numeroRemito = null,
    notas = '',
    actorUsuarioId = 1,
    actorNombre = 'Operador LAMDA'
}) {
    const campRes = await db.query(
        `SELECT c.*, p.razon_social AS productor_razon_social, p.nombre_marca AS productor_marca,
                p.cuit AS productor_cuit, p.proveedor_supabase_id
         FROM public.pool_campanas c
         JOIN public.pool_productores p ON p.id = c.productor_id
         WHERE c.id = $1
         LIMIT 1`,
        [Number(campanaId)]
    );
    if (campRes.rowCount === 0) {
        throw crearErrorHttp(404, 'Campaña/viaje no encontrado.');
    }
    const camp = campRes.rows[0];
    const idempotencyKey = `POOL-REMANENTE:${camp.codigo}`;

    // Idempotencia estricta: si ya existe una derivación no errónea para este viaje, devolverla tal cual
    const dupRes = await db.query(
        `SELECT * FROM public.pool_remanente_derivaciones WHERE idempotency_key = $1 LIMIT 1`,
        [idempotencyKey]
    );
    if (dupRes.rowCount > 0 && dupRes.rows[0].estado_puente !== 'ERROR') {
        return {
            ya_derivado: true,
            simulacion_lab: dupRes.rows[0].estado_puente === 'SIMULADO_LAB',
            derivacion: dupRes.rows[0]
        };
    }

    const cajasDetectadas = Number(
        cajasSobrantes !== null && cajasSobrantes !== undefined
            ? cajasSobrantes
            : camp.cajas_sobrantes_detectadas || 0
    );
    if (!Number.isFinite(cajasDetectadas) || cajasDetectadas <= 0) {
        throw crearErrorHttp(400, 'No hay cajas sobrantes positivas registradas para derivar a Compras LAMDA.');
    }

    const pesoCajaKg = Number(camp.peso_neto_caja_kg || 0);
    const kilosSobrantes = Number((cajasDetectadas * pesoCajaKg).toFixed(3));
    const costoDefault = Number(camp.precio_prod_arribo_neto || camp.precio_productor_neto_caja || 0);
    const costoFinal = Number(
        costoUnitarioNeto !== null && costoUnitarioNeto !== undefined
            ? costoUnitarioNeto
            : costoDefault
    );
    const modNorm = String(modalidadPago || 'CONSIGNACION_A_ROTACION').trim().toUpperCase().slice(0, 60);
    const codigoDerivacion = `REM-${camp.codigo}`;

    const payloadCanónico = {
        idempotency_key: idempotencyKey,
        codigo_derivacion: codigoDerivacion,
        campana_id: Number(camp.id),
        campana_codigo: camp.codigo,
        productor_id: Number(camp.productor_id),
        productor_razon_social: camp.productor_razon_social,
        productor_cuit: camp.productor_cuit,
        proveedor_supabase_id: camp.proveedor_supabase_id || null,
        producto_nombre: camp.producto_nombre,
        tipo_envase: camp.tipo_envase,
        peso_neto_caja_kg: pesoCajaKg,
        cajas_sobrantes: cajasDetectadas,
        kilos_sobrantes: kilosSobrantes,
        costo_unitario_acordado_neto: costoFinal,
        modalidad_pago_acordada: modNorm,
        comision_pool_aplicada: 0,
        numero_remito: numeroRemito || `POOL-${camp.codigo}`,
        notas: String(notas || `Sobrante no pre-vendido en Pool ${camp.codigo} derivado a Compras LAMDA (0% comisión Pool).`).slice(0, 500)
    };

    const isLab = esModoLaboratorioPuente();
    let estadoPuente = 'SIMULADO_LAB';
    let supabasePedidoId = null;
    let supabaseRecepcionId = null;
    let respuestaSupabase = {};
    let errorUltimo = null;

    if (isLab) {
        supabasePedidoId = 900000 + Number(camp.id);
        supabaseRecepcionId = 950000 + Number(camp.id);
        respuestaSupabase = {
            simulado: true,
            entorno: 'LABORATORIO_ETIQUETAS_PRUEBAS',
            mensaje: 'Derivación simulada localmente sin escribir en Supabase Producción.',
            pedido_b2b_cabecera_simulado: {
                id: supabasePedidoId,
                canal_compra: 'POOL_REMANENTE',
                id_operacion_plataforma: idempotencyKey
            },
            recepciones_fisicas_cabecera_simulado: {
                id: supabaseRecepcionId,
                estado_conciliacion: 'PENDIENTE_FACTURA_CONSIGNACION'
            }
        };
    } else {
        const serviceKey = String(process.env.SUPABASE_SERVICE_KEY || '').trim();
        if (!serviceKey) {
            throw crearErrorHttp(400, 'Falta SUPABASE_SERVICE_KEY para enviar el sobrante a Proveedores.');
        }
        if (!camp.proveedor_supabase_id) {
            throw crearErrorHttp(400, 'El productor no tiene vinculado proveedor_supabase_id en su Acuerdo Marco.');
        }
        try {
            const cab = await postSupabaseRest(
                '/pedidos_b2b_cabecera',
                {
                    proveedor_id: camp.proveedor_supabase_id,
                    fecha_emision: new Date().toISOString().slice(0, 10),
                    estado: 'RECIBIDO',
                    tipo_documento: 'REMANENTE_POOL',
                    canal_compra: 'POOL_REMANENTE',
                    id_operacion_plataforma: idempotencyKey,
                    notas_adjuntas: payloadCanónico.notas
                },
                serviceKey
            );
            supabasePedidoId = Number(cab.id);

            const item = await postSupabaseRest(
                '/pedidos_b2b_items',
                {
                    pedido_id: supabasePedidoId,
                    producto_codigo: camp.codigo,
                    producto_descripcion: `${camp.producto_nombre} (${camp.tipo_envase})`,
                    cantidad: cajasDetectadas,
                    valor_unitario_ref: costoFinal,
                    unidad_ref: 'CAJA',
                    cant_bult: cajasDetectadas,
                    cant_valor: pesoCajaKg
                },
                serviceKey
            );

            const recCab = await postSupabaseRest(
                '/recepciones_fisicas_cabecera',
                {
                    pedido_id: supabasePedidoId,
                    fecha_recepcion: new Date().toISOString().slice(0, 10),
                    numero_remito: payloadCanónico.numero_remito,
                    estado: 'COMPLETADA',
                    notas: payloadCanónico.notas,
                    estado_conciliacion: 'PENDIENTE_FACTURA'
                },
                serviceKey
            );
            supabaseRecepcionId = Number(recCab.id);

            const recItem = await postSupabaseRest(
                '/recepciones_fisicas_items',
                {
                    recepcion_id: supabaseRecepcionId,
                    pedido_item_id: Number(item.id),
                    cantidad_esperada: cajasDetectadas,
                    cantidad_recibida: cajasDetectadas,
                    costo_unitario: costoFinal,
                    iva_porcentaje: Number(camp.alicuota_iva_producto || 21)
                },
                serviceKey
            );

            estadoPuente = 'ENVIADO_SUPABASE';
            respuestaSupabase = { cab, item, recCab, recItem };
        } catch (err) {
            estadoPuente = 'ERROR';
            errorUltimo = err.message;
            respuestaSupabase = { error: err.message };
        }
    }

    let rowDerivacion;
    if (dupRes.rowCount > 0) {
        const upd = await db.query(
            `UPDATE public.pool_remanente_derivaciones
             SET cajas_sobrantes = $2, kilos_sobrantes = $3, costo_unitario_acordado_neto = $4,
                 modalidad_pago_acordada = $5, proveedor_supabase_id = $6,
                 supabase_pedido_id = $7, supabase_recepcion_id = $8,
                 estado_puente = $9, payload_enviado = $10::jsonb,
                 respuesta_supabase = $11::jsonb, error_ultimo = $12,
                 derivado_por_usuario_id = $13, updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                dupRes.rows[0].id,
                cajasDetectadas,
                kilosSobrantes,
                costoFinal,
                modNorm,
                camp.proveedor_supabase_id || null,
                supabasePedidoId,
                supabaseRecepcionId,
                estadoPuente,
                JSON.stringify(payloadCanónico),
                JSON.stringify(respuestaSupabase),
                errorUltimo,
                actorUsuarioId
            ]
        );
        rowDerivacion = upd.rows[0];
    } else {
        const ins = await db.query(
            `INSERT INTO public.pool_remanente_derivaciones (
                campana_id, codigo_derivacion, idempotency_key,
                cajas_sobrantes, kilos_sobrantes, costo_unitario_acordado_neto,
                modalidad_pago_acordada, proveedor_supabase_id,
                supabase_pedido_id, supabase_recepcion_id, estado_puente,
                payload_enviado, respuesta_supabase, error_ultimo, derivado_por_usuario_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,$14,$15)
             RETURNING *`,
            [
                Number(camp.id),
                codigoDerivacion,
                idempotencyKey,
                cajasDetectadas,
                kilosSobrantes,
                costoFinal,
                modNorm,
                camp.proveedor_supabase_id || null,
                supabasePedidoId,
                supabaseRecepcionId,
                estadoPuente,
                JSON.stringify(payloadCanónico),
                JSON.stringify(respuestaSupabase),
                errorUltimo,
                actorUsuarioId
            ]
        );
        rowDerivacion = ins.rows[0];
    }

    if (estadoPuente !== 'ERROR') {
        await db.query(
            `UPDATE public.pool_campanas
             SET cajas_sobrantes_detectadas = $2,
                 remanente_derivado_compras = TRUE,
                 remanente_derivado_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [Number(camp.id), cajasDetectadas]
        );
    }

    await registrarEventoRemanente(db, {
        campanaId: camp.id,
        actorId: String(actorUsuarioId || ''),
        actorNombre,
        tipoEvento: estadoPuente === 'ERROR' ? 'REMANENTE_DERIVACION_ERROR' : 'REMANENTE_DERIVADO_COMPRAS',
        estadoAnterior: camp.remanente_derivado_compras ? 'DERIVADO' : 'PENDIENTE',
        estadoNuevo: estadoPuente,
        payload: {
            idempotency_key: idempotencyKey,
            cajas_sobrantes: cajasDetectadas,
            kilos_sobrantes: kilosSobrantes,
            supabase_pedido_id: supabasePedidoId,
            supabase_recepcion_id: supabaseRecepcionId,
            estado_puente: estadoPuente
        }
    });

    if (estadoPuente === 'ERROR') {
        throw crearErrorHttp(502, `Error al derivar sobrante a Proveedores: ${errorUltimo}`);
    }

    return {
        ya_derivado: false,
        simulacion_lab: estadoPuente === 'SIMULADO_LAB',
        derivacion: rowDerivacion
    };
}

module.exports = {
    esModoLaboratorioPuente,
    derivarRemanenteAComprasLamda
};
