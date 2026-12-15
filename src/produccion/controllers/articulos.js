const pool = require('../config/database');

/**
 * Obtiene la lista de todos los artículos disponibles
 * @param {string} tipoCarro - Tipo de carro ('interna', 'externa', o null para todos)
 * @param {string} codigoBarras - Código de barras para búsqueda específica (opcional)
 * @returns {Promise<Array>} Lista de artículos
 */
async function obtenerArticulos(tipoCarro = null, codigoBarras = null) {
    try {
        // Construir WHERE clause según los parámetros
        let whereClauses = [];
        let params = [];
        let paramIndex = 1;
        
        // Filtro por código de barras o número (tiene prioridad)
        if (codigoBarras) {
            whereClauses.push(`(a.codigo_barras = $${paramIndex} OR a.numero = $${paramIndex})`);
            params.push(codigoBarras);
            paramIndex++;
        }
        
        // Filtro por tipo de carro
        if (tipoCarro === 'externa') {
            whereClauses.push('COALESCE(src.solo_produccion_externa, false) = true');
        }
        
        const whereClause = whereClauses.length > 0 ? 'WHERE ' + whereClauses.join(' AND ') : '';
        
        // 🔧 CONSULTA MEJORADA: Incluir información del artículo base de la receta y datos estructurales de Búnker + Clasificación Línea 3 vs Línea 2
        const query = `
            SELECT DISTINCT
                a.numero,
                COALESCE(ba.descripcion_generada, ba.descripcion, a.nombre) as nombre,
                a.nombre as nombre_legacy,
                ba.descripcion_generada,
                ba.familia_id,
                bf.nombre as familia_nombre,
                bf.abreviatura as familia_abreviatura,
                ba.propiedades_dinamicas,
                a.codigo_barras,
                COALESCE(src.stock_consolidado, 0) as stock_consolidado,
                COALESCE(src.no_producido_por_lambda, false) as no_producido_por_lambda,
                COALESCE(src.solo_produccion_externa, false) as solo_produccion_externa,
                COALESCE(src.recordar_fecha_etiqueta, ba.recordar_fecha_etiqueta, false) as recordar_fecha_etiqueta,
                COALESCE(NULLIF(ba.kilos_unidad, 0), src.kilos_unidad) as kilos_unidad,
                -- Clasificadores deterministas para Línea 3 (Artículos Puente / Mixes a Granel)
                EXISTS (
                    SELECT 1 FROM public.recetas r2
                    JOIN public.receta_ingredientes ri2 ON ri2.receta_id = r2.id
                    JOIN public.ingrediente_composicion ic ON ic.mix_id = ri2.ingrediente_id
                    WHERE r2.articulo_numero = a.numero
                ) as tiene_ingrediente_compuesto,
                EXISTS (
                    SELECT 1 FROM public.recetas r3
                    WHERE r3.articulo_sugerido_numero = a.numero
                ) as es_articulo_sugerido,
                -- Información determinista del artículo base (crudo / pre-mezcla) de la receta (para UPs)
                base_info.articulo_base_codigo,
                base_info.articulo_base_nombre,
                COALESCE(base_info.articulo_base_stock, 0) as articulo_base_stock,
                COALESCE(base_info.articulo_base_kilos_unidad, 1) as articulo_base_kilos_unidad,
                COALESCE(base_info.articulo_base_costo_bulto, 0) as articulo_base_costo_bulto,
                -- Información determinista del Artículo Puente (AP) destino y su ingrediente espejo
                ap_info.articulo_puente_codigo,
                ap_info.articulo_puente_nombre,
                ap_info.multiplicador_ingredientes as relacion_multiplicador,
                ap_info.ingrediente_espejo_id,
                ap_info.ingrediente_espejo_codigo,
                ap_info.ingrediente_espejo_nombre,
                -- Marca explícita de Artículo Puente por kilo
                (
                    COALESCE(src.solo_produccion_externa, false) = false
                    AND (
                        (COALESCE(ba.familia_id, 0) = 42 AND ABS(COALESCE(ba.kilos_unidad, src.kilos_unidad, 1) - 1) < 0.001)
                        OR EXISTS (
                            SELECT 1 FROM public.articulos_produccion_externa_relacion aper_chk
                            WHERE UPPER(BTRIM(aper_chk.articulo_kilo_codigo)) = UPPER(BTRIM(a.numero))
                              AND UPPER(BTRIM(aper_chk.articulo_produccion_codigo)) <> UPPER(BTRIM(aper_chk.articulo_kilo_codigo))
                        )
                    )
                ) as es_articulo_puente
            FROM public.articulos a
            LEFT JOIN public.stock_real_consolidado src ON src.articulo_numero = a.numero
            LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = a.numero
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
            LEFT JOIN LATERAL (
                SELECT
                    ra.articulo_numero AS articulo_base_codigo,
                    COALESCE(ba_base.descripcion_generada, ba_base.descripcion, a_base.nombre) AS articulo_base_nombre,
                    COALESCE(src_base.stock_consolidado, 0) AS articulo_base_stock,
                    COALESCE(NULLIF(ba_base.kilos_unidad, 0), NULLIF(src_base.kilos_unidad, 0), 1) AS articulo_base_kilos_unidad,
                    COALESCE(ba_base.costo_base, 0) AS articulo_base_costo_bulto
                FROM public.recetas r
                JOIN public.receta_articulos ra ON ra.receta_id = r.id
                LEFT JOIN public.articulos a_base ON a_base.numero = ra.articulo_numero
                LEFT JOIN public.bunker_articulos ba_base ON ba_base.articulo_id = ra.articulo_numero
                LEFT JOIN public.stock_real_consolidado src_base ON src_base.articulo_numero = ra.articulo_numero
                WHERE r.articulo_numero = a.numero
                ORDER BY ra.id ASC
                LIMIT 1
            ) base_info ON true
            LEFT JOIN LATERAL (
                SELECT
                    aper.articulo_kilo_codigo AS articulo_puente_codigo,
                    COALESCE(ba_ap.descripcion_generada, ba_ap.descripcion, a_ap.nombre) AS articulo_puente_nombre,
                    COALESCE(aper.multiplicador_ingredientes, 1) AS multiplicador_ingredientes,
                    ing_ap.id AS ingrediente_espejo_id,
                    ing_ap.codigo AS ingrediente_espejo_codigo,
                    ing_ap.nombre AS ingrediente_espejo_nombre
                FROM public.articulos_produccion_externa_relacion aper
                LEFT JOIN public.articulos a_ap ON a_ap.numero = aper.articulo_kilo_codigo
                LEFT JOIN public.bunker_articulos ba_ap ON ba_ap.articulo_id = aper.articulo_kilo_codigo
                LEFT JOIN public.ingredientes ing_ap ON UPPER(BTRIM(ing_ap.articulo_vinculado_numero)) = UPPER(BTRIM(aper.articulo_kilo_codigo))
                WHERE UPPER(BTRIM(aper.articulo_produccion_codigo)) = UPPER(BTRIM(a.numero))
                  AND UPPER(BTRIM(aper.articulo_produccion_codigo)) <> UPPER(BTRIM(aper.articulo_kilo_codigo))
                ORDER BY aper.id ASC
                LIMIT 1
            ) ap_info ON true
            ${whereClause}
            ORDER BY nombre ASC
        `;
        
        const result = await pool.query(query, params);
        
        console.log(`📊 [ARTICULOS] Obtenidos ${result.rows.length} artículos${tipoCarro ? ` (tipo: ${tipoCarro})` : ''}`);
        if (result.rows.length > 0 && tipoCarro === 'externa') {
            console.log(`📋 [ARTICULOS] Ejemplo de datos con artículo base:`, {
                numero: result.rows[0].numero,
                nombre: result.rows[0].nombre,
                articulo_base_codigo: result.rows[0].articulo_base_codigo,
                articulo_base_nombre: result.rows[0].articulo_base_nombre,
                articulo_base_stock: result.rows[0].articulo_base_stock
            });
        }
        
        return result.rows;
    } catch (error) {
        console.error('Error detallado al obtener artículos:', {
            message: error.message,
            stack: error.stack,
            code: error.code,
            detail: error.detail
        });
        
        if (error.code === '42P01') {
            throw new Error('La tabla articulos no existe en la base de datos');
        }
        
        throw new Error(`No se pudo obtener la lista de artículos: ${error.message}`);
    }
}

