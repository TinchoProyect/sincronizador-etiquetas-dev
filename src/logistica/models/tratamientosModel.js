const { pool } = require('../config/database');
const crypto = require('crypto');
const {
    vincularContactoRetiroEnClienteBunker,
    obtenerDomicilioPredeterminadoCliente,
    buscarArticuloPorCodigoCanonico
} = require('../services/retirosCheckinService');
const { sincronizarMetadatosEvidenciasOrden } = require('../services/retirosEvidenciasService');

class TratamientosModel {
    /**
     * @param {number} id_cliente
     * @param {number|null} id_domicilio_entrega
     * @returns {Promise<Object>}
     */
    static async crearQRPreCheckIn(id_cliente, id_domicilio_entrega = null) {
        const hash = crypto.randomBytes(32).toString('hex');
        const domId = id_domicilio_entrega ? parseInt(id_domicilio_entrega, 10) : null;
        const query = `
            INSERT INTO ordenes_tratamiento (
                id_cliente,
                id_domicilio_entrega,
                codigo_qr_hash,
                estado_logistico,
                fecha_creacion
            ) VALUES ($1, $2, $3, 'PENDIENTE_CLIENTE', NOW())
            RETURNING id, codigo_qr_hash, id_domicilio_entrega
        `;
        const result = await pool.query(query, [id_cliente, domId, hash]);
        return result.rows[0];
    }

    /**
     * @param {string} hash
     * @returns {Promise<Object>}
     */
    static async obtenerInfoSesion(hash) {
        const query = `
            SELECT 
                o.id, o.id_cliente, o.id_ruta, o.id_domicilio_entrega,
                o.estado_logistico, o.estado_tratamiento,
                c.nombre, c.apellido, c.cliente_id,
                bc.id AS bunker_cliente_id,
                bc.codigo_bunker_cliente,
                bc.cliente_nombre AS cliente_nombre_comercial,
                bc.razon_social AS cliente_razon_social,
                o.responsable_nombre, o.responsable_apellido, o.responsable_cargo, o.responsable_celular,
                o.chofer_nombre, o.fecha_validacion_chofer,
                o.ultimo_envio_checkin_at, o.ultimo_envio_checkin_info,
                (SELECT json_build_object(
                    'articulo_numero', d.articulo_numero,
                    'descripcion_externa', d.descripcion_externa,
                    'kilos', d.kilos,
                    'bultos', d.bultos,
                    'tipo_bulto', COALESCE(d.tipo_bulto, 'Bolsa'),
                    'motivo', d.motivo,
                    'codigo_articulo_informado', d.codigo_articulo_informado,
                    'numero_lote_informado', d.numero_lote_informado,
                    'sin_datos_etiqueta', COALESCE(d.sin_datos_etiqueta, false),
                    'motivo_sin_etiqueta', d.motivo_sin_etiqueta,
                    'articulo_numero_sugerido', d.articulo_numero_sugerido,
                    'articulo_descripcion_sugerida', d.articulo_descripcion_sugerida,
                    'articulo_origen_sugerencia', d.articulo_origen_sugerencia
                ) FROM ordenes_tratamiento_detalles d WHERE d.id_orden_tratamiento = o.id ORDER BY d.id DESC LIMIT 1) as detalles,
                
                (SELECT json_build_object(
                    'operario', m.usuario,
                    'kilos_resultantes', m.cantidad,
                    'observaciones', m.observaciones,
                    'fecha', m.fecha_movimiento
                ) FROM mantenimiento_movimientos m WHERE m.id_orden_tratamiento = o.id AND m.tipo_movimiento = 'RETORNO_TRATAMIENTO' ORDER BY m.id DESC LIMIT 1) as planta,
                
                (SELECT json_build_object(
                    'receptor', e.receptor_nombre,
                    'firma_digital', e.firma_digital,
                    'fecha', e.fecha_entrega
                ) FROM entregas_eventos e WHERE e.id_orden_tratamiento = o.id ORDER BY e.id DESC LIMIT 1) as entrega,
                
                (SELECT m.estado FROM mantenimiento_movimientos m WHERE m.id_orden_tratamiento = o.id ORDER BY m.id DESC LIMIT 1) as inventario_estado
                
            FROM ordenes_tratamiento o
            LEFT JOIN clientes c ON o.id_cliente = c.cliente_id
            LEFT JOIN bunker_clientes bc ON (
                (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
                OR bc.lomas_soft_id = o.id_cliente::text
            )
            WHERE o.codigo_qr_hash = $1
            LIMIT 1
        `;
        const result = await pool.query(query, [hash]);
        return result.rows[0];
    }

