const pool = require('../config/database');

/**
 * Obtiene un nuevo código único para un ingrediente
 * @returns {Promise<string>} Código único de 8 dígitos
 */
async function obtenerNuevoCodigo() {
    try {
        // Obtener el último código generado
        const query = `
            SELECT codigo 
            FROM ingredientes 
            WHERE codigo IS NOT NULL 
            ORDER BY codigo DESC 
            LIMIT 1;
        `;
        const result = await pool.query(query);

        // Si no hay códigos, empezar desde 10000000
        let ultimoCodigo = result.rows.length > 0 ? parseInt(result.rows[0].codigo) : 9999999;
        let nuevoCodigo = (ultimoCodigo + 1).toString();

        // Asegurar que tenga 8 dígitos
        while (nuevoCodigo.length < 8) {
            nuevoCodigo = '0' + nuevoCodigo;
        }

        return nuevoCodigo;
    } catch (error) {
        console.error('Error en obtenerNuevoCodigo:', error);
        throw new Error('No se pudo generar un nuevo código');
    }
}

function extraerLetraSector(descripcion, nombre) {
    let texto = (descripcion || nombre || '').replace(/["']/g, '');
    if (!texto) return null;

    let letraPura = null;

    // 1. Buscar explícitamente el patrón "Sector X" con un espacio (capturando sólo la letra/número)
    const matchSector = texto.match(/Sector\s+([A-Z0-9])/i);
    if (matchSector) {
        letraPura = matchSector[1].toUpperCase();
    } else {
        // 2. Buscar si el texto ES exactamente 1 o 2 letras/números (ej "A", "B1")
        const textoLimpio = texto.trim();
        if (textoLimpio.length > 0 && textoLimpio.length <= 2) {
            letraPura = textoLimpio.toUpperCase();
        } else {
            // 3. Fallback: buscar una letra/número suelto en el texto
            const matchLetraSuelta = textoLimpio.match(/(?:^|\s)([A-Z0-9])(?:\s|$)/i);
            if (matchLetraSuelta) {
                letraPura = matchLetraSuelta[1].toUpperCase();
            }
        }
    }

    // Si encontramos la letra y existe un nombre descriptivo, los concatenamos
    if (letraPura) {
        const nombreDescriptivo = nombre || '';
        if (nombreDescriptivo && nombreDescriptivo.toUpperCase() !== letraPura) {
            return `${letraPura} - ${nombreDescriptivo}`;
        }
        return letraPura;
    }

    // 4. Si falla, devolver nulo para usar el nombre directamente
    return null;
}

/**
 * Construye la expresión SQL estándar del costo neto por kilo de un artículo Búnker.
 * Prioriza costo_base_sobrescrito (por kg) en listas, luego receta explotada por kg,
 * luego ba.costo_base / kilos_unidad, dejando pa.costo (precios_articulos legado) únicamente
 * como último respaldo, más el costo operativo por kilo (M.O. + insumos de la 1ª lista no exenta).
 * @param {string} artAlias Alias SQL de public.bunker_articulos
 * @param {string} paAlias Alias SQL de public.precios_articulos
 * @returns {string} Expresión SQL con cast ::numeric(12,2)
 */
function buildSqlCostoNetoKiloBunker(artAlias = 'ba', paAlias = 'pa') {
    const kuExpr = `COALESCE(NULLIF(${artAlias}.kilos_unidad::numeric, 0), 1)`;
    return `
        COALESCE(
            COALESCE(
                (
                    SELECT la.costo_base_sobrescrito
                    FROM public.bunker_lista_articulos la
                    WHERE la.articulo_numero = ${artAlias}.articulo_id
                      AND la.costo_base_sobrescrito IS NOT NULL
                      AND la.costo_base_sobrescrito > 0
                    ORDER BY la.es_patron DESC, la.lista_id ASC
                    LIMIT 1
                ),
                NULLIF(
                    (
                        SELECT SUM(ri2.cantidad * COALESCE(i3.costo_patron, 0.00)) / ${kuExpr}
                        FROM public.receta_ingredientes ri2
                        JOIN public.ingredientes i3 ON ri2.ingrediente_id = i3.id
                        WHERE ri2.receta_id = (
                            SELECT r2.id
                            FROM public.recetas r2
                            WHERE r2.articulo_numero = ${artAlias}.articulo_id
                            ORDER BY r2.fecha_creacion DESC
                            LIMIT 1
                        )
                    ),
                    0.00
                ),
                NULLIF(${artAlias}.costo_base, 0.00) / ${kuExpr},
                NULLIF(${paAlias}.costo, 0.00) / ${kuExpr},
                0.00
            ) +
            COALESCE(
                (
                    SELECT
                        (
                            COALESCE(la.costo_tiempo, 0.00) +
                            COALESCE((SELECT SUM(li.cantidad * li.costo_unitario_capturado)
                                      FROM public.bunker_lista_insumos li
                                      WHERE li.lista_articulo_id = la.id AND li.incluido = true), 0.00)
                        ) / ${kuExpr}
                    FROM public.bunker_lista_articulos la
                    WHERE la.articulo_numero = ${artAlias}.articulo_id AND COALESCE(la.exencion_operativa, false) = false
                    ORDER BY la.lista_id ASC
                    LIMIT 1
                ),
                0.00
            ),
            0.00
        )::numeric(12,2)
    `;
}

/**
 * Obtiene todos los ingredientes con información de sector y stock potencial
 * @returns {Promise<Array>} Lista de ingredientes con sector y stock potencial
 */
async function obtenerIngredientes() {
    try {
        const costoNetoKiloSQL = buildSqlCostoNetoKiloBunker('ba', 'pa');
        const query = `
            SELECT 
                i.id,
                i.codigo,
                i.nombre,
                i.descripcion,
                i.unidad_medida,
                c.nombre as categoria,
                i.categoria_id,
                i.stock_actual,
                COALESCE(i.stock_bultos, 0) as stock_bultos,
                i.articulo_vinculado_numero,
                COALESCE(
                    (
                        SELECT ba_v.porcentaje_iva
                        FROM public.bunker_articulos ba_v
                        WHERE i.articulo_vinculado_numero IS NOT NULL
                          AND LOWER(TRIM(ba_v.articulo_id)) = LOWER(TRIM(i.articulo_vinculado_numero))
                          AND ba_v.porcentaje_iva IS NOT NULL
                        LIMIT 1
                    ),
                    (
                        SELECT ba_j.porcentaje_iva
                        FROM public.ingrediente_bunker_articulos iba_j
                        JOIN public.bunker_articulos ba_j
                          ON LOWER(TRIM(ba_j.articulo_id)) = LOWER(TRIM(iba_j.bunker_articulo_id))
                        WHERE iba_j.ingrediente_id = i.id
                          AND ba_j.porcentaje_iva IS NOT NULL
                        ORDER BY iba_j.created_at DESC
                        LIMIT 1
                    ),
                    (
                        SELECT ba_f.porcentaje_iva
                        FROM public.receta_ingredientes ri_f
                        JOIN public.recetas r_f ON r_f.id = ri_f.receta_id
                        JOIN public.bunker_articulos ba_f
                          ON LOWER(TRIM(ba_f.articulo_id)) = LOWER(TRIM(r_f.articulo_numero))
                        WHERE ri_f.ingrediente_id = i.id
                          AND COALESCE(i.es_insumo, false) = false
                          AND COALESCE(ba_f.familia_id, 0) <> 42
                          AND ba_f.porcentaje_iva IS NOT NULL
                        LIMIT 1
                    ),
                    21.00
                ) as porcentaje_iva,
                i.sector_id,
                s.nombre as sector_nombre,
                s.descripcion as sector_descripcion,
                -- ✅ CAJAS CERRADAS CON IDENTIDAD DE LOTE PRESERVADA
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'vinculo_id', d.vinculo_id,
                                'lote_id_supabase', v.lote_id_supabase,
                                'lote_codigo_corto', v.lote_codigo_corto,
                                'id_corto', COALESCE(v.lote_codigo_corto, SUBSTRING(v.lote_id_supabase FROM 1 FOR 8)),
                                'cantidad_asignada', d.cantidad_asignada,
                                'cantidad_abierta', COALESCE(d.cantidad_abierta, 0),
                                'cajas_disponibles', d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0),
                                'kilos_por_caja', COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0),
                                'costo_kilo', COALESCE(d.costo_kilo_al_momento, v.costo_kilo_calculado, 0),
                                'fecha_vinculacion', v.fecha_vinculacion
                            ) ORDER BY v.fecha_vinculacion ASC
                        )
                        FROM public.bunker_lotes_destinos d
                        JOIN public.bunker_lotes_vinculos v ON d.vinculo_id = v.id
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text 
                          AND (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) > 0
                    ),
                    '[]'::json
                ) as lotes_cajas_cerradas,
                -- ✅ CÁLCULO DE STOCK POTENCIAL (Soporte Dual: stock_actual + bultos * kilos_por_bulto)
                COALESCE(
                    i.stock_actual + (
                        SELECT COALESCE(SUM((d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))), 0)
                        FROM public.bunker_lotes_destinos d
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text
                    ),
                    i.stock_actual
                ) as stock_potencial,
                -- ✅ VALORIZACIÓN DINÁMICA EN CALIENTE (Costo Patrón * Stock Potencial)
                -- Multiplica el costo patrón guardado manualmente por el stock potencial consolidado al segundo.
                COALESCE(i.costo_patron, 0.00) * COALESCE(
                    i.stock_actual + (
                        SELECT COALESCE(SUM((d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))), 0)
                        FROM public.bunker_lotes_destinos d
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text
                    ),
                    i.stock_actual
                ) as valorizacion_total,
                COALESCE(i.costo_patron, 0.00) as costo_patron,
            -- ✅ CONTADOR DE VÍNCULOS ACTIVOS
                (
                    SELECT COUNT(*)::integer
                    FROM ingrediente_articulos_nutrientes ian
                    WHERE ian.ingrediente_id = i.id 
                      AND ian.activo = true
                ) as vinculos_activos,
                -- ✅ INDICADOR DE MIX (Optimizado)
                (
                    CASE WHEN EXISTS (
                        SELECT 1 FROM ingrediente_composicion ic WHERE ic.mix_id = i.id
                    ) AND i.padre_id IS NULL THEN true ELSE false END
                ) as es_mix,
                i.es_insumo,
                i.rol_ingrediente,
                -- ✅ ARTÍCULOS VINCULADOS EN EL BÚNKER (Métrica neta de adquisición por kg)
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'codigo', iba.bunker_articulo_id,
                                'descripcion', ba.descripcion,
                                'descripcion_generada', COALESCE(ba.descripcion_generada, ba.descripcion),
                                'costo_base', ${costoNetoKiloSQL},
                                'es_vinculo_costo_primario', COALESCE(iba.es_vinculo_costo_primario, false),
                                'stock_consolidado', COALESCE(src_b.stock_consolidado, 0)::numeric(14,2)
                            ) ORDER BY COALESCE(iba.es_vinculo_costo_primario, false) DESC, ba.descripcion ASC
                        )
                        FROM public.ingrediente_bunker_articulos iba
                        JOIN public.bunker_articulos ba ON iba.bunker_articulo_id = ba.articulo_id
                        LEFT JOIN public.precios_articulos pa ON iba.bunker_articulo_id = pa.articulo
                        LEFT JOIN public.stock_real_consolidado src_b ON UPPER(BTRIM(src_b.articulo_numero)) = UPPER(BTRIM(iba.bunker_articulo_id))
                        WHERE iba.ingrediente_id = i.id
                    ),
                    '[]'::json
                ) AS bunker_articulos
            FROM ingredientes i
            LEFT JOIN sectores_ingredientes s ON i.sector_id = s.id
            LEFT JOIN categorias_ingredientes c ON i.categoria_id = c.id
            ORDER BY i.nombre ASC;
        `;

        const result = await pool.query(query);

        // Enriquecer con letra de sector
        const ingredientesEnriquecidos = result.rows.map(ing => ({
            ...ing,
            sector_letra: extraerLetraSector(ing.sector_descripcion, ing.sector_nombre) || ing.sector_nombre || ing.sector_descripcion || null
        }));

        return ingredientesEnriquecidos;
    } catch (error) {
        console.error('❌ [SECTORES] Error en obtenerIngredientes:', error);
        throw new Error('No se pudo obtener la lista de ingredientes');
    }
}

/**
 * Obtiene los nutrientes de un ingrediente (artículos o componentes según el tipo)
 * @param {number} ingredienteId - ID del ingrediente
 * @returns {Promise<Object>} Objeto con tipo y datos de nutrientes
 */
async function obtenerNutrientes(ingredienteId) {
    try {
        // Primero verificar si es un MIX
        const checkMixQuery = `
            SELECT COUNT(*)::integer as count
            FROM ingrediente_composicion
            WHERE mix_id = $1
        `;
        const checkResult = await pool.query(checkMixQuery, [ingredienteId]);
        const esMix = checkResult.rows[0].count > 0;

        if (esMix) {
            // Es un MIX: usar vista v_producibilidad_componentes_mix
            const queryMix = `
                SELECT 
                    componente_id,
                    componente_nombre,
                    cantidad_requerida,
                    peso_total_receta,
                    disponible_componente,
                    kilos_mix_posibles
                FROM v_producibilidad_componentes_mix
                WHERE mix_id = $1
                ORDER BY kilos_mix_posibles ASC NULLS LAST;
            `;

            const result = await pool.query(queryMix, [ingredienteId]);

            return {
                tipo: 'mix',
                datos: result.rows
            };
        } else {
            // Es SIMPLE: usar tabla ingrediente_articulos_nutrientes
            const querySimple = `
                SELECT 
                    ian.id,
                    ian.articulo_numero,
                    ian.activo,
                    ian.manual,
                    ian.fecha_deteccion,
                    src.descripcion as articulo_nombre,
                    COALESCE(src.stock_consolidado, 0) as stock_bultos,
                    COALESCE(src.kilos_unidad, 0) as kilos_unidad,
                    COALESCE(src.stock_consolidado * src.kilos_unidad, 0) as kilos_potenciales
                FROM ingrediente_articulos_nutrientes ian
                LEFT JOIN stock_real_consolidado src 
                    ON src.articulo_numero = ian.articulo_numero
                WHERE ian.ingrediente_id = $1
                ORDER BY ian.activo DESC, src.stock_consolidado DESC NULLS LAST;
            `;

            const result = await pool.query(querySimple, [ingredienteId]);

            return {
                tipo: 'simple',
                datos: result.rows
            };
        }
    } catch (error) {
        console.error('❌ [NUTRIENTES] Error en obtenerNutrientes:', error);
        throw new Error('No se pudieron obtener los nutrientes');
    }
}

/**
 * Actualiza el estado activo de un vínculo nutriente
 * @param {number} vinculoId - ID del vínculo
 * @param {boolean} activo - Nuevo estado
 * @returns {Promise<Object>} Vínculo actualizado
 */
async function actualizarVinculo(vinculoId, activo) {
    try {
        const query = `
            UPDATE ingrediente_articulos_nutrientes
            SET activo = $1
            WHERE id = $2
            RETURNING *;
        `;

        const result = await pool.query(query, [activo, vinculoId]);

        if (result.rows.length === 0) {
            throw new Error('Vínculo no encontrado');
        }

        return result.rows[0];
    } catch (error) {
        console.error('❌ [NUTRIENTES] Error en actualizarVinculo:', error);
        throw new Error('No se pudo actualizar el vínculo');
    }
}

/**
 * Obtiene un ingrediente por su ID con información de sector
 * @param {number} id - ID del ingrediente
 * @returns {Promise<Object>} Datos del ingrediente con sector
 */
async function obtenerIngrediente(id) {
    try {
        const costoNetoKiloSQL = buildSqlCostoNetoKiloBunker('ba', 'pa');
        const colCheck = await pool.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'ingredientes'
               AND column_name = ANY($1::text[])`,
            [['costo_fuente_tipo', 'costo_fuente_detalle', 'costo_fuente_usuario', 'costo_fuente_actualizado_en', 'costo_fuente_revision_dias']]
        );
        const colSet = new Set(colCheck.rows.map(r => r.column_name));
        const colsCriterioSql = colSet.size === 5
            ? `COALESCE(i.costo_fuente_tipo, 'BULTO_PRIMARIO') AS costo_fuente_tipo,
                i.costo_fuente_detalle,
                i.costo_fuente_usuario,
                i.costo_fuente_actualizado_en,
                i.costo_fuente_revision_dias,`
            : `'BULTO_PRIMARIO'::varchar(32) AS costo_fuente_tipo,
                NULL::text AS costo_fuente_detalle,
                NULL::varchar(80) AS costo_fuente_usuario,
                NULL::timestamptz AS costo_fuente_actualizado_en,
                NULL::integer AS costo_fuente_revision_dias,`;
        const query = `
            SELECT 
                i.id,
                i.codigo,
                i.nombre,
                i.descripcion,
                i.unidad_medida,
                c.nombre as categoria,
                i.categoria_id,
                i.stock_actual,
                i.receta_base_kg,
                i.sector_id,
                s.nombre as sector_nombre,
                s.descripcion as sector_descripcion,
                i.es_insumo,
                i.rol_ingrediente,
                ${colsCriterioSql}
                i.articulo_vinculado_numero,
                (
                    SELECT ${costoNetoKiloSQL}
                    FROM public.bunker_articulos ba
                    LEFT JOIN public.precios_articulos pa ON ba.articulo_id = pa.articulo
                    WHERE ba.articulo_id = i.articulo_vinculado_numero
                    LIMIT 1
                ) as costo_articulo_vinculado_base,
                (
                    SELECT COALESCE(ba.descripcion_generada, ba.descripcion, s.descripcion) 
                    FROM public.bunker_articulos ba 
                    FULL OUTER JOIN public.stock_real_consolidado s ON (ba.articulo_id = s.articulo_numero)
                    WHERE ba.articulo_id = i.articulo_vinculado_numero OR s.articulo_numero = i.articulo_vinculado_numero
                    LIMIT 1
                ) as articulo_vinculado_descripcion,
                -- ✅ CÁLCULO DE STOCK POTENCIAL (Dinámico y en caliente)
                COALESCE(
                    i.stock_actual + (
                        SELECT COALESCE(SUM((d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))), 0)
                        FROM public.bunker_lotes_destinos d
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text
                    ),
                    i.stock_actual
                ) as stock_potencial,
                -- ✅ VALORIZACIÓN DINÁMICA EN CALIENTE (Costo Patrón * Stock Potencial)
                COALESCE(i.costo_patron, 0.00) * COALESCE(
                    i.stock_actual + (
                        SELECT COALESCE(SUM((d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))), 0)
                        FROM public.bunker_lotes_destinos d
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text
                    ),
                    i.stock_actual
                ) as valorizacion_total,
                COALESCE(i.costo_patron, 0.00) as costo_patron,
                -- ✅ ARTÍCULOS VINCULADOS EN EL BÚNKER (Métrica neta de adquisición por kg)
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'codigo', iba.bunker_articulo_id,
                                'descripcion', ba.descripcion,
                                'descripcion_generada', COALESCE(ba.descripcion_generada, ba.descripcion),
                                'costo_base', ${costoNetoKiloSQL},
                                'es_vinculo_costo_primario', COALESCE(iba.es_vinculo_costo_primario, false),
                                'stock_consolidado', COALESCE(src_b.stock_consolidado, 0)::numeric(14,2)
                            ) ORDER BY COALESCE(iba.es_vinculo_costo_primario, false) DESC, ba.descripcion ASC
                        )
                        FROM public.ingrediente_bunker_articulos iba
                        JOIN public.bunker_articulos ba ON iba.bunker_articulo_id = ba.articulo_id
                        LEFT JOIN public.precios_articulos pa ON iba.bunker_articulo_id = pa.articulo
                        LEFT JOIN public.stock_real_consolidado src_b ON UPPER(BTRIM(src_b.articulo_numero)) = UPPER(BTRIM(iba.bunker_articulo_id))
                        WHERE iba.ingrediente_id = i.id
                    ),
                    '[]'::json
                ) AS bunker_articulos
            FROM ingredientes i
            LEFT JOIN sectores_ingredientes s ON i.sector_id = s.id
            LEFT JOIN categorias_ingredientes c ON i.categoria_id = c.id
            WHERE i.id = $1;
        `;

        const result = await pool.query(query, [id]);
        if (result.rows.length === 0) {
            throw new Error('Ingrediente no encontrado');
        }

        const ingrediente = result.rows[0];
        // Enriquecer
        ingrediente.sector_letra = extraerLetraSector(ingrediente.sector_descripcion, ingrediente.sector_nombre) || ingrediente.sector_nombre || ingrediente.sector_descripcion || null;

        return ingrediente;
    } catch (error) {
        console.error('❌ [SECTORES] Error en obtenerIngrediente:', error);
        throw new Error('No se pudo obtener el ingrediente');
    }
}

/**
 * Crea un nuevo ingrediente con soporte para sectores
 * @param {Object} datos - Datos del ingrediente
 * @returns {Promise<Object>} Ingrediente creado
 */
async function crearIngrediente(datos) {
    try {
        const { nombre, descripcion, unidad_medida, categoria_id, stock_actual, padre_id, sector_id, es_insumo } = datos;

        // Verificar si ya existe un ingrediente con el mismo nombre (sin distinguir mayúsculas/minúsculas)
        const checkQuery = 'SELECT id FROM ingredientes WHERE LOWER(TRIM(nombre)) = LOWER(TRIM($1))';
        const checkResult = await pool.query(checkQuery, [nombre]);
        if (checkResult.rows.length > 0) {
            throw new Error('El ingrediente ya existe');
        }

        // Validar sector_id si se proporciona
        if (sector_id !== null && sector_id !== undefined && sector_id !== '') {
            const sectorQuery = 'SELECT id FROM sectores_ingredientes WHERE id = $1';
            const sectorResult = await pool.query(sectorQuery, [sector_id]);
            if (sectorResult.rows.length === 0) {
                console.warn(`⚠️ [SECTORES] Sector ${sector_id} no encontrado, creando ingrediente sin sector`);
            }
        }

        // Obtener nuevo código
        const codigo = await obtenerNuevoCodigo();

        const query = `
            INSERT INTO ingredientes (
                codigo,
                nombre,
                descripcion,
                unidad_medida,
                categoria_id,
                stock_actual,
                padre_id,
                sector_id,
                es_insumo
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING *;
        `;

        // Convertir sector_id vacío a null
        const sectorIdFinal = (sector_id === '' || sector_id === undefined) ? null : sector_id;
        const esInsumoFinal = es_insumo === true || es_insumo === 'true';
        const values = [codigo, nombre, descripcion, unidad_medida, categoria_id, stock_actual, padre_id, sectorIdFinal, esInsumoFinal];
        const result = await pool.query(query, values);

        return result.rows[0];
    } catch (error) {
        console.error('❌ [SECTORES] Error en crearIngrediente:', error);
        throw new Error(error.message || 'No se pudo crear el ingrediente');
    }
}

/**
 * Actualiza un ingrediente existente con soporte para sectores
 * @param {number} id - ID del ingrediente
 * @param {Object} datos - Nuevos datos del ingrediente
 * @returns {Promise<Object>} Ingrediente actualizado
 */
async function actualizarIngrediente(id, datos) {
    try {
        const existing = await obtenerIngrediente(id);
        const nombre = (datos.nombre === undefined) ? existing.nombre : datos.nombre;
        const descripcion = (datos.descripcion === undefined) ? existing.descripcion : datos.descripcion;
        const unidad_medida = (datos.unidad_medida === undefined) ? existing.unidad_medida : datos.unidad_medida;
        const categoria_id = (datos.categoria_id === undefined) ? existing.categoria_id : datos.categoria_id;
        const stock_actual = (datos.stock_actual === undefined) ? existing.stock_actual : datos.stock_actual;
        const padre_id = (datos.padre_id === undefined) ? existing.padre_id : datos.padre_id;
        const receta_base_kg = (datos.receta_base_kg === undefined) ? existing.receta_base_kg : datos.receta_base_kg;
        const es_insumo = (datos.es_insumo === undefined) ? existing.es_insumo : (datos.es_insumo === true || datos.es_insumo === 'true');
        const costo_patron = (datos.costo_patron === undefined) ? existing.costo_patron : parseFloat(datos.costo_patron || 0);
        const articulo_vinculado_numero = (datos.articulo_vinculado_numero === undefined) ? existing.articulo_vinculado_numero : (datos.articulo_vinculado_numero || null);

        // Manejar sector_id con compatibilidad para null
        let sector_id;
        if (datos.sector_id === undefined) {
            sector_id = existing.sector_id;
        } else if (datos.sector_id === '' || datos.sector_id === null) {
            sector_id = null;
        } else {
            sector_id = datos.sector_id;
        }

        // Validar sector_id si se proporciona
        if (sector_id !== null && sector_id !== undefined) {
            const sectorQuery = 'SELECT id FROM sectores_ingredientes WHERE id = $1';
            const sectorResult = await pool.query(sectorQuery, [sector_id]);
            if (sectorResult.rows.length === 0) {
                console.warn(`⚠️ [SECTORES] Sector ${sector_id} no encontrado, manteniendo sector actual`);
                sector_id = existing.sector_id;
            }
        }

        const query = `
            UPDATE ingredientes
            SET nombre = $1,
            descripcion = $2,
            unidad_medida = $3,
            categoria_id = $4,
            stock_actual = $5,
            padre_id = $6,
            receta_base_kg = $7,
            sector_id = $8,
            es_insumo = $9,
            costo_patron = $10,
            articulo_vinculado_numero = COALESCE($11, articulo_vinculado_numero)
            WHERE id = $12
            RETURNING *;
        `;

        const values = [nombre, descripcion, unidad_medida, categoria_id, stock_actual, padre_id, receta_base_kg, sector_id, es_insumo, costo_patron, articulo_vinculado_numero, id];
        const result = await pool.query(query, values);

        if (result.rows.length === 0) {
            throw new Error('Ingrediente no encontrado');
        }

        // 🔗 SOPORTE MULTI-ARTÍCULO N->1: Registrar en la tabla relacional public.ingrediente_bunker_articulos
        if (articulo_vinculado_numero) {
            const checkArt = await pool.query(
                `SELECT 1 FROM public.bunker_articulos WHERE LOWER(TRIM(articulo_id)) = LOWER(TRIM($1))`,
                [articulo_vinculado_numero]
            );
            if (checkArt.rows.length > 0) {
                await pool.query(
                    `INSERT INTO public.ingrediente_bunker_articulos (ingrediente_id, bunker_articulo_id)
                     VALUES ($1, $2) ON CONFLICT (ingrediente_id, bunker_articulo_id) DO NOTHING`,
                    [id, articulo_vinculado_numero]
                );
            } else {
                console.warn(`⚠️ [INGREDIENTES] Artículo "${articulo_vinculado_numero}" no existe en bunker_articulos; omitiendo inserción en ingrediente_bunker_articulos.`);
            }
        }

        // 🗑️ REVOCACIÓN GRANULAR N->1
        if (datos.revocar_articulo_id) {
            await pool.query(
                `DELETE FROM public.ingrediente_bunker_articulos WHERE ingrediente_id = $1 AND bunker_articulo_id = $2`,
                [id, datos.revocar_articulo_id]
            );
            // Actualizar articulo_vinculado_numero si era el principal
            if (existing.articulo_vinculado_numero === datos.revocar_articulo_id) {
                const rest = await pool.query(`SELECT bunker_articulo_id FROM public.ingrediente_bunker_articulos WHERE ingrediente_id = $1 LIMIT 1`, [id]);
                const nextArt = rest.rows.length > 0 ? rest.rows[0].bunker_articulo_id : null;
                await pool.query(`UPDATE public.ingredientes SET articulo_vinculado_numero = $1 WHERE id = $2`, [nextArt, id]);
            }
        } else if (datos.articulo_vinculado_numero === null) {
            await pool.query(`DELETE FROM public.ingrediente_bunker_articulos WHERE ingrediente_id = $1`, [id]);
            await pool.query(`UPDATE public.ingredientes SET articulo_vinculado_numero = NULL WHERE id = $1`, [id]);
        }

        return result.rows[0];
    } catch (error) {
        console.error('❌ [SECTORES] Error en actualizarIngrediente:', error);
        throw new Error(error.message || 'No se pudo actualizar el ingrediente');
    }
}


/**
 * Elimina un ingrediente
 * @param {number} id - ID del ingrediente a eliminar
 * @returns {Promise<void>}
 */
async function eliminarIngrediente(id) {
    try {
        const query = 'DELETE FROM ingredientes WHERE id = $1 RETURNING id;';
        const result = await pool.query(query, [id]);

        if (result.rows.length === 0) {
            throw new Error('Ingrediente no encontrado');
        }
    } catch (error) {
        console.error('Error en eliminarIngrediente:', error);
        throw new Error('No se pudo eliminar el ingrediente');
    }
}

/**
 * Obtiene la lista de usuarios que tienen stock en ingredientes_stock_usuarios
 * @returns {Promise<Array>} Lista de usuarios con stock (incluyendo stock 0)
 */
async function obtenerUsuariosConStock() {
    try {
        const query = `
            SELECT
                u.id as usuario_id,
                u.nombre_completo,
                COUNT(DISTINCT isu.ingrediente_id) as total_ingredientes,
                COALESCE(SUM(isu.cantidad), 0) as stock_total
            FROM usuarios u
            LEFT JOIN ingredientes_stock_usuarios isu ON u.id = isu.usuario_id
            WHERE EXISTS (
                SELECT 1 FROM public.ingredientes_stock_usuarios x WHERE x.usuario_id = u.id
            )
            OR EXISTS (
                SELECT 1 FROM public.carros_produccion cp
                WHERE cp.usuario_id = u.id AND cp.tipo_carro = 'externa'
            )
            GROUP BY u.id, u.nombre_completo
            ORDER BY u.nombre_completo ASC;
        `;

        const result = await pool.query(query);

        return result.rows;
    } catch (error) {
        console.error('❌ Error en obtenerUsuariosConStock:', error);
        throw new Error('No se pudo obtener la lista de usuarios con stock');
    }
}

/**
 * Obtiene el stock consolidado de ingredientes domiciliarios para un colaborador específico,
 * enriquecido con los kilos comprometidos en carros externos abiertos (`preparado` sin confirmar)
 * y el saldo proyectado post-cocción.
 * @param {number} usuarioId - ID del usuario
 * @returns {Promise<Array>} Lista de ingredientes con stock y compromisos del colaborador
 */
async function obtenerStockPorUsuario(usuarioId) {
    try {
        const { obtenerCompromisosCarrosExternos } = require('../utils/stockDomiciliarioHelper');
        const compromisosMap = await obtenerCompromisosCarrosExternos(pool, usuarioId);
        const idsComprometidos = Array.from(compromisosMap.keys());

        const query = `
            SELECT
                i.id,
                i.id as ingrediente_id,
                i.codigo,
                i.nombre as nombre_ingrediente,
                i.descripcion,
                i.unidad_medida,
                c.nombre as categoria,
                i.categoria_id,
                i.sector_id,
                s.nombre as sector_nombre,
                s.descripcion as sector_descripcion,
                COALESCE(SUM(isu.cantidad), 0) as stock_total,
                COALESCE(i.costo_patron, 0.00) as costo_patron,
                (COALESCE(i.costo_patron, 0.00) * COALESCE(SUM(isu.cantidad), 0)) as valorizacion_total,
                (
                    SELECT contexto_envase
                    FROM ingredientes_stock_usuarios
                    WHERE ingrediente_id = i.id AND usuario_id = $1 AND contexto_envase IS NOT NULL
                    ORDER BY fecha_registro DESC LIMIT 1
                ) as capacidad_base,
                CASE
                    WHEN EXISTS (
                        SELECT 1 FROM ingrediente_composicion ic
                        WHERE ic.mix_id = i.id
                    ) THEN 'Mix'
                    ELSE 'Simple'
                END as tipo
            FROM public.ingredientes i
            LEFT JOIN sectores_ingredientes s ON i.sector_id = s.id
            LEFT JOIN categorias_ingredientes c ON i.categoria_id = c.id
            LEFT JOIN public.ingredientes_stock_usuarios isu
                ON i.id = isu.ingrediente_id AND isu.usuario_id = $1
            WHERE COALESCE(i.es_insumo, false) = false
              AND (
                  (
                      EXISTS (
                          SELECT 1 FROM public.ingredientes_stock_usuarios isu_any
                          WHERE isu_any.usuario_id = $1 AND isu_any.ingrediente_id = i.id
                      )
                      AND (
                          EXISTS (
                              SELECT 1
                              FROM public.articulos_produccion_externa_relacion rel
                              JOIN public.recetas r_up ON UPPER(BTRIM(r_up.articulo_numero)) = UPPER(BTRIM(rel.articulo_produccion_codigo))
                              JOIN public.receta_ingredientes ri_up ON ri_up.receta_id = r_up.id
                              WHERE ri_up.ingrediente_id = i.id
                          )
                          OR EXISTS (
                              SELECT 1
                              FROM public.ingredientes_stock_usuarios isu_dom
                              WHERE isu_dom.usuario_id = $1
                                AND isu_dom.ingrediente_id = i.id
                                AND (
                                    isu_dom.contexto_envase IS NOT NULL
                                    OR isu_dom.origen_carro_id IS NULL
                                    OR isu_dom.tipo_movimiento IN ('abastecimiento_deposito', 'compra_externa', 'ajuste_inventario')
                                )
                          )
                      )
                  )
                  OR i.id = ANY($2::int[])
              )
            GROUP BY i.id, i.codigo, i.nombre, i.descripcion, i.unidad_medida, i.categoria_id, c.nombre, i.costo_patron, i.sector_id, s.nombre, s.descripcion
            ORDER BY i.nombre ASC;
        `;

        const result = await pool.query(query, [usuarioId, idsComprometidos]);

        return result.rows.map(ing => {
            const stockEnCasa = Number((parseFloat(ing.stock_total) || 0).toFixed(4));
            const comp = compromisosMap.get(Number(ing.id));
            const comprometidoAbiertos = Number((comp?.kilos_comprometidos || 0).toFixed(4));
            const proyectadoPostCoccion = Number((stockEnCasa - comprometidoAbiertos).toFixed(4));

            return {
                ...ing,
                stock_total: stockEnCasa,
                stock_en_casa: stockEnCasa,
                comprometido_abiertos: comprometidoAbiertos,
                carros_abiertos_count: comp?.carros_count || 0,
                carros_abiertos_detalle: comp?.carros_detalle || [],
                proyectado_post_coccion: proyectadoPostCoccion,
                sector_letra: extraerLetraSector(ing.sector_descripcion, ing.sector_nombre) || ing.sector_nombre || ing.sector_descripcion || null
            };
        });
    } catch (error) {
        console.error(`❌ Error en obtenerStockPorUsuario para usuario ${usuarioId}:`, error);
        throw new Error('No se pudo obtener el stock del usuario');
    }
}

/**
 * Obtiene todos los sectores disponibles, incluyendo la información de su último inventario
 * @returns {Promise<Array>} Lista de sectores
 */
async function obtenerSectores() {
    try {
        const query = `
            SELECT 
                s.id,
                s.nombre,
                s.descripcion,
                (
                    SELECT MAX(ia.fecha)
                    FROM ingredientes_ajustes ia
                    JOIN ingredientes i ON ia.ingrediente_id = i.id
                    WHERE i.sector_id = s.id AND ia.tipo_ajuste = 'inventario'
                ) as fecha_ultimo_inventario,
                (
                    SELECT u.nombre_completo
                    FROM ingredientes_ajustes ia
                    JOIN ingredientes i ON ia.ingrediente_id = i.id
                    JOIN usuarios u ON ia.usuario_id = u.id
                    WHERE i.sector_id = s.id AND ia.tipo_ajuste = 'inventario'
                    ORDER BY ia.fecha DESC
                    LIMIT 1
                ) as usuario_ultimo_inventario
            FROM sectores_ingredientes s
            ORDER BY s.nombre ASC;
        `;

        const result = await pool.query(query);
        return result.rows;
    } catch (error) {
        console.error('❌ [SECTORES] Error en obtenerSectores:', error);
        throw new Error('No se pudo obtener la lista de sectores');
    }
}

/**
 * Crea un nuevo sector
 * @param {Object} datos - Datos del sector (nombre, descripcion)
 * @returns {Promise<Object>} Sector creado
 */
async function crearSector(datos) {
    try {
        const { nombre, descripcion } = datos;

        if (!nombre || nombre.trim() === '') {
            throw new Error('El nombre del sector es requerido');
        }

        // Verificar si ya existe un sector con ese nombre
        const existeQuery = 'SELECT id FROM sectores_ingredientes WHERE LOWER(nombre) = LOWER($1)';
        const existeResult = await pool.query(existeQuery, [nombre.trim()]);

        if (existeResult.rows.length > 0) {
            throw new Error('Ya existe un sector con ese nombre');
        }

        // Crear el nuevo sector
        const insertQuery = `
            INSERT INTO sectores_ingredientes (nombre, descripcion) 
            VALUES ($1, $2) 
            RETURNING id, nombre, descripcion
        `;

        const result = await pool.query(insertQuery, [nombre.trim(), descripcion?.trim() || null]);
        const nuevoSector = result.rows[0];

        return nuevoSector;

    } catch (error) {
        console.error('❌ [SECTORES] Error en crearSector:', error);
        throw new Error(error.message || 'No se pudo crear el sector');
    }
}

/**
 * Actualiza un sector existente
 * @param {number} id - ID del sector
 * @param {Object} datos - Nuevos datos del sector
 * @returns {Promise<Object>} Sector actualizado
 */
async function actualizarSector(id, datos) {
    try {
        const { nombre, descripcion } = datos;

        if (!nombre || nombre.trim() === '') {
            throw new Error('El nombre del sector es requerido');
        }

        // Verificar si existe otro sector con ese nombre
        const existeQuery = 'SELECT id FROM sectores_ingredientes WHERE LOWER(nombre) = LOWER($1) AND id != $2';
        const existeResult = await pool.query(existeQuery, [nombre.trim(), id]);

        if (existeResult.rows.length > 0) {
            throw new Error('Ya existe otro sector con ese nombre');
        }

        // Actualizar el sector
        const updateQuery = `
            UPDATE sectores_ingredientes 
            SET nombre = $1, descripcion = $2 
            WHERE id = $3 
            RETURNING id, nombre, descripcion
        `;

        const result = await pool.query(updateQuery, [nombre.trim(), descripcion?.trim() || null, id]);

        if (result.rows.length === 0) {
            throw new Error('Sector no encontrado');
        }

        const sectorActualizado = result.rows[0];
        return sectorActualizado;

    } catch (error) {
        console.error('❌ [SECTORES] Error en actualizarSector:', error);
        throw new Error(error.message || 'No se pudo actualizar el sector');
    }
}

/**
 * Elimina un sector
 * @param {number} id - ID del sector a eliminar
 * @returns {Promise<Object>} Mensaje de confirmación
 */
async function eliminarSector(id) {
    try {
        // Verificar si hay ingredientes asignados a este sector
        const ingredientesQuery = 'SELECT COUNT(*) as count FROM ingredientes WHERE sector_id = $1';
        const ingredientesResult = await pool.query(ingredientesQuery, [id]);
        const cantidadIngredientes = parseInt(ingredientesResult.rows[0].count);

        if (cantidadIngredientes > 0) {
            throw new Error(`No se puede eliminar el sector porque tiene ${cantidadIngredientes} ingrediente(s) asignado(s)`);
        }

        // Eliminar el sector
        const deleteQuery = 'DELETE FROM sectores_ingredientes WHERE id = $1 RETURNING nombre';
        const result = await pool.query(deleteQuery, [id]);

        if (result.rows.length === 0) {
            throw new Error('Sector no encontrado');
        }

        const sectorEliminado = result.rows[0];
        return { message: `Sector "${sectorEliminado.nombre}" eliminado exitosamente` };

    } catch (error) {
        console.error('❌ [SECTORES] Error en eliminarSector:', error);
        throw new Error(error.message || 'No se pudo eliminar el sector');
    }
}

/**
 * Busca un ingrediente por su código de barras
 * @param {string} codigo - Código de barras del ingrediente
 * @returns {Promise<Object>} Ingrediente encontrado con información de sector
 */
async function buscarIngredientePorCodigo(codigo) {
    try {
        if (!codigo || codigo.trim() === '') {
            throw new Error('El código es requerido');
        }

        const query = `
            SELECT 
                i.id,
                i.codigo,
                i.nombre,
                i.descripcion,
                i.unidad_medida,
                c.nombre as categoria,
                i.categoria_id,
                i.stock_actual,
                i.sector_id,
                s.nombre as sector_nombre,
                s.descripcion as sector_descripcion
            FROM ingredientes i
            LEFT JOIN sectores_ingredientes s ON i.sector_id = s.id
            LEFT JOIN categorias_ingredientes c ON i.categoria_id = c.id
            WHERE i.codigo::text = $1
               OR (LTRIM(i.codigo::text, '0') <> '' AND LTRIM(i.codigo::text, '0') = LTRIM($1, '0'))
            LIMIT 1;
        `;

        const result = await pool.query(query, [String(codigo).trim()]);

        if (result.rows.length === 0) {
            throw new Error('Ingrediente no encontrado');
        }

        const ingrediente = result.rows[0];
        ingrediente.sector_letra = extraerLetraSector(ingrediente.sector_descripcion, ingrediente.sector_nombre) || ingrediente.sector_nombre || ingrediente.sector_descripcion || null;

        return ingrediente;
    } catch (error) {
        console.error('❌ [BUSQUEDA] Error en buscarIngredientePorCodigo:', error);
        throw new Error(error.message || 'Error al buscar el ingrediente');
    }
}

/**
 * Obtiene ingredientes filtrados por sectores específicos
 * @param {Array|string} sectores - Array de IDs de sectores o 'TODOS'
 * @returns {Promise<Array>} Lista de ingredientes de los sectores especificados
 */
async function obtenerIngredientesPorSectores(sectores) {
    try {
        let query;
        let params = [];

        const selectCampos = `
            SELECT 
                i.id,
                i.codigo,
                i.nombre,
                i.descripcion,
                i.unidad_medida,
                c.nombre as categoria,
                i.categoria_id,
                i.stock_actual,
                COALESCE(i.stock_bultos, 0) as stock_bultos,
                i.sector_id,
                s.nombre as sector_nombre,
                s.descripcion as sector_descripcion,
                -- ✅ CAJAS CERRADAS CON IDENTIDAD DE LOTE PRESERVADA
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'vinculo_id', d.vinculo_id,
                                'lote_id_supabase', v.lote_id_supabase,
                                'lote_codigo_corto', v.lote_codigo_corto,
                                'id_corto', COALESCE(v.lote_codigo_corto, SUBSTRING(v.lote_id_supabase FROM 1 FOR 8)),
                                'cantidad_asignada', d.cantidad_asignada,
                                'cantidad_abierta', COALESCE(d.cantidad_abierta, 0),
                                'cajas_disponibles', d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0),
                                'kilos_por_caja', COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0),
                                'costo_kilo', COALESCE(d.costo_kilo_al_momento, v.costo_kilo_calculado, 0),
                                'fecha_vinculacion', v.fecha_vinculacion
                            ) ORDER BY v.fecha_vinculacion ASC
                        )
                        FROM public.bunker_lotes_destinos d
                        JOIN public.bunker_lotes_vinculos v ON d.vinculo_id = v.id
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text 
                          AND (d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) > 0
                    ),
                    '[]'::json
                ) as lotes_cajas_cerradas,
                -- ✅ CÁLCULO DE STOCK POTENCIAL (stock_actual + bultos * kilos_por_bulto)
                COALESCE(
                    i.stock_actual + (
                        SELECT COALESCE(SUM((d.cantidad_asignada - COALESCE(d.cantidad_abierta, 0)) * (COALESCE(d.kilos_asignados, 0) / NULLIF(d.cantidad_asignada, 0))), 0)
                        FROM public.bunker_lotes_destinos d
                        WHERE d.tipo_destino = 'INGREDIENTE_PRODUCCION' 
                          AND d.destino_id = i.id::text
                    ),
                    i.stock_actual
                ) as stock_potencial
            FROM ingredientes i
            LEFT JOIN sectores_ingredientes s ON i.sector_id = s.id
            LEFT JOIN categorias_ingredientes c ON i.categoria_id = c.id
        `;

        if (sectores === 'TODOS') {
            query = `
                ${selectCampos}
                ORDER BY i.nombre ASC;
            `;
        } else if (Array.isArray(sectores) && sectores.length > 0) {
            // Crear placeholders para la consulta IN
            const placeholders = sectores.map((_, index) => `$${index + 1}`).join(', ');

            query = `
                ${selectCampos}
                WHERE i.sector_id IN (${placeholders})
                ORDER BY i.nombre ASC;
            `;
            params = sectores;
        } else {
            return [];
        }

        const result = await pool.query(query, params);

        // Enriquecer resultados
        const ingredientesEnriquecidos = result.rows.map(ing => ({
            ...ing,
            sector_letra: extraerLetraSector(ing.sector_descripcion, ing.sector_nombre) || ing.sector_nombre || ing.sector_descripcion || null
        }));

        return ingredientesEnriquecidos;
    } catch (error) {
        console.error('❌ [DIFERENCIAS] Error en obtenerIngredientesPorSectores:', error);
        throw new Error('No se pudieron obtener los ingredientes por sectores');
    }
}

/**
 * Obtiene todas las categorías disponibles
 * @returns {Promise<Array>} Lista de categorías
 */
async function obtenerCategorias() {
    try {
        const query = `
            SELECT 
                id,
                nombre,
                descripcion
            FROM categorias_ingredientes
            ORDER BY nombre ASC;
        `;
        const result = await pool.query(query);
        return result.rows;
    } catch (error) {
        console.error('❌ [CATEGORIAS] Error en obtenerCategorias:', error);
        throw new Error('No se pudo obtener la lista de categorías');
    }
}

/**
 * Crea una nueva categoría
 * @param {Object} datos - Datos de la categoría (nombre, descripcion)
 * @returns {Promise<Object>} Categoría creada
 */
async function crearCategoria(datos) {
    try {
        const { nombre, descripcion } = datos;

        if (!nombre || nombre.trim() === '') {
            throw new Error('El nombre de la categoría es requerido');
        }

        const existeQuery = 'SELECT id FROM categorias_ingredientes WHERE LOWER(nombre) = LOWER($1)';
        const existeResult = await pool.query(existeQuery, [nombre.trim()]);

        if (existeResult.rows.length > 0) {
            throw new Error('Ya existe una categoría con ese nombre');
        }

        const insertQuery = `
            INSERT INTO categorias_ingredientes (nombre, descripcion) 
            VALUES ($1, $2) 
            RETURNING id, nombre, descripcion
        `;
        const result = await pool.query(insertQuery, [nombre.trim(), descripcion?.trim() || null]);
        return result.rows[0];
    } catch (error) {
        console.error('❌ [CATEGORIAS] Error en crearCategoria:', error);
        throw new Error(error.message || 'No se pudo crear la categoría');
    }
}

/**
 * Actualiza una categoría existente
 * @param {number} id - ID de la categoría
 * @param {Object} datos - Nuevos datos de la categoría
 * @returns {Promise<Object>} Categoría actualizada
 */
async function actualizarCategoria(id, datos) {
    try {
        const { nombre, descripcion } = datos;

        if (!nombre || nombre.trim() === '') {
            throw new Error('El nombre de la categoría es requerido');
        }

        const existeQuery = 'SELECT id FROM categorias_ingredientes WHERE LOWER(nombre) = LOWER($1) AND id != $2';
        const existeResult = await pool.query(existeQuery, [nombre.trim(), id]);

        if (existeResult.rows.length > 0) {
            throw new Error('Ya existe otra categoría con ese nombre');
        }

        const updateQuery = `
            UPDATE categorias_ingredientes 
            SET nombre = $1, descripcion = $2 
            WHERE id = $3 
            RETURNING id, nombre, descripcion
        `;
        const result = await pool.query(updateQuery, [nombre.trim(), descripcion?.trim() || null, id]);

        if (result.rows.length === 0) {
            throw new Error('Categoría no encontrada');
        }

        return result.rows[0];
    } catch (error) {
        console.error('❌ [CATEGORIAS] Error en actualizarCategoria:', error);
        throw new Error(error.message || 'No se pudo actualizar la categoría');
    }
}


async function eliminarCategoria(id) {
    try {
        // Verificar dependencias
        const checkQuery = 'SELECT COUNT(*) FROM ingredientes WHERE categoria_id = $1';
        const checkResult = await pool.query(checkQuery, [id]);
        
        if (parseInt(checkResult.rows[0].count) > 0) {
            throw new Error('No se puede eliminar la categoría porque hay ingredientes activos que la están usando');
        }

        const deleteQuery = 'DELETE FROM categorias_ingredientes WHERE id = $1 RETURNING *';
        const result = await pool.query(deleteQuery, [id]);

        if (result.rows.length === 0) {
            throw new Error('Categoría no encontrada');
        }

        return { mensaje: 'Categoría eliminada exitosamente' };
    } catch (error) {
        console.error('Error al eliminar categoría:', error);
        throw error;
    }
}

/**
 * Obtiene la trazabilidad cruzada de un ingrediente (en qué recetas/artículos participa)
 * @param {Object} req - Objeto de solicitud de Express
 * @param {Object} res - Objeto de respuesta de Express
 */
async function obtenerTrazabilidadIngrediente(req, res) {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id)) {
            return res.status(400).json({ error: 'ID de ingrediente inválido' });
        }

        // Primero obtener el ingrediente para conocer su nombre
        const ingredienteQuery = 'SELECT nombre FROM ingredientes WHERE id = $1';
        const ingredienteResult = await pool.query(ingredienteQuery, [id]);
        if (ingredienteResult.rows.length === 0) {
            return res.status(404).json({ error: 'Ingrediente no encontrado' });
        }
        const nombreIngrediente = ingredienteResult.rows[0].nombre;

        // Consulta recursiva (CTE) para encontrar dependencias directas e indirectas
        const query = `
            WITH RECURSIVE dependency_tree AS (
                -- Caso Base: Recetas que contienen directamente al ingrediente (por ID o por nombre)
                SELECT 
                    r.id AS receta_id,
                    r.articulo_numero,
                    ri.cantidad::numeric AS cantidad_ingrediente,
                    ri.unidad_medida,
                    1::numeric AS multiplicador,
                    1 AS nivel,
                    ARRAY[r.articulo_numero] AS path
                FROM receta_ingredientes ri
                JOIN recetas r ON ri.receta_id = r.id
                WHERE ri.ingrediente_id = $1 OR LOWER(TRIM(ri.nombre_ingrediente)) = LOWER(TRIM($2))

                UNION ALL

                -- Caso Recursivo: Recetas que contienen un artículo que a su vez tiene receta en el árbol
                SELECT 
                    r_parent.id AS receta_id,
                    r_parent.articulo_numero,
                    dt.cantidad_ingrediente,
                    dt.unidad_medida,
                    (dt.multiplicador * ra.cantidad)::numeric AS multiplicador,
                    dt.nivel + 1 AS nivel,
                    dt.path || r_parent.articulo_numero AS path
                FROM receta_articulos ra
                JOIN recetas r_parent ON ra.receta_id = r_parent.id
                JOIN dependency_tree dt ON ra.articulo_numero = dt.articulo_numero
                WHERE NOT (r_parent.articulo_numero = ANY(dt.path)) -- Evitar ciclos infinitos
            )
            SELECT 
                dt.receta_id,
                dt.articulo_numero,
                a.nombre AS articulo_nombre,
                ba.descripcion AS bunker_descripcion,
                ba.descripcion_generada AS bunker_descripcion_generada,
                SUM(dt.cantidad_ingrediente * dt.multiplicador)::numeric AS cantidad_total_ingrediente,
                dt.unidad_medida,
                MIN(dt.nivel) AS nivel_minimo -- Nivel mínimo de vinculación
            FROM dependency_tree dt
            LEFT JOIN articulos a ON dt.articulo_numero = a.numero
            LEFT JOIN bunker_articulos ba ON dt.articulo_numero = ba.articulo_id
            GROUP BY dt.receta_id, dt.articulo_numero, a.nombre, ba.descripcion, ba.descripcion_generada, dt.unidad_medida
            ORDER BY nivel_minimo ASC, cantidad_total_ingrediente DESC;
        `;

        const result = await pool.query(query, [id, nombreIngrediente]);
        res.json({
            ingrediente: {
                id,
                nombre: nombreIngrediente
            },
            vinculos: result.rows
        });
    } catch (error) {
        console.error('❌ Error al obtener trazabilidad de ingrediente:', error);
        res.status(500).json({ error: 'Error interno del servidor al obtener la trazabilidad' });
    }
}

module.exports = {
    buildSqlCostoNetoKiloBunker,
    obtenerIngredientes,
    obtenerIngrediente,
    crearIngrediente,
    actualizarIngrediente,
    eliminarIngrediente,
    obtenerNuevoCodigo,
    obtenerUsuariosConStock,
    obtenerStockPorUsuario,
    obtenerSectores,
    crearSector,
    actualizarSector,
    eliminarSector,
    obtenerCategorias,
    crearCategoria,
    actualizarCategoria,
    eliminarCategoria,
    buscarIngredientePorCodigo,
    obtenerIngredientesPorSectores,
    obtenerNutrientes,
    actualizarVinculo,
    obtenerTrazabilidadIngrediente
};