/**
 * Busca un artículo por código de barras
 * @param {string} codigoBarras - Código de barras del artículo
 * @returns {Promise<Object>} Artículo encontrado
 */
async function buscarArticuloPorCodigo(codigoBarras) {
    try {
        console.log('Buscando artículo por código de barras:', codigoBarras);
        
        const query = `
            SELECT 
                a.numero,
                COALESCE(ba.descripcion_generada, ba.descripcion, a.nombre) as nombre,
                a.codigo_barras,
                COALESCE(src.stock_consolidado, 0) as stock_ventas,
                COALESCE(src.stock_consolidado, 0) as stock_consolidado,
                COALESCE(src.no_producido_por_lambda, false) as no_producido_por_lambda
            FROM public.articulos a
            LEFT JOIN public.stock_real_consolidado src ON src.articulo_numero = a.numero
            LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = a.numero
            LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
            WHERE (a.codigo_barras = $1 OR a.numero = $1)
        `;
        
        const result = await pool.query(query, [codigoBarras]);
        
        if (result.rows.length === 0) {
            throw new Error('Artículo no encontrado');
        }
        
        console.log('Artículo encontrado:', result.rows[0]);
        return result.rows[0];
    } catch (error) {
        console.error('Error al buscar artículo por código:', error);
        throw error;
    }
}