    /**
     * @param {string} hash
     * @param {Object} formData
     * @returns {Promise<Object>}
     */
    static async recibirDatosCliente(hash, formData) {
        return this.guardarCheckinPublico(hash, formData, { soloPrimeraVez: true });
    }

    /**
     * Guarda o actualiza el Pre-retiro / Check-in público (permite editar mientras
     * esté PENDIENTE_CLIENTE o PENDIENTE_VALIDACION), vincula contacto en Búnker y
     * auto-asigna domicilio predeterminado si aún faltaba.
     */
    static async guardarCheckinPublico(hash, formData, opts = {}) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const getOrden = await client.query(
                `SELECT id, id_cliente, id_domicilio_entrega, estado_logistico
                 FROM public.ordenes_tratamiento
                 WHERE codigo_qr_hash = $1
                 FOR UPDATE`,
                [hash]
            );
            if (getOrden.rowCount === 0) throw new Error('QR Inválido o inexistente');

            const orden = getOrden.rows[0];
            if (opts.soloPrimeraVez && orden.estado_logistico !== 'PENDIENTE_CLIENTE') {
                throw new Error('Esta orden ya fue completada o está en proceso validatorio');
            }
            if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(orden.estado_logistico)) {
                throw new Error('Esta orden ya fue retirada o procesada y no admite cambios públicos');
            }

            const {
                articulo_numero = null,
                descripcion_externa,
                kilos,
                bultos,
                tipo_bulto = 'Bolsa',
                motivo,
                responsable_nombre = null,
                responsable_apellido = null,
                responsable_cargo = null,
                responsable_celular = null,
                codigo_articulo_informado = null,
                numero_lote_informado = null,
                sin_datos_etiqueta = false,
                motivo_sin_etiqueta = null
            } = formData;

            let domId = orden.id_domicilio_entrega;
            if (!domId) {
                const domPred = await obtenerDomicilioPredeterminadoCliente(client, orden.id_cliente);
                domId = domPred?.id || null;
            }

            await client.query('DELETE FROM public.ordenes_tratamiento_detalles WHERE id_orden_tratamiento = $1', [orden.id]);

            const sinEtiqBool = Boolean(sin_datos_etiqueta);
            const artNumeroFinal = sinEtiqBool ? null : (String(codigo_articulo_informado || articulo_numero || '').trim() || null);
            const codArtFinal = sinEtiqBool ? null : (codigo_articulo_informado || null);
            const loteFinal = sinEtiqBool ? null : (numero_lote_informado || null);
            const artMatch = artNumeroFinal
                ? await buscarArticuloPorCodigoCanonico(client, artNumeroFinal)
                : { found: false };
            const sugNum = (!sinEtiqBool && artMatch.found) ? artMatch.articulo_numero : null;
            const sugDesc = (!sinEtiqBool && artMatch.found) ? artMatch.descripcion : null;
            const sugOrig = (!sinEtiqBool && artMatch.found) ? artMatch.origen : null;

            await client.query(
                `INSERT INTO public.ordenes_tratamiento_detalles (
                    id_orden_tratamiento,
                    articulo_numero,
                    descripcion_externa,
                    kilos,
                    bultos,
                    tipo_bulto,
                    motivo,
                    codigo_articulo_informado,
                    numero_lote_informado,
                    sin_datos_etiqueta,
                    motivo_sin_etiqueta,
                    articulo_numero_sugerido,
                    articulo_descripcion_sugerida,
                    articulo_origen_sugerencia
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
                [
                    orden.id,
                    artNumeroFinal,
                    descripcion_externa || null,
                    kilos,
                    bultos,
                    String(tipo_bulto || 'Bolsa').trim() || 'Bolsa',
                    motivo,
                    codArtFinal,
                    loteFinal,
                    sinEtiqBool,
                    motivo_sin_etiqueta || null,
                    sugNum,
                    sugDesc,
                    sugOrig
                ]
            );

            await client.query(
                `UPDATE public.ordenes_tratamiento
                 SET estado_logistico = 'PENDIENTE_VALIDACION',
                     id_domicilio_entrega = COALESCE(id_domicilio_entrega, $2),
                     responsable_nombre = COALESCE(NULLIF($3, ''), responsable_nombre),
                     responsable_apellido = COALESCE(NULLIF($4, ''), responsable_apellido),
                     responsable_cargo = COALESCE(NULLIF($5, ''), responsable_cargo),
                     responsable_celular = COALESCE(NULLIF($6, ''), responsable_celular)
                 WHERE id = $1`,
                [
                    orden.id,
                    domId,
                    String(responsable_nombre || '').trim(),
                    String(responsable_apellido || '').trim(),
                    String(responsable_cargo || '').trim(),
                    String(responsable_celular || '').trim()
                ]
            );

            let contactoVinculado = { linked: false };
            if (responsable_celular) {
                contactoVinculado = await vincularContactoRetiroEnClienteBunker(client, {
                    idCliente: orden.id_cliente,
                    nombre: responsable_nombre,
                    apellido: responsable_apellido,
                    cargo: responsable_cargo,
                    celular: responsable_celular,
                    origen: 'CHECKIN_RETIRO'
                });
            }

            await sincronizarMetadatosEvidenciasOrden(client, {
                idOrden: orden.id,
                codigoQrHash: hash,
                articuloNumero: sugNum || artNumeroFinal || null,
                numeroLote: numero_lote_informado || null,
                motivoTecnico: motivo || null
            });

            await client.query('COMMIT');
            return {
                success: true,
                id_orden: orden.id,
                estado_logistico: 'PENDIENTE_VALIDACION',
                contacto_vinculado: contactoVinculado,
                articulo_sugerido: sugNum ? {
                    articulo_numero: sugNum,
                    descripcion: sugDesc,
                    origen: sugOrig
                } : null
            };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * @param {string} hash
     * @param {Object} formData
     * @returns {Promise<Object>}
     */
    static async guardarCheckinChofer(hash, formData) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const getOrden = await client.query(
                'SELECT id, id_cliente, id_domicilio_entrega, estado_logistico FROM public.ordenes_tratamiento WHERE codigo_qr_hash = $1 FOR UPDATE',
                [hash]
            );
            if (getOrden.rowCount === 0) throw new Error('QR/Orden Inválido o inexistente');

            const orden = getOrden.rows[0];
            const {
                articulo_numero = null,
                descripcion_externa,
                kilos,
                bultos,
                tipo_bulto = 'Bolsa',
                motivo,
                responsable_nombre,
                responsable_apellido,
                responsable_cargo,
                responsable_celular,
                chofer_nombre,
                fecha_evento,
                codigo_articulo_informado = null,
                numero_lote_informado = null,
                sin_datos_etiqueta = false,
                motivo_sin_etiqueta = null,
                marcar_retirado_ahora = false
            } = formData;

            await client.query('DELETE FROM public.ordenes_tratamiento_detalles WHERE id_orden_tratamiento = $1', [orden.id]);

            const sinEtiqBool = Boolean(sin_datos_etiqueta);
            const artNumeroFinal = sinEtiqBool ? null : (String(codigo_articulo_informado || articulo_numero || '').trim() || null);
            const codArtFinal = sinEtiqBool ? null : (codigo_articulo_informado || null);
            const loteFinal = sinEtiqBool ? null : (numero_lote_informado || null);
            const artMatch = artNumeroFinal
                ? await buscarArticuloPorCodigoCanonico(client, artNumeroFinal)
                : { found: false };
            const sugNum = (!sinEtiqBool && artMatch.found) ? artMatch.articulo_numero : null;
            const sugDesc = (!sinEtiqBool && artMatch.found) ? artMatch.descripcion : null;
            const sugOrig = (!sinEtiqBool && artMatch.found) ? artMatch.origen : null;

            const queryDetalle = `
                INSERT INTO public.ordenes_tratamiento_detalles (
                    id_orden_tratamiento,
                    articulo_numero,
                    descripcion_externa,
                    kilos,
                    bultos,
                    tipo_bulto,
                    motivo,
                    codigo_articulo_informado,
                    numero_lote_informado,
                    sin_datos_etiqueta,
                    motivo_sin_etiqueta,
                    articulo_numero_sugerido,
                    articulo_descripcion_sugerida,
                    articulo_origen_sugerencia
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                RETURNING *
            `;
            const detalleReal = await client.query(queryDetalle, [
                orden.id,
                artNumeroFinal,
                descripcion_externa || null,
                kilos,
                bultos,
                String(tipo_bulto || 'Bolsa').trim() || 'Bolsa',
                motivo,
                codArtFinal,
                loteFinal,
                sinEtiqBool,
                motivo_sin_etiqueta || null,
                sugNum,
                sugDesc,
                sugOrig
            ]);

            const estadoObjetivo = marcar_retirado_ahora ? 'EN_CAMINO' : 'PENDIENTE_VALIDACION';
            await client.query(
                `UPDATE public.ordenes_tratamiento 
                 SET estado_logistico = CASE 
                         WHEN estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION') THEN $8
                         ELSE estado_logistico
                     END,
                     motivo_no_entrega = CASE
                         WHEN $9::boolean = true THEN NULL
                         ELSE motivo_no_entrega
                     END,
                     responsable_nombre = $2,
                     responsable_apellido = $3,
                     responsable_cargo = $4,
                     responsable_celular = $5,
                     chofer_nombre = COALESCE(NULLIF($6, ''), chofer_nombre),
                     fecha_validacion_chofer = COALESCE($7::timestamp, NOW())
                 WHERE id = $1`,
                [
                    orden.id,
                    responsable_nombre || null,
                    responsable_apellido || null,
                    String(responsable_cargo || '').trim() || null,
                    responsable_celular || null,
                    chofer_nombre || null,
                    fecha_evento || null,
                    estadoObjetivo,
                    Boolean(marcar_retirado_ahora)
                ]
            );

            let contactoVinculado = { linked: false };
            if (responsable_celular) {
                contactoVinculado = await vincularContactoRetiroEnClienteBunker(client, {
                    idCliente: orden.id_cliente,
                    nombre: responsable_nombre,
                    apellido: responsable_apellido,
                    cargo: responsable_cargo,
                    celular: responsable_celular,
                    origen: 'CHECKIN_CHOFER'
                });
            }

            await sincronizarMetadatosEvidenciasOrden(client, {
                idOrden: orden.id,
                codigoQrHash: hash,
                articuloNumero: sugNum || artNumeroFinal || null,
                numeroLote: numero_lote_informado || null,
                motivoTecnico: motivo || null
            });

            await client.query('COMMIT');
            return {
                success: true,
                id_orden: orden.id,
                estado_logistico: ['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(orden.estado_logistico)
                    ? estadoObjetivo
                    : orden.estado_logistico,
                detalles: detalleReal.rows[0],
                contacto_vinculado: contactoVinculado
            };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * Asignar domicilio de entrega a una orden de tratamiento
     * @param {number|string} id - ID de la orden de tratamiento
     * @param {number} id_domicilio_entrega - ID del domicilio de entrega
     * @returns {Promise<Object>} Orden de tratamiento actualizada
     */
    static async asignarDomicilio(id, id_domicilio_entrega) {
        const query = `
            UPDATE ordenes_tratamiento 
            SET id_domicilio_entrega = $1
            WHERE id = $2
            RETURNING id, id_domicilio_entrega
        `;
        const result = await pool.query(query, [id_domicilio_entrega, parseInt(id, 10)]);
        return result.rows[0];
    }
}
module.exports = TratamientosModel;