/**
 * Actualiza el campo no_producido_por_lambda de un artículo
 * @param {string} articuloNumero - Número del artículo
 * @param {boolean} noProducidoPorLambda - Nuevo valor del campo
 * @returns {Promise<Object>} Resultado de la actualización
 */
async function actualizarProduccionLambda(articuloNumero, noProducidoPorLambda) {
    const client = await pool.connect();
    try {
        console.log('Actualizando producción LAMBDA para artículo:', articuloNumero, 'Valor:', noProducidoPorLambda);

        await client.query('BEGIN');

        // Verificar que el artículo existe (case-insensitive / trimmed)
        const checkQuery = `
            SELECT articulo_numero 
            FROM public.stock_real_consolidado 
            WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
            LIMIT 1
        `;
        const checkResult = await client.query(checkQuery, [articuloNumero]);

        if (checkResult.rows.length === 0) {
            // Si no existe en stock_real_consolidado, crear el registro
            const insertQuery = `
                INSERT INTO public.stock_real_consolidado (articulo_numero, no_producido_por_lambda, ultima_actualizacion)
                VALUES ($1, $2, NOW())
                ON CONFLICT (articulo_numero) 
                DO UPDATE SET no_producido_por_lambda = $2,
                              ultima_actualizacion = NOW()
            `;
            await client.query(insertQuery, [articuloNumero, noProducidoPorLambda]);
        } else {
            // Actualizar el campo existente
            const updateQuery = `
                UPDATE public.stock_real_consolidado 
                SET no_producido_por_lambda = $1,
                    ultima_actualizacion = NOW()
                WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
            `;
            await client.query(updateQuery, [noProducidoPorLambda, articuloNumero]);
        }

        // Sincronizar explícitamente en bunker_articulos si existe
        const bunkerRes = await client.query(
            `UPDATE public.bunker_articulos
             SET no_producido_por_lambda = $1,
                 updated_at = NOW()
             WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
            [noProducidoPorLambda, articuloNumero]
        );

        await client.query('COMMIT');

        console.log('Campo actualizado correctamente');
        return { 
            success: true, 
            message: 'Campo actualizado correctamente',
            articulo_numero: articuloNumero,
            no_producido_por_lambda: noProducidoPorLambda,
            sincronizado_bunker: bunkerRes.rowCount > 0
        };

    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('Error al actualizar campo de producción:', error);
        throw new Error(`Error al actualizar campo de producción: ${error.message}`);
    } finally {
        client.release();
    }
}

/**
 * Actualiza el campo solo_produccion_externa de un artículo
 * @param {string} articuloNumero - Número del artículo
 * @param {boolean} soloProduccionExterna - Nuevo valor del campo
 * @returns {Promise<Object>} Resultado de la actualización
 */
async function actualizarProduccionExterna(articuloNumero, soloProduccionExterna) {
    try {
        console.log('Actualizando producción externa para artículo:', articuloNumero, 'Valor:', soloProduccionExterna);
        
        // Verificar que el artículo existe
        const checkQuery = `
            SELECT articulo_numero 
            FROM public.stock_real_consolidado 
            WHERE articulo_numero = $1
        `;
        const checkResult = await pool.query(checkQuery, [articuloNumero]);
        
        if (checkResult.rows.length === 0) {
            // Si no existe en stock_real_consolidado, crear el registro
            const insertQuery = `
                INSERT INTO public.stock_real_consolidado (articulo_numero, solo_produccion_externa)
                VALUES ($1, $2)
                ON CONFLICT (articulo_numero) 
                DO UPDATE SET solo_produccion_externa = $2
            `;
            await pool.query(insertQuery, [articuloNumero, soloProduccionExterna]);
        } else {
            // Actualizar el campo existente
            const updateQuery = `
                UPDATE public.stock_real_consolidado 
                SET solo_produccion_externa = $1
                WHERE articulo_numero = $2
            `;
            await pool.query(updateQuery, [soloProduccionExterna, articuloNumero]);
        }

        console.log('Campo de producción externa actualizado correctamente');
        return { 
            success: true, 
            message: 'Campo de producción externa actualizado correctamente',
            articulo_numero: articuloNumero,
            solo_produccion_externa: soloProduccionExterna
        };

    } catch (error) {
        console.error('Error al actualizar campo de producción externa:', error);
        throw new Error(`Error al actualizar campo de producción externa: ${error.message}`);
    }
}

/**
 * Actualiza el campo recordar_fecha_etiqueta de un artículo en stock_real_consolidado y espejo en bunker_articulos
 * @param {string} articuloNumero - Número del artículo
 * @param {boolean} recordarFechaEtiqueta - Nuevo valor del campo
 * @returns {Promise<Object>} Resultado de la actualización
 */
async function actualizarRecordarFechaEtiqueta(articuloNumero, recordarFechaEtiqueta) {
    const client = await pool.connect();
    try {
        const valorBool = Boolean(recordarFechaEtiqueta);
        console.log('Actualizando recordar_fecha_etiqueta para artículo:', articuloNumero, 'Valor:', valorBool);

        await client.query('BEGIN');

        const checkResult = await client.query(
            `SELECT articulo_numero
             FROM public.stock_real_consolidado
             WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
             LIMIT 1`,
            [articuloNumero]
        );

        if (checkResult.rows.length === 0) {
            await client.query(
                `INSERT INTO public.stock_real_consolidado (articulo_numero, recordar_fecha_etiqueta, ultima_actualizacion)
                 VALUES ($1, $2, NOW())
                 ON CONFLICT (articulo_numero)
                 DO UPDATE SET recordar_fecha_etiqueta = $2,
                               ultima_actualizacion = NOW()`,
                [articuloNumero, valorBool]
            );
        } else {
            await client.query(
                `UPDATE public.stock_real_consolidado
                 SET recordar_fecha_etiqueta = $1,
                     ultima_actualizacion = NOW()
                 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))`,
                [valorBool, articuloNumero]
            );
        }

        const bunkerRes = await client.query(
            `UPDATE public.bunker_articulos
             SET recordar_fecha_etiqueta = $1,
                 updated_at = NOW()
             WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
            [valorBool, articuloNumero]
        );

        await client.query('COMMIT');

        return {
            success: true,
            message: 'Recordatorio de fecha en etiqueta actualizado correctamente',
            articulo_numero: articuloNumero,
            recordar_fecha_etiqueta: valorBool,
            sincronizado_bunker: bunkerRes.rowCount > 0
        };
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('Error al actualizar recordar_fecha_etiqueta:', error);
        throw new Error(`Error al actualizar recordar_fecha_etiqueta: ${error.message}`);
    } finally {
        client.release();
    }
}

/**
 * Actualiza el campo kilos_unidad de un artículo
 * @param {string} articuloNumero - Número del artículo
 * @param {number} kilosUnidad - Nuevo valor del campo (puede ser null)
 * @returns {Promise<Object>} Resultado de la actualización
 */
async function actualizarKilosUnidad(articuloNumero, kilosUnidad) {
    try {
        console.log('Actualizando kilos por unidad para artículo:', articuloNumero, 'Valor:', kilosUnidad);
        
        // Validar que kilosUnidad sea un número válido o null
        const kilosUnidadValido = kilosUnidad === null || kilosUnidad === '' ? null : parseFloat(kilosUnidad);
        if (kilosUnidadValido !== null && (isNaN(kilosUnidadValido) || kilosUnidadValido < 0)) {
            throw new Error('El valor de kilos por unidad debe ser un número positivo o null');
        }

        // Blindaje estricto: un Artículo Puente por kilo jamás debe sobrescribir kilos_unidad con el peso del lote transferido
        const { esArticuloPuentePorKilo } = require('../utils/articuloPuenteHelper');
        const esApPorKilo = await esArticuloPuentePorKilo(pool, articuloNumero);
        if (esApPorKilo && (kilosUnidadValido === null || Math.abs(kilosUnidadValido - 1) > 0.001)) {
            console.log(`🛡️ [BLINDAJE AP] Ignorando sobrescritura de kilos_unidad=${kilosUnidadValido} sobre Artículo Puente ${articuloNumero} (se preserva 1.00 kg/u).`);
            await pool.query(
                `UPDATE public.stock_real_consolidado SET kilos_unidad = 1.00 WHERE articulo_numero = $1 AND COALESCE(kilos_unidad, 0) <> 1.00`,
                [articuloNumero]
            );
            return {
                success: true,
                protegido_articulo_puente: true,
                message: 'Artículo Puente protegido: se mantiene kilos_unidad = 1.00',
                articulo_numero: articuloNumero,
                kilos_unidad: 1.0
            };
        }
        
        // Verificar que el artículo existe
        const checkQuery = `
            SELECT articulo_numero 
            FROM public.stock_real_consolidado 
            WHERE articulo_numero = $1
        `;
        const checkResult = await pool.query(checkQuery, [articuloNumero]);
        
        if (checkResult.rows.length === 0) {
            // Si no existe en stock_real_consolidado, crear el registro
            const insertQuery = `
                INSERT INTO public.stock_real_consolidado (articulo_numero, kilos_unidad)
                VALUES ($1, $2)
                ON CONFLICT (articulo_numero) 
                DO UPDATE SET kilos_unidad = $2
            `;
            await pool.query(insertQuery, [articuloNumero, kilosUnidadValido]);
        } else {
            // Actualizar el campo existente
            const updateQuery = `
                UPDATE public.stock_real_consolidado 
                SET kilos_unidad = $1
                WHERE articulo_numero = $2
            `;
            await pool.query(updateQuery, [kilosUnidadValido, articuloNumero]);
        }

        console.log('Campo kilos por unidad actualizado correctamente');
        return { 
            success: true, 
            message: 'Campo kilos por unidad actualizado correctamente',
            articulo_numero: articuloNumero,
            kilos_unidad: kilosUnidadValido
        };

    } catch (error) {
        console.error('Error al actualizar campo kilos por unidad:', error);
        throw new Error(`Error al actualizar campo kilos por unidad: ${error.message}`);
    }
}

/**
 * Busca artículos en stock_real_consolidado con búsqueda exacta o parcial
 * @param {Object} req - Request con query params: q (texto búsqueda), exact (true/false)
 * @param {Object} res - Response
 */
async function buscarArticulos(req, res) {
    try {
        const { q, exact } = req.query;
        
        console.log('🔍 [BUSCAR-ART] Parámetros:', { q, exact });
        
        if (!q || q.trim() === '') {
            return res.status(400).json({
                success: false,
                error: 'Se requiere el parámetro de búsqueda "q"'
            });
        }
        
        const busqueda = q.trim();
        const esExacta = exact === 'true';
        
        let query;
        let params;
        
        if (esExacta) {
            // Búsqueda EXACTA por código
            query = `
                SELECT 
                    src.articulo_numero as codigo,
                    src.descripcion,
                    src.codigo_barras,
                    src.stock_consolidado,
                    src.es_pack,
                    src.pack_hijo_codigo,
                    src.pack_unidades,
                    src.kilos_unidad
                FROM stock_real_consolidado src
                WHERE src.articulo_numero = $1 
                   OR src.codigo_barras = $1
                LIMIT 1
            `;
            params = [busqueda];
        } else {
            // Búsqueda INTELIGENTE por tokens sobre catálogo Búnker (descripción nomenclada + palabras completas del diccionario en propiedades_dinamicas)
            const terminos = busqueda.split(/\s+/).filter(t => t.trim() !== '');
            let whereConds = [];
            params = [];
            
            terminos.forEach((term, index) => {
                const paramIdx = index + 1;
                whereConds.push(`(
                    COALESCE(ba.descripcion_generada, ba.descripcion, '') ILIKE $${paramIdx}
                    OR COALESCE(bf.nombre, '') ILIKE $${paramIdx}
                    OR COALESCE(ba.codigo_barras, a.codigo_barras, src.codigo_barras, '') ILIKE $${paramIdx}
                    OR COALESCE(ba.propiedades_dinamicas::text, '') ILIKE $${paramIdx}
                    OR REPLACE(COALESCE(ba.descripcion_generada, ''), ' ', '') ILIKE $${paramIdx}
                )`);
                params.push(`%${term}%`);
            });
            const filterSQL = whereConds.length > 0 ? whereConds.join(' AND ') : '1=1';

            query = `
                SELECT 
                    ba.articulo_id as codigo,
                    COALESCE(ba.descripcion_generada, ba.descripcion) as descripcion,
                    COALESCE(NULLIF(BTRIM(ba.codigo_barras), ''), NULLIF(BTRIM(ba.propiedades_dinamicas->>'codigo_barras_local'), ''), NULLIF(BTRIM(a.codigo_barras), ''), NULLIF(BTRIM(src.codigo_barras), '')) as codigo_barras,
                    COALESCE(src.stock_consolidado, 0) as stock_consolidado,
                    COALESCE(ba.es_pack, src.es_pack, false) as es_pack,
                    COALESCE(ba.pack_hijo_codigo, src.pack_hijo_codigo) as pack_hijo_codigo,
                    COALESCE(ba.pack_unidades, src.pack_unidades, 0) as pack_unidades,
                    COALESCE(NULLIF(ba.kilos_unidad, 0), NULLIF(src.kilos_unidad, 0), 0) as kilos_unidad
                FROM public.bunker_articulos ba
                LEFT JOIN public.bunker_familias bf ON bf.id = ba.familia_id
                LEFT JOIN public.stock_real_consolidado src ON BTRIM(src.articulo_numero) = BTRIM(ba.articulo_id)
                LEFT JOIN public.articulos a ON BTRIM(a.numero) = BTRIM(ba.articulo_id)
                WHERE ${filterSQL}
                ORDER BY descripcion
                LIMIT 50
            `;
        }
        
        console.log('🔍 [BUSCAR-ART] Params:', params);
        
        const result = await pool.query(query, params);
        
        console.log(`✅ [BUSCAR-ART] Encontrados: ${result.rows.length} artículos`);
        
        res.json({
            success: true,
            articulos: result.rows,
            total: result.rows.length
        });
        
    } catch (error) {
        console.error('❌ [BUSCAR-ART] Error:', error);
        res.status(500).json({
            success: false,
            error: 'Error al buscar artículos',
            message: error.message
        });
    }
}

/**
 * Obtiene la lista determinista de todos los Artículos Puente (AP)
 * Definición estructural: Familia 'Producción' + Artículo Principal 'Articulo Puente' (no-WIP)
 */
async function obtenerArticulosPuente() {
    try {
        const query = `
            SELECT 
                ba.articulo_id as numero,
                COALESCE(ba.descripcion_generada, ba.descripcion, a.nombre) as nombre,
                a.nombre as nombre_legacy,
                ba.descripcion_generada,
                a.codigo_barras,
                COALESCE(src.stock_consolidado, 0) as stock_consolidado,
                src.kilos_unidad,
                ba.propiedades_dinamicas
            FROM public.bunker_articulos ba
            LEFT JOIN public.articulos a ON a.numero = ba.articulo_id
            LEFT JOIN public.stock_real_consolidado src ON src.articulo_numero = ba.articulo_id
            WHERE ((ba.propiedades_dinamicas->>'familia_id')::int = 42 
                   OR ba.propiedades_dinamicas->>'familia_nombre' ILIKE '%producci%')
              AND (ba.propiedades_dinamicas->>'articulo_principal' ILIKE '%puente%')
              AND COALESCE((ba.propiedades_dinamicas->>'presentacion_variable_wip')::boolean, false) = false
            ORDER BY nombre ASC
        `;
        const result = await pool.query(query);
        console.log(`🌉 [ARTICULOS-PUENTE] Obtenidos ${result.rows.length} Artículos Puente deterministas`);
        return result.rows;
    } catch (error) {
        console.error('❌ [ARTICULOS-PUENTE] Error:', error);
        throw error;
    }
}

module.exports = {
    obtenerArticulos,
    obtenerArticulosPuente,
    buscarArticuloPorCodigo,
    actualizarProduccionLambda,
    actualizarProduccionExterna,
    actualizarRecordarFechaEtiqueta,
    actualizarKilosUnidad,
    buscarArticulos
};
