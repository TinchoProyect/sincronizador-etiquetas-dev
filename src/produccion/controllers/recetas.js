const pool = require('../config/database');
const { sincronizarManifestIngredientesB2B } = require('../services/desgloseIngredientesComercialService');

/**
 * Busca un ingrediente por nombre y retorna su ID
 * @param {string} nombre - Nombre del ingrediente a buscar
 * @returns {Promise<number|null>} ID del ingrediente o null si no se encuentra
 */
async function buscarIngredientePorNombre(nombre, db = pool) {
    try {
        const query = `
            SELECT id 
            FROM ingredientes 
            WHERE LOWER(nombre) = LOWER($1)
        `;
        const result = await db.query(query, [nombre]);
        return result.rows[0]?.id || null;
    } catch (error) {
        console.error(`Error buscando ingrediente por nombre ${nombre}:`, error);
        return null;
    }
}

/**
 * Recalcula únicamente costos técnicos internos (bunker_articulos.costo_base y
 * ingredientes.costo_patron de puentes elaborados) tras crear/actualizar una receta.
 * REGLA INNEGOCIABLE: Jamás modifica precios comerciales (bunker_lista_articulos,
 * precios_articulos, nodos_articulos_catalogo, nodos_ofertas_gestor) ni dispara B2B sync.
 */
async function recalcularCostoTecnicoTrasReceta(client, articuloNumero) {
    const vacio = {
        actualizado: false,
        precios_comerciales_modificados: false,
        articulo_principal: null,
        articulos_actualizados: [],
        puentes_actualizados: [],
        alertas_costo_cero: []
    };
    const skuExacto = String(articuloNumero || '').trim();
    if (!skuExacto) return vacio;

    try {
        const costosGrafoService = require('../services/costosGrafoService');
        const upRes = await client.query(
            `SELECT id
             FROM public.articulos_produccion_externa_relacion
             WHERE UPPER(BTRIM(COALESCE(articulo_produccion_codigo, ''))) = UPPER(BTRIM($1))
                OR UPPER(BTRIM(COALESCE(articulo_kilo_codigo, ''))) = UPPER(BTRIM($1))
                OR UPPER(BTRIM(COALESCE(articulo_premezcla_codigo, ''))) = UPPER(BTRIM($1))`,
            [skuExacto]
        );
        const upIds = upRes.rows.map(r => Number(r.id)).filter(n => Number.isInteger(n) && n > 0);

        const sim = await costosGrafoService.simularCascada(
            client,
            {
                tipo: 'SUSTITUCION_RECETAS',
                mix_ids: [],
                skus_receta: [skuExacto],
                up_ids: upIds,
                ing_ids_semilla: []
            },
            { soloListasActivas: false }
        );

        const round2 = (n) => Number((Number(n || 0)).toFixed(2));
        const articulosActualizados = [];
        for (const a of (sim.cambios?.articulos || [])) {
            const nuevo = Number(a.costo_base_nuevo);
            const anterior = Number(a.costo_base_actual || 0);
            if (!Number.isFinite(nuevo) || nuevo <= 0) continue;
            if (Math.abs(nuevo - anterior) <= 0.009) continue;
            await client.query(
                `UPDATE public.bunker_articulos
                 SET costo_base = $1,
                     updated_at = NOW()
                 WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
                [round2(nuevo), a.articulo_id]
            );
            articulosActualizados.push({
                articulo_id: a.articulo_id,
                costo_base_anterior: round2(anterior),
                costo_base_nuevo: round2(nuevo),
                diff: round2(nuevo - anterior)
            });
        }

        const puentesActualizados = [];
        for (const ing of (sim.cambios?.ingredientes || [])) {
            if (String(ing.rol_ingrediente || '').toUpperCase() !== 'PUENTE_ELABORADO') continue;
            const nuevo = Number(ing.costo_nuevo);
            const anterior = Number(ing.costo_actual || 0);
            if (!Number.isFinite(nuevo) || nuevo <= 0) continue;
            if (Math.abs(nuevo - anterior) <= 0.009) continue;
            await client.query(
                `UPDATE public.ingredientes
                 SET costo_patron = $1
                 WHERE id = $2`,
                [round2(nuevo), Number(ing.ingrediente_id)]
            );
            puentesActualizados.push({
                ingrediente_id: Number(ing.ingrediente_id),
                nombre: ing.nombre,
                costo_anterior: round2(anterior),
                costo_nuevo: round2(nuevo),
                diff: round2(nuevo - anterior)
            });
        }

        const skuKey = skuExacto.toUpperCase();
        const artDirecto = articulosActualizados.find(a => String(a.articulo_id || '').trim().toUpperCase() === skuKey);
        let articuloPrincipal = null;
        if (artDirecto) {
            articuloPrincipal = { ...artDirecto, es_articulo_editado: true };
        } else if (articulosActualizados.length > 0) {
            articuloPrincipal = { ...articulosActualizados[0], es_articulo_editado: false };
        }

        return {
            actualizado: articulosActualizados.length > 0 || puentesActualizados.length > 0,
            precios_comerciales_modificados: false,
            articulo_principal: articuloPrincipal,
            articulos_actualizados: articulosActualizados,
            puentes_actualizados: puentesActualizados,
            alertas_costo_cero: sim.alertas_costo_cero || []
        };
    } catch (err) {
        console.warn(`⚠️ [COSTO-TECNICO-RECETA] No se pudo recalcular costo técnico de ${skuExacto}:`, err.message);
        return { ...vacio, error: err.message };
    }
}

/**
 * Guardrail no rígido de coherencia física y protección de bultos primarios (formatos híbridos).
 * - Regla A: bloquea (HTTP 409 DESCALCE_KILOS_RECETA_VS_FICHA) recetas cuya suma de materia prima
 *   alimenticia difiere significativamente de bunker_articulos.kilos_unidad (>0.05 kg y >35%).
 * - Regla B: al crear una receta nueva sobre un bulto primario de compra directa vinculado en
 *   ingrediente_bunker_articulos (es_vinculo_costo_primario = true), exige confirmación explícita
 *   confirmar_formato_hibrido: true (HTTP 409 BULTO_PRIMARIO_REQUIERE_CONFIRMACION_HIBRIDA).
 */
async function validarGuardrailRecetaCoherencia(client, {
    articulo_numero,
    ingredientes,
    esProduccionExternaConArticuloPrincipal = false,
    esRecetaNueva = false,
    confirmar_formato_hibrido = false,
    forzar_descalce_kilos = false,
    origen_bunker = false
}) {
    const skuClean = String(articulo_numero || '').trim();
    if (!skuClean) return { ok: true };

    const baRes = await client.query(
        `SELECT articulo_id,
                COALESCE(kilos_unidad, 0)::numeric(12,4) AS kilos_unidad,
                COALESCE(familia_id, 0)::int AS familia_id,
                COALESCE(es_pack, false) AS es_pack,
                COALESCE(es_combo, false) AS es_combo
         FROM public.bunker_articulos
         WHERE UPPER(TRIM(articulo_id)) = UPPER(TRIM($1))
         LIMIT 1`,
        [skuClean]
    );
    if (baRes.rows.length === 0) return { ok: true };

    const ba = baRes.rows[0];
    const kilosFicha = Number(ba.kilos_unidad || 0);
    const familiaId = Number(ba.familia_id || 0);

    // Regla B: Bulto primario de compra directa -> exige confirmación explícita de formato híbrido al crear receta nueva
    if (esRecetaNueva && familiaId !== 42 && confirmar_formato_hibrido !== true && origen_bunker !== true) {
        const ibaRes = await client.query(
            `SELECT iba.ingrediente_id, i.nombre
             FROM public.ingrediente_bunker_articulos iba
             INNER JOIN public.ingredientes i ON i.id = iba.ingrediente_id
             WHERE UPPER(TRIM(iba.bunker_articulo_id)) = UPPER(TRIM($1))
               AND COALESCE(iba.es_vinculo_costo_primario, false) = true
             LIMIT 1`,
            [ba.articulo_id]
        );
        if (ibaRes.rows.length > 0) {
            const vinc = ibaRes.rows[0];
            return {
                ok: false,
                status: 409,
                body: {
                    error: `El artículo ${ba.articulo_id} es un bulto primario de compra directa vinculado al costo de "${vinc.nombre}" (#${vinc.ingrediente_id}). Confirmá explícitamente si deseás habilitarlo como formato híbrido.`,
                    codigo: 'BULTO_PRIMARIO_REQUIERE_CONFIRMACION_HIBRIDA',
                    articulo_numero: ba.articulo_id,
                    kilos_ficha: kilosFicha,
                    ingrediente_vinculado: {
                        id: Number(vinc.ingrediente_id),
                        nombre: vinc.nombre
                    }
                }
            };
        }
    }

    // Regla A: Coherencia física entre kilos de materia prima alimenticia y kilos_unidad de ficha
    if (
        Array.isArray(ingredientes)
        && ingredientes.length > 0
        && kilosFicha > 0
        && familiaId !== 42
        && !ba.es_pack
        && !ba.es_combo
        && !esProduccionExternaConArticuloPrincipal
        && forzar_descalce_kilos !== true
    ) {
        const ids = ingredientes
            .map(ing => Number(ing.ingrediente_id))
            .filter(id => Number.isInteger(id) && id > 0);
        const nombresNorm = ingredientes
            .filter(ing => !(Number(ing.ingrediente_id) > 0) && ing.nombre_ingrediente)
            .map(ing => String(ing.nombre_ingrediente).trim().toLowerCase());

        const ingMetaById = new Map();
        const ingMetaByNombre = new Map();

        if (ids.length > 0) {
            const rIds = await client.query(
                `SELECT id, LOWER(TRIM(nombre)) AS nombre_norm,
                        COALESCE(es_insumo, false) AS es_insumo,
                        COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente
                 FROM public.ingredientes
                 WHERE id = ANY($1::int[])`,
                [ids]
            );
            for (const row of rIds.rows) {
                ingMetaById.set(Number(row.id), row);
                if (row.nombre_norm) ingMetaByNombre.set(row.nombre_norm, row);
            }
        }
        if (nombresNorm.length > 0) {
            const rNom = await client.query(
                `SELECT id, LOWER(TRIM(nombre)) AS nombre_norm,
                        COALESCE(es_insumo, false) AS es_insumo,
                        COALESCE(rol_ingrediente, 'MATERIA_PRIMA') AS rol_ingrediente
                 FROM public.ingredientes
                 WHERE LOWER(TRIM(nombre)) = ANY($1::text[])`,
                [nombresNorm]
            );
            for (const row of rNom.rows) {
                ingMetaById.set(Number(row.id), row);
                if (row.nombre_norm) ingMetaByNombre.set(row.nombre_norm, row);
            }
        }

        let totalFoodKg = 0;
        for (const ing of ingredientes) {
            const cant = Number(ing.cantidad);
            if (!Number.isFinite(cant) || cant <= 0) continue;

            const ingIdNum = Number(ing.ingrediente_id);
            const nomKey = String(ing.nombre_ingrediente || '').trim().toLowerCase();
            const meta = (Number.isInteger(ingIdNum) && ingIdNum > 0 ? ingMetaById.get(ingIdNum) : null)
                || ingMetaByNombre.get(nomKey)
                || null;

            if (meta && (meta.es_insumo === true || String(meta.rol_ingrediente || '').toUpperCase() === 'INSUMO_EMPAQUE')) {
                continue;
            }

            const u = String(ing.unidad_medida || '').trim().toLowerCase();
            if (['kg', 'kilo', 'kilos', 'kilogramo', 'kilogramos'].includes(u)) {
                totalFoodKg += cant;
            } else if (['g', 'gr', 'grs', 'gramo', 'gramos'].includes(u)) {
                totalFoodKg += cant / 1000;
            }
        }

        if (totalFoodKg > 0) {
            const diffAbs = Math.abs(totalFoodKg - kilosFicha);
            const diffRel = diffAbs / kilosFicha;
            if (diffAbs > 0.05 && diffRel > 0.35) {
                return {
                    ok: false,
                    status: 409,
                    body: {
                        error: `Descalce de kilos detectado: la receta suma ${totalFoodKg.toFixed(2)} kg de materia prima alimenticia, pero la ficha de ${ba.articulo_id} declara ${kilosFicha.toFixed(2)} kg.`,
                        codigo: 'DESCALCE_KILOS_RECETA_VS_FICHA',
                        articulo_numero: ba.articulo_id,
                        kilos_ficha: kilosFicha,
                        kilos_receta_mp: Number(totalFoodKg.toFixed(4))
                    }
                };
            }
        }
    }

    return { ok: true };
}

/**
 * Obtiene el estado de las recetas para una lista de artículos
 * @param {Array<string>} articulos - Lista de números de artículos
 * @returns {Promise<Object>} Objeto con el estado de recetas por artículo
 */
async function obtenerEstadoRecetas(req, res) {
    try {
        const { articulos } = req.body;

        if (!Array.isArray(articulos) || articulos.length === 0) {
            return res.status(400).json({ 
                error: 'Debe proporcionar una lista de artículos' 
            });
        }

        // Consultar qué artículos tienen recetas
        const query = `
            SELECT DISTINCT articulo_numero 
            FROM recetas 
            WHERE articulo_numero = ANY($1)
        `;
        
        const result = await pool.query(query, [articulos]);
        
        // Crear un objeto con el estado de cada artículo
        const estadoRecetas = {};
        articulos.forEach(articulo => {
            estadoRecetas[articulo] = result.rows.some(row => row.articulo_numero === articulo);
        });

        console.log('Estado de recetas:', estadoRecetas);
        res.json(estadoRecetas);

    } catch (error) {
        console.error('Error al obtener estado de recetas:', error);
        res.status(500).json({ error: 'Error al obtener estado de recetas' });
    }
}

/**
 * Valida la integridad de las recetas para una lista de artículos
 * Verifica que todos los ingredientes referenciados en las recetas existan en la tabla ingredientes
 * @param {Array<string>} articulos - Lista de números de artículos
 * @returns {Promise<Object>} Objeto con el estado de integridad por artículo
 */
async function validarIntegridadRecetas(req, res) {
    try {
        const { articulos } = req.body;

        if (!Array.isArray(articulos) || articulos.length === 0) {
            return res.status(400).json({ 
                error: 'Debe proporcionar una lista de artículos' 
            });
        }

        // Consulta para verificar la integridad de las recetas
        const query = `
            SELECT 
                r.articulo_numero,
                COUNT(ri.id) as total_ingredientes,
                COUNT(i.id) as ingredientes_validos,
                CASE 
                    WHEN COUNT(ri.id) = COUNT(i.id) THEN true 
                    ELSE false 
                END as es_integra
            FROM recetas r
            LEFT JOIN receta_ingredientes ri ON r.id = ri.receta_id
            LEFT JOIN ingredientes i ON ri.ingrediente_id = i.id
            WHERE r.articulo_numero = ANY($1)
            GROUP BY r.articulo_numero
        `;
        
        const result = await pool.query(query, [articulos]);
        
        // Crear un objeto con el estado de integridad de cada artículo
        const integridadRecetas = {};
        articulos.forEach(articulo => {
            const recetaData = result.rows.find(row => row.articulo_numero === articulo);
            integridadRecetas[articulo] = recetaData ? recetaData.es_integra : true; // Si no tiene receta, se considera íntegra
        });

        console.log('Integridad de recetas:', integridadRecetas);
        res.json(integridadRecetas);

    } catch (error) {
        console.error('Error al validar integridad de recetas:', error);
        res.status(500).json({ error: 'Error al validar integridad de recetas' });
    }
}

// Controlador para guardar una nueva receta
async function crearReceta(req, res) {
    const client = await pool.connect();
    
    try {
        console.log('📥 crearReceta - Body recibido:', req.body);
        const {
            articulo_numero,
            descripcion,
            ingredientes,
            articulos,
            esProduccionExternaConArticuloPrincipal,
            enlazado_externo,
            upsert,
            reemplazar_ingredientes,
            reemplazar_articulos,
            confirmar_formato_hibrido,
            forzar_descalce_kilos,
            origen_bunker
        } = req.body;

        console.log('📋 esProduccionExternaConArticuloPrincipal:', esProduccionExternaConArticuloPrincipal);

        // Validaciones
        if (!articulo_numero) {
            return res.status(400).json({ error: 'El número de artículo es requerido' });
        }

        // Validar que haya al menos ingredientes O artículos (excepto para producción externa con artículo principal o actualización parcial no destructiva)
        const tieneIngredientes = Array.isArray(ingredientes) && ingredientes.length > 0;
        const tieneArticulos = Array.isArray(articulos) && articulos.length > 0;
        const limpiaIngredientesExplicito = Array.isArray(ingredientes) && ingredientes.length === 0 && reemplazar_ingredientes === true;
        const limpiaArticulosExplicito = Array.isArray(articulos) && articulos.length === 0 && reemplazar_articulos === true;

        if (!tieneIngredientes && !tieneArticulos && !esProduccionExternaConArticuloPrincipal && !(upsert === true && (limpiaIngredientesExplicito || limpiaArticulosExplicito))) {
            return res.status(400).json({ error: 'Debe incluir al menos un ingrediente o artículo, excepto para producción externa con artículo principal' });
        }

        // Validar ingredientes si existen
        if (tieneIngredientes) {
            const ingredientesValidos = ingredientes.every(ing => 
                ing.nombre_ingrediente && 
                ing.unidad_medida && 
                typeof ing.cantidad === 'number' && 
                ing.cantidad > 0
            );

            if (!ingredientesValidos) {
                return res.status(400).json({ 
                    error: 'Todos los ingredientes deben tener nombre, unidad de medida y cantidad válida' 
                });
            }
        }

        // Validar artículos si existen
        if (tieneArticulos) {
            const articulosValidos = articulos.every(art => 
                art.articulo_numero && 
                typeof art.cantidad === 'number' && 
                art.cantidad > 0
            );

            if (!articulosValidos) {
                return res.status(400).json({ 
                    error: 'Todos los artículos deben tener número de artículo y cantidad válida' 
                });
            }
        }

        // Iniciar transacción
        await client.query('BEGIN');

        let recetaId = null;
        let fueActualizada = false;
        let debeReemplazarIngredientes = tieneIngredientes;
        let debeReemplazarArticulos = tieneArticulos;
        let skuCanonicoCrear = String(articulo_numero || '').trim();
        const fasesPreviasCrear = new Map();

        if (upsert === true) {
            const existenteRes = await client.query(
                `SELECT id, articulo_numero, descripcion, COALESCE(enlazado_externo, false) AS enlazado_externo
                 FROM recetas
                 WHERE articulo_numero = $1 OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
                 ORDER BY (articulo_numero = $1) DESC
                 LIMIT 1`,
                [articulo_numero]
            );
            if (existenteRes.rows.length > 0) {
                const existente = existenteRes.rows[0];
                recetaId = existente.id;
                skuCanonicoCrear = existente.articulo_numero || skuCanonicoCrear;
                fueActualizada = true;

                const [cntIngRes, cntArtRes] = await Promise.all([
                    client.query('SELECT COUNT(*)::int AS cnt FROM receta_ingredientes WHERE receta_id = $1', [recetaId]),
                    client.query('SELECT COUNT(*)::int AS cnt FROM receta_articulos WHERE receta_id = $1', [recetaId])
                ]);
                const existingIngCnt = cntIngRes.rows[0]?.cnt || 0;
                const existingArtCnt = cntArtRes.rows[0]?.cnt || 0;

                // Blindaje no destructivo: nunca borrar receta_articulos ni receta_ingredientes salvo envío con ítems o flag explícito
                debeReemplazarIngredientes = Array.isArray(ingredientes) && (ingredientes.length > 0 || reemplazar_ingredientes === true);
                debeReemplazarArticulos = Array.isArray(articulos) && (articulos.length > 0 || reemplazar_articulos === true);

                const finalIngCnt = debeReemplazarIngredientes ? ingredientes.length : existingIngCnt;
                const finalArtCnt = debeReemplazarArticulos ? articulos.length : existingArtCnt;
                if (finalIngCnt === 0 && finalArtCnt === 0 && !esProduccionExternaConArticuloPrincipal) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({ error: 'La receta no puede quedar vacía sin ingredientes ni artículos vinculados' });
                }

                if (debeReemplazarIngredientes && tieneIngredientes) {
                    const checkGuard = await validarGuardrailRecetaCoherencia(client, {
                        articulo_numero: skuCanonicoCrear,
                        ingredientes,
                        esProduccionExternaConArticuloPrincipal,
                        esRecetaNueva: false,
                        confirmar_formato_hibrido,
                        forzar_descalce_kilos,
                        origen_bunker
                    });
                    if (!checkGuard.ok) {
                        await client.query('ROLLBACK');
                        return res.status(checkGuard.status).json(checkGuard.body);
                    }
                }

                if (debeReemplazarIngredientes) {
                    const prevFasesRes = await client.query(
                        `SELECT ingrediente_id, fase_produccion
                         FROM receta_ingredientes
                         WHERE receta_id = $1
                           AND ingrediente_id IS NOT NULL
                           AND fase_produccion IS NOT NULL`,
                        [recetaId]
                    );
                    for (const row of prevFasesRes.rows) {
                        fasesPreviasCrear.set(Number(row.ingrediente_id), row.fase_produccion);
                    }
                    await client.query('DELETE FROM receta_ingredientes WHERE receta_id = $1', [recetaId]);
                }
                if (debeReemplazarArticulos) {
                    await client.query('DELETE FROM receta_articulos WHERE receta_id = $1', [recetaId]);
                }

                const descFinal = descripcion !== undefined ? descripcion : existente.descripcion;
                const enlazadoFinal = enlazado_externo !== undefined ? (enlazado_externo === true) : existente.enlazado_externo;
                await client.query(
                    'UPDATE recetas SET descripcion = $1, enlazado_externo = $2 WHERE id = $3',
                    [descFinal, enlazadoFinal, recetaId]
                );
            }
        }

        if (!recetaId) {
            if (!tieneIngredientes && !tieneArticulos && !esProduccionExternaConArticuloPrincipal) {
                await client.query('ROLLBACK');
                return res.status(400).json({ error: 'Debe incluir al menos un ingrediente o artículo para crear una receta nueva' });
            }

            const checkGuard = await validarGuardrailRecetaCoherencia(client, {
                articulo_numero,
                ingredientes: tieneIngredientes ? ingredientes : [],
                esProduccionExternaConArticuloPrincipal,
                esRecetaNueva: true,
                confirmar_formato_hibrido,
                forzar_descalce_kilos,
                origen_bunker
            });
            if (!checkGuard.ok) {
                await client.query('ROLLBACK');
                return res.status(checkGuard.status).json(checkGuard.body);
            }

            // Insertar la receta
            const recetaQuery = `
                INSERT INTO recetas (articulo_numero, descripcion, fecha_creacion, enlazado_externo)
                VALUES ($1, $2, NOW(), $3)
                RETURNING id
            `;
            const recetaResult = await client.query(recetaQuery, [
                articulo_numero,
                descripcion !== undefined ? descripcion : `Receta de ${articulo_numero}`,
                enlazado_externo === true
            ]);
            recetaId = recetaResult.rows[0].id;
            debeReemplazarIngredientes = tieneIngredientes;
            debeReemplazarArticulos = tieneArticulos;
        }

        // Insertar los ingredientes si existen
        if (debeReemplazarIngredientes && tieneIngredientes) {
            const ingredientesQuery = `
                INSERT INTO receta_ingredientes 
                (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad)
                VALUES ($1, $2, $3, $4, $5)
            `;
            const ingredientesQueryConFase = `
                INSERT INTO receta_ingredientes 
                (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad, fase_produccion)
                VALUES ($1, $2, $3, $4, $5, $6)
            `;

            for (const ing of ingredientes) {
                // Usar el ingrediente_id que viene del frontend si está disponible
                let ingredienteId = ing.ingrediente_id;
                
                // Si no viene el ID, buscar por nombre como fallback (dentro de la transacción)
                if (!ingredienteId) {
                    ingredienteId = await buscarIngredientePorNombre(ing.nombre_ingrediente, client);
                }

                // Normalizar el nombre del ingrediente eliminando espacios extras
                const nombreNormalizado = ing.nombre_ingrediente.trim();
                const faseFinal = ing.fase_produccion
                    || (ingredienteId != null ? fasesPreviasCrear.get(Number(ingredienteId)) : null)
                    || null;
                
                if (faseFinal) {
                    await client.query(ingredientesQueryConFase, [
                        recetaId,
                        ingredienteId,
                        nombreNormalizado,
                        ing.unidad_medida,
                        ing.cantidad,
                        faseFinal
                    ]);
                } else {
                    await client.query(ingredientesQuery, [
                        recetaId,
                        ingredienteId,
                        nombreNormalizado,
                        ing.unidad_medida,
                        ing.cantidad
                    ]);
                }
            }
        }

        // Insertar los artículos si existen
        if (debeReemplazarArticulos && tieneArticulos) {
            const articulosQuery = `
                INSERT INTO receta_articulos 
                (receta_id, articulo_numero, cantidad)
                VALUES ($1, $2, $3)
            `;

            for (const art of articulos) {
                await client.query(articulosQuery, [
                    recetaId,
                    art.articulo_numero,
                    art.cantidad
                ]);
            }
        }

        // Recalcular únicamente costo técnico interno (sin tocar precios comerciales)
        let resumenCostoTecnico = {
            actualizado: false,
            precios_comerciales_modificados: false,
            articulo_principal: null,
            articulos_actualizados: [],
            puentes_actualizados: [],
            alertas_costo_cero: []
        };
        if (debeReemplazarIngredientes) {
            resumenCostoTecnico = await recalcularCostoTecnicoTrasReceta(client, skuCanonicoCrear);
        }

        // Confirmar transacción
        await client.query('COMMIT');
        sincronizarManifestIngredientesB2B().catch(() => {});

        res.status(fueActualizada ? 200 : 201).json({
            message: fueActualizada ? 'Receta actualizada exitosamente' : 'Receta creada exitosamente',
            receta_id: recetaId,
            articulo_numero: skuCanonicoCrear,
            actualizada: fueActualizada,
            costo_tecnico: resumenCostoTecnico
        });

    } catch (error) {
        // Revertir transacción en caso de error
        await client.query('ROLLBACK');
        console.error('Error al crear receta:', error);
        
        // Manejar específicamente el error de clave duplicada
        if (error.code === '23505' && error.constraint === 'recetas_articulo_numero_key') {
            return res.status(400).json({ 
                error: 'Ya existe una receta para este artículo. Por favor edítela en lugar de crear una nueva.'
            });
        }
        
        // Para cualquier otro error, mantener el status 500
        res.status(500).json({ error: 'Error interno del servidor' });
    } finally {
        client.release();
    }
}

/**
 * Obtiene una receta específica por número de artículo
 */
async function obtenerReceta(numero_articulo, opciones = {}) {
    const client = await pool.connect();
    
    try {
        const carroIdRaw = opciones && opciones.carroId ? parseInt(opciones.carroId, 10) : null;
        const carroId = Number.isInteger(carroIdRaw) && carroIdRaw > 0 ? carroIdRaw : null;

        // Obtener la receta base (con coincidencia exacta prioritaria + fallback case-insensitive y por código de barras)
        const recetaBaseQuery = `
            SELECT id, articulo_numero, descripcion, fecha_creacion, COALESCE(enlazado_externo, false) as enlazado_externo
            FROM recetas
            WHERE articulo_numero = $1
               OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (articulo_numero = $1) DESC
            LIMIT 1
        `;
        
        let recetaResult = await client.query(recetaBaseQuery, [numero_articulo]);

        if (recetaResult.rows.length === 0 && numero_articulo) {
            const fallbackBarrasQuery = `
                SELECT r.id, r.articulo_numero, r.descripcion, r.fecha_creacion, COALESCE(r.enlazado_externo, false) as enlazado_externo
                FROM recetas r
                INNER JOIN articulos a ON UPPER(TRIM(a.numero)) = UPPER(TRIM(r.articulo_numero))
                WHERE a.codigo_barras = $1
                LIMIT 1
            `;
            recetaResult = await client.query(fallbackBarrasQuery, [numero_articulo]);
        }
        
        if (recetaResult.rows.length === 0) {
            throw new Error('Receta no encontrada');
        }

        const recetaBase = recetaResult.rows[0];

        // Obtener ingredientes de la receta
        const ingredientesQuery = `
            SELECT ingrediente_id, nombre_ingrediente, unidad_medida, cantidad
            FROM receta_ingredientes
            WHERE receta_id = $1
            ORDER BY id
        `;
        
        const ingredientesResult = await client.query(ingredientesQuery, [recetaBase.id]);

        // Obtener artículos de la receta
        const articulosQuery = `
            SELECT ra.articulo_numero, ra.cantidad, a.nombre as descripcion
            FROM receta_articulos ra
            LEFT JOIN articulos a ON a.numero = ra.articulo_numero
            WHERE ra.receta_id = $1
            ORDER BY ra.id
        `;
        
        const articulosResult = await client.query(articulosQuery, [recetaBase.id]);

        const ingredientesMaestra = ingredientesResult.rows.map(row => ({
            ingrediente_id: row.ingrediente_id,
            nombre_ingrediente: row.nombre_ingrediente,
            unidad_medida: row.unidad_medida,
            cantidad: row.cantidad
        }));

        // Si se consulta en contexto de un carro interno, verificar si existe override puntual activo
        let overrideCarro = null;
        if (carroId) {
            try {
                const chkOv = await client.query(`SELECT to_regclass('public.carros_articulos_receta_overrides') IS NOT NULL AS existe`);
                if (chkOv.rows[0]?.existe) {
                    const ovRes = await client.query(
                        `SELECT ingredientes_json, motivo, actualizado_en
                         FROM public.carros_articulos_receta_overrides
                         WHERE carro_id = $1 AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))
                         LIMIT 1`,
                        [carroId, recetaBase.articulo_numero]
                    );
                    if (ovRes.rows.length > 0) {
                        const rowOv = ovRes.rows[0];
                        const listaOv = Array.isArray(rowOv.ingredientes_json)
                            ? rowOv.ingredientes_json
                            : (typeof rowOv.ingredientes_json === 'string' ? JSON.parse(rowOv.ingredientes_json || '[]') : []);
                        if (listaOv.length > 0) {
                            overrideCarro = {
                                motivo: rowOv.motivo || null,
                                actualizado_en: rowOv.actualizado_en || null,
                                ingredientes: listaOv.map(it => ({
                                    ingrediente_id: it.ingrediente_id ? Number(it.ingrediente_id) : null,
                                    nombre_ingrediente: it.nombre_ingrediente || it.nombre || '',
                                    unidad_medida: it.unidad_medida || (it.es_insumo ? 'unidades' : 'Kilo'),
                                    cantidad: Number(it.cantidad || 0),
                                    es_insumo: Boolean(it.es_insumo)
                                }))
                            };
                        }
                    }
                }
            } catch (ovErr) {
                console.warn(`⚠️ [OBTENER-RECETA] Aviso leyendo override de carro #${carroId}:`, ovErr.message);
            }
        }

        // Estructurar la respuesta
        const receta = {
            articulo_numero: recetaBase.articulo_numero,
            descripcion: recetaBase.descripcion,
            fecha_creacion: recetaBase.fecha_creacion,
            enlazado_externo: recetaBase.enlazado_externo,
            es_override_carro: Boolean(overrideCarro),
            ...(overrideCarro ? {
                override_motivo: overrideCarro.motivo,
                override_actualizado_en: overrideCarro.actualizado_en,
                receta_maestra_ingredientes: ingredientesMaestra
            } : {}),
            ingredientes: overrideCarro ? overrideCarro.ingredientes : ingredientesMaestra,
            articulos: articulosResult.rows.map(row => ({
                articulo_numero: row.articulo_numero,
                cantidad: row.cantidad,
                descripcion: row.descripcion
            }))
        };

        return receta;

    } finally {
        client.release();
    }
}

// Controlador para actualizar una receta existente
async function actualizarReceta(req, res) {
    const client = await pool.connect();
    
    try {
        console.log('📥 actualizarReceta - Body recibido:', req.body);
        const numero_articulo = req.params.numero_articulo || req.query.codigo || req.body.articulo_numero;
        const {
            descripcion,
            ingredientes,
            articulos,
            esProduccionExternaConArticuloPrincipal,
            enlazado_externo,
            reemplazar_ingredientes,
            reemplazar_articulos,
            confirmar_formato_hibrido,
            forzar_descalce_kilos,
            origen_bunker
        } = req.body;

        console.log('📋 esProduccionExternaConArticuloPrincipal:', esProduccionExternaConArticuloPrincipal);

        // Validar que haya al menos ingredientes O artículos (excepto para producción externa con artículo principal o limpieza explícita de una sola cara)
        const tieneIngredientes = Array.isArray(ingredientes) && ingredientes.length > 0;
        const tieneArticulos = Array.isArray(articulos) && articulos.length > 0;
        const limpiaIngredientesExplicito = Array.isArray(ingredientes) && ingredientes.length === 0 && reemplazar_ingredientes === true;
        const limpiaArticulosExplicito = Array.isArray(articulos) && articulos.length === 0 && reemplazar_articulos === true;

        if (!tieneIngredientes && !tieneArticulos && !esProduccionExternaConArticuloPrincipal && !limpiaIngredientesExplicito && !limpiaArticulosExplicito) {
            return res.status(400).json({ error: 'Debe incluir al menos un ingrediente o artículo, excepto para producción externa con artículo principal' });
        }

        // Validar ingredientes si existen
        if (tieneIngredientes) {
            const ingredientesValidos = ingredientes.every(ing => 
                ing.nombre_ingrediente && 
                ing.unidad_medida && 
                typeof ing.cantidad === 'number' && 
                ing.cantidad > 0
            );

            if (!ingredientesValidos) {
                return res.status(400).json({ 
                    error: 'Todos los ingredientes deben tener nombre, unidad de medida y cantidad válida' 
                });
            }
        }

        // Validar artículos si existen
        if (tieneArticulos) {
            const articulosValidos = articulos.every(art => 
                art.articulo_numero && 
                typeof art.cantidad === 'number' && 
                art.cantidad > 0
            );

            if (!articulosValidos) {
                return res.status(400).json({ 
                    error: 'Todos los artículos deben tener número de artículo y cantidad válida' 
                });
            }
        }

        // Iniciar transacción
        await client.query('BEGIN');

        // Verificar si la receta existe
        const recetaQuery = `
            SELECT id, articulo_numero, descripcion, COALESCE(enlazado_externo, false) AS enlazado_externo
            FROM recetas 
            WHERE articulo_numero = $1
               OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (articulo_numero = $1) DESC
            LIMIT 1
        `;
        const recetaResult = await client.query(recetaQuery, [numero_articulo]);
        
        if (recetaResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Receta no encontrada' });
        }

        const existente = recetaResult.rows[0];
        const recetaId = existente.id;
        const skuCanonico = existente.articulo_numero || numero_articulo;

        const [cntIngRes, cntArtRes] = await Promise.all([
            client.query('SELECT COUNT(*)::int AS cnt FROM receta_ingredientes WHERE receta_id = $1', [recetaId]),
            client.query('SELECT COUNT(*)::int AS cnt FROM receta_articulos WHERE receta_id = $1', [recetaId])
        ]);
        const existingIngCnt = cntIngRes.rows[0]?.cnt || 0;
        const existingArtCnt = cntArtRes.rows[0]?.cnt || 0;

        // Blindaje no destructivo: preservar receta_articulos cuando un cliente parcial edita solo ingredientes (y viceversa)
        const debeReemplazarIngredientes = Array.isArray(ingredientes) && (ingredientes.length > 0 || reemplazar_ingredientes === true);
        const debeReemplazarArticulos = Array.isArray(articulos) && (articulos.length > 0 || reemplazar_articulos === true);

        const finalIngCnt = debeReemplazarIngredientes ? ingredientes.length : existingIngCnt;
        const finalArtCnt = debeReemplazarArticulos ? articulos.length : existingArtCnt;
        if (finalIngCnt === 0 && finalArtCnt === 0 && !esProduccionExternaConArticuloPrincipal) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'La receta no puede quedar vacía sin ingredientes ni artículos vinculados' });
        }

        if (debeReemplazarIngredientes && tieneIngredientes) {
            const checkGuard = await validarGuardrailRecetaCoherencia(client, {
                articulo_numero: skuCanonico,
                ingredientes,
                esProduccionExternaConArticuloPrincipal,
                esRecetaNueva: false,
                confirmar_formato_hibrido,
                forzar_descalce_kilos,
                origen_bunker
            });
            if (!checkGuard.ok) {
                await client.query('ROLLBACK');
                return res.status(checkGuard.status).json(checkGuard.body);
            }
        }

        const fasesPreviasPorIngId = new Map();
        if (debeReemplazarIngredientes) {
            const prevFasesRes = await client.query(
                `SELECT ingrediente_id, fase_produccion
                 FROM receta_ingredientes
                 WHERE receta_id = $1
                   AND ingrediente_id IS NOT NULL
                   AND fase_produccion IS NOT NULL`,
                [recetaId]
            );
            for (const row of prevFasesRes.rows) {
                fasesPreviasPorIngId.set(Number(row.ingrediente_id), row.fase_produccion);
            }
            await client.query('DELETE FROM receta_ingredientes WHERE receta_id = $1', [recetaId]);
        }
        if (debeReemplazarArticulos) {
            await client.query('DELETE FROM receta_articulos WHERE receta_id = $1', [recetaId]);
        }

        // Actualizar descripción y enlace externo preservando los valores existentes cuando se omiten
        const descFinal = descripcion !== undefined ? descripcion : existente.descripcion;
        const enlazadoFinal = enlazado_externo !== undefined ? (enlazado_externo === true) : existente.enlazado_externo;
        await client.query('UPDATE recetas SET descripcion = $1, enlazado_externo = $2 WHERE id = $3', [descFinal, enlazadoFinal, recetaId]);

        // Insertar nuevos ingredientes si existen
        if (debeReemplazarIngredientes && tieneIngredientes) {
            const ingredientesQuery = `
                INSERT INTO receta_ingredientes 
                (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad)
                VALUES ($1, $2, $3, $4, $5)
            `;
            const ingredientesQueryConFase = `
                INSERT INTO receta_ingredientes 
                (receta_id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad, fase_produccion)
                VALUES ($1, $2, $3, $4, $5, $6)
            `;

            for (const ing of ingredientes) {
                // Usar el ingrediente_id que viene del frontend si está disponible
                let ingredienteId = ing.ingrediente_id;
                
                // Si no viene el ID, buscar por nombre como fallback (dentro de la transacción)
                if (!ingredienteId) {
                    ingredienteId = await buscarIngredientePorNombre(ing.nombre_ingrediente, client);
                }

                // Normalizar el nombre del ingrediente eliminando espacios extras
                const nombreNormalizado = ing.nombre_ingrediente.trim();
                const faseFinal = ing.fase_produccion
                    || (ingredienteId != null ? fasesPreviasPorIngId.get(Number(ingredienteId)) : null)
                    || null;
                
                if (faseFinal) {
                    await client.query(ingredientesQueryConFase, [
                        recetaId,
                        ingredienteId,
                        nombreNormalizado,
                        ing.unidad_medida,
                        ing.cantidad,
                        faseFinal
                    ]);
                } else {
                    await client.query(ingredientesQuery, [
                        recetaId,
                        ingredienteId,
                        nombreNormalizado,
                        ing.unidad_medida,
                        ing.cantidad
                    ]);
                }
            }
        }

        // Insertar nuevos artículos si existen
        if (debeReemplazarArticulos && tieneArticulos) {
            const articulosQuery = `
                INSERT INTO receta_articulos 
                (receta_id, articulo_numero, cantidad)
                VALUES ($1, $2, $3)
            `;

            for (const art of articulos) {
                await client.query(articulosQuery, [
                    recetaId,
                    art.articulo_numero,
                    art.cantidad
                ]);
            }
        }

        // Recalcular únicamente costo técnico interno (sin tocar precios comerciales)
        let resumenCostoTecnico = {
            actualizado: false,
            precios_comerciales_modificados: false,
            articulo_principal: null,
            articulos_actualizados: [],
            puentes_actualizados: [],
            alertas_costo_cero: []
        };
        if (debeReemplazarIngredientes) {
            resumenCostoTecnico = await recalcularCostoTecnicoTrasReceta(client, skuCanonico);
        }

        // Confirmar transacción
        await client.query('COMMIT');
        sincronizarManifestIngredientesB2B().catch(() => {});

        res.json({
            message: 'Receta actualizada exitosamente',
            receta_id: recetaId,
            articulo_numero: skuCanonico,
            costo_tecnico: resumenCostoTecnico
        });

    } catch (error) {
        // Revertir transacción en caso de error
        await client.query('ROLLBACK');
        console.error('Error al actualizar receta:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    } finally {
        client.release();
    }
}

/**
 * Expande recursivamente los ingredientes de un artículo, consolidando cantidades
 * @param {string} numeroArticulo - Número del artículo a expandir
 * @param {number} cantidadBase - Cantidad base para multiplicar (por defecto 1)
 * @param {Set} procesados - Set de artículos ya procesados para evitar ciclos
 * @returns {Promise<Array>} Lista de ingredientes expandidos con cantidades
 */
async function expandirIngredientes(numeroArticulo, cantidadBase = 1, procesados = new Set(), opciones = {}) {
    // Evitar ciclos infinitos
    if (procesados.has(numeroArticulo)) {
        return [];
    }
    procesados.add(numeroArticulo);

    try {
        const carroId = opciones && opciones.carroId ? parseInt(opciones.carroId, 10) : null;
        const receta = await obtenerReceta(numeroArticulo, carroId ? { carroId } : {});
        const esOverrideCarro = Boolean(receta.es_override_carro);
        let ingredientesExpandidos = [];

        for (const ingrediente of receta.ingredientes) {
            const cantidadTotal = ingrediente.cantidad * cantidadBase;

            try {
                // Verificar si el ingrediente es un mix (tiene su propia receta)
                const subReceta = await obtenerReceta(ingrediente.nombre_ingrediente);
                
                // Si es un mix, expandir recursivamente (sin carroId en sub-recetas)
                const subIngredientes = await expandirIngredientes(
                    ingrediente.nombre_ingrediente,
                    cantidadTotal,
                    procesados
                );
                ingredientesExpandidos = ingredientesExpandidos.concat(subIngredientes);
            } catch (error) {
                // Si no es un mix, agregar como ingrediente base
                ingredientesExpandidos.push({
                    ingrediente_id: ingrediente.ingrediente_id,
                    nombre: ingrediente.nombre_ingrediente,
                    cantidad: cantidadTotal,
                    unidad_medida: ingrediente.unidad_medida,
                    ...(esOverrideCarro ? { es_override_carro: true } : {})
                });
            }
        }

        // Consolidar ingredientes duplicados sumando cantidades
        const consolidados = {};
        ingredientesExpandidos.forEach(ing => {
            const key = `${ing.nombre}-${ing.unidad_medida}`;
            if (consolidados[key]) {
                consolidados[key].cantidad += ing.cantidad;
                if (ing.es_override_carro) consolidados[key].es_override_carro = true;
            } else {
                consolidados[key] = { ...ing };
            }
        });

        return Object.values(consolidados);
    } catch (error) {
        console.error(`Error expandiendo ingredientes para ${numeroArticulo}:`, error);
        return [];
    }
}

/**
 * Obtiene los ingredientes expandidos de un artículo
 */
async function obtenerIngredientesExpandidos(req, res) {
    try {
        const numero_articulo = req.params.numero_articulo || req.query.codigo;
        const carroIdRaw = req.query.carroId ? parseInt(req.query.carroId, 10) : null;
        const carroId = Number.isInteger(carroIdRaw) && carroIdRaw > 0 ? carroIdRaw : null;
        
        // 🔧 CORRECCIÓN: Verificar primero si el artículo existe en la base de datos
        const articuloQuery = `
            SELECT numero, nombre 
            FROM articulos 
            WHERE numero = $1
        `;
        const articuloResult = await pool.query(articuloQuery, [numero_articulo]);
        
        // Si el artículo no existe en absoluto, devolver 404
        if (articuloResult.rows.length === 0) {
            return res.status(404).json({ 
                error: 'Artículo no encontrado' 
            });
        }
        
        // El artículo existe, intentar expandir ingredientes (respetando override puntual del carro si se indicó carroId)
        const ingredientes = await expandirIngredientes(numero_articulo, 1, new Set(), carroId ? { carroId } : {});
        
        // 🔧 CORRECCIÓN: Si el artículo existe pero no tiene ingredientes, devolver array vacío
        // Esto es válido para artículos como almendras tostadas que no se combinan con otros insumos
        res.json(ingredientes);
        
    } catch (error) {
        console.error('Error al obtener ingredientes expandidos:', error);
        res.status(500).json({ 
            error: 'Error al procesar los ingredientes expandidos' 
        });
    }
}

/**
 * Elimina una receta y todos sus ingredientes asociados
 */
async function eliminarReceta(req, res) {
    const client = await pool.connect();
    
    try {
        const numero_articulo = req.params.numero_articulo || req.query.codigo;

        if (!numero_articulo) {
            return res.status(400).json({ error: 'El número de artículo es requerido' });
        }

        // Iniciar transacción
        await client.query('BEGIN');

        // Verificar si la receta existe
        const recetaQuery = `
            SELECT id FROM recetas 
            WHERE articulo_numero = $1
               OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (articulo_numero = $1) DESC
            LIMIT 1
        `;
        const recetaResult = await client.query(recetaQuery, [numero_articulo]);
        
        if (recetaResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Receta no encontrada' });
        }

        const recetaId = recetaResult.rows[0].id;

        // Eliminar ingredientes y artículos de la receta
        await client.query('DELETE FROM receta_ingredientes WHERE receta_id = $1', [recetaId]);
        await client.query('DELETE FROM receta_articulos WHERE receta_id = $1', [recetaId]);

        // Eliminar la receta
        await client.query('DELETE FROM recetas WHERE id = $1', [recetaId]);

        // Confirmar transacción
        await client.query('COMMIT');
        sincronizarManifestIngredientesB2B().catch(() => {});

        res.json({
            message: 'Receta eliminada exitosamente'
        });

    } catch (error) {
        // Revertir transacción en caso de error
        await client.query('ROLLBACK');
        console.error('Error al eliminar receta:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    } finally {
        client.release();
    }
}

/**
 * ============================================
 * MÓDULO DE SUGERENCIAS DE PRODUCCIÓN
 * ============================================
 */

/**
 * Obtiene la sugerencia de producción configurada para un artículo
 * GET /api/produccion/recetas/:numero_articulo/sugerencia
 */
async function obtenerSugerencia(req, res) {
    const client = await pool.connect();
    
    try {
        const numero_articulo = req.params.numero_articulo || req.query.codigo;
        
        console.log(`[SUGERENCIAS] Obteniendo sugerencia para artículo: ${numero_articulo}`);

        if (!numero_articulo) {
            return res.status(400).json({ 
                error: 'El número de artículo es requerido' 
            });
        }

        // Consultar la sugerencia actual (coincidencia exacta prioritaria + fallback case-insensitive y por código de barras)
        const query = `
            SELECT 
                r.articulo_numero,
                r.articulo_sugerido_numero,
                a.nombre as articulo_sugerido_nombre,
                a.codigo_barras as articulo_sugerido_codigo_barras
            FROM recetas r
            LEFT JOIN articulos a ON a.numero = r.articulo_sugerido_numero
            WHERE r.articulo_numero = $1
               OR UPPER(TRIM(r.articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (r.articulo_numero = $1) DESC
            LIMIT 1
        `;
        
        let result = await client.query(query, [numero_articulo]);

        if (result.rows.length === 0) {
            const fallbackBarras = await client.query(`
                SELECT 
                    r.articulo_numero,
                    r.articulo_sugerido_numero,
                    sug.nombre as articulo_sugerido_nombre,
                    sug.codigo_barras as articulo_sugerido_codigo_barras
                FROM recetas r
                INNER JOIN articulos orig ON UPPER(TRIM(orig.numero)) = UPPER(TRIM(r.articulo_numero))
                LEFT JOIN articulos sug ON sug.numero = r.articulo_sugerido_numero
                WHERE orig.codigo_barras = $1
                LIMIT 1
            `, [numero_articulo]);
            result = fallbackBarras;
        }
        
        if (result.rows.length === 0) {
            // El artículo no tiene receta registrada
            console.log(`[SUGERENCIAS] Artículo ${numero_articulo} sin receta registrada`);
            return res.status(404).json({ 
                error: 'Receta no encontrada para este artículo',
                tiene_receta: false,
                tiene_sugerencia: false
            });
        }

        const receta = result.rows[0];
        const tieneSugerencia = receta.articulo_sugerido_numero !== null;

        console.log(`[SUGERENCIAS] Sugerencia encontrada: ${tieneSugerencia ? receta.articulo_sugerido_numero : 'ninguna'}`);

        res.json({
            articulo_numero: receta.articulo_numero,
            tiene_receta: true,
            tiene_sugerencia: tieneSugerencia,
            sugerencia: tieneSugerencia ? {
                articulo_numero: receta.articulo_sugerido_numero,
                nombre: receta.articulo_sugerido_nombre,
                codigo_barras: receta.articulo_sugerido_codigo_barras
            } : null
        });

    } catch (error) {
        console.error('[SUGERENCIAS] Error al obtener sugerencia:', error);
        res.status(500).json({ 
            error: 'Error al obtener sugerencia de producción' 
        });
    } finally {
        client.release();
    }
}

/**
 * Guarda o actualiza la sugerencia de producción para un artículo
 * PUT /api/produccion/recetas/:numero_articulo/sugerencia
 */
async function guardarSugerencia(req, res) {
    const client = await pool.connect();
    
    try {
        const numero_articulo = req.params.numero_articulo || req.query.codigo || req.body.articulo_numero;
        const { articulo_sugerido_numero } = req.body;

        console.log(`[SUGERENCIAS] Guardando sugerencia para ${numero_articulo} → ${articulo_sugerido_numero}`);

        if (!numero_articulo) {
            return res.status(400).json({ 
                error: 'El número de artículo es requerido' 
            });
        }

        if (!articulo_sugerido_numero) {
            return res.status(400).json({ 
                error: 'El artículo sugerido es requerido' 
            });
        }

        // Verificar que el artículo sugerido existe
        const verificarArticuloQuery = `
            SELECT numero, nombre 
            FROM articulos 
            WHERE numero = $1
               OR UPPER(TRIM(numero)) = UPPER(TRIM($1))
            ORDER BY (numero = $1) DESC
            LIMIT 1
        `;
        const articuloResult = await client.query(verificarArticuloQuery, [articulo_sugerido_numero]);
        
        if (articuloResult.rows.length === 0) {
            return res.status(404).json({ 
                error: 'El artículo sugerido no existe en el sistema' 
            });
        }

        // Verificar que la receta existe
        const verificarRecetaQuery = `
            SELECT id, articulo_numero 
            FROM recetas 
            WHERE articulo_numero = $1
               OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (articulo_numero = $1) DESC
            LIMIT 1
        `;
        const recetaResult = await client.query(verificarRecetaQuery, [numero_articulo]);
        
        if (recetaResult.rows.length === 0) {
            return res.status(404).json({ 
                error: 'No existe receta para este artículo. Debe crear la receta primero.' 
            });
        }

        const recetaId = recetaResult.rows[0].id;
        const sugeridoExacto = articuloResult.rows[0].numero;

        // Actualizar la sugerencia
        const updateQuery = `
            UPDATE recetas 
            SET articulo_sugerido_numero = $1
            WHERE id = $2
            RETURNING articulo_numero, articulo_sugerido_numero
        `;
        
        const updateResult = await client.query(updateQuery, [sugeridoExacto, recetaId]);

        console.log(`[SUGERENCIAS] ✅ Sugerencia guardada: ${numero_articulo} → ${sugeridoExacto}`);

        res.json({
            message: 'Sugerencia guardada exitosamente',
            articulo_numero: updateResult.rows[0].articulo_numero,
            articulo_sugerido_numero: updateResult.rows[0].articulo_sugerido_numero,
            articulo_sugerido_nombre: articuloResult.rows[0].nombre
        });

    } catch (error) {
        console.error('[SUGERENCIAS] Error al guardar sugerencia:', error);
        res.status(500).json({ 
            error: 'Error al guardar sugerencia de producción' 
        });
    } finally {
        client.release();
    }
}

/**
 * Elimina la sugerencia de producción para un artículo (establece en NULL)
 * DELETE /api/produccion/recetas/:numero_articulo/sugerencia
 */
async function eliminarSugerencia(req, res) {
    const client = await pool.connect();
    
    try {
        const numero_articulo = req.params.numero_articulo || req.query.codigo;

        console.log(`[SUGERENCIAS] Eliminando sugerencia para artículo: ${numero_articulo}`);

        if (!numero_articulo) {
            return res.status(400).json({ 
                error: 'El número de artículo es requerido' 
            });
        }

        // Verificar que la receta existe
        const verificarRecetaQuery = `
            SELECT id, articulo_numero, articulo_sugerido_numero 
            FROM recetas 
            WHERE articulo_numero = $1
               OR UPPER(TRIM(articulo_numero)) = UPPER(TRIM($1))
            ORDER BY (articulo_numero = $1) DESC
            LIMIT 1
        `;
        const recetaResult = await client.query(verificarRecetaQuery, [numero_articulo]);
        
        if (recetaResult.rows.length === 0) {
            return res.status(404).json({ 
                error: 'No existe receta para este artículo' 
            });
        }

        const receta = recetaResult.rows[0];
        
        if (!receta.articulo_sugerido_numero) {
            console.log(`[SUGERENCIAS] Artículo ${numero_articulo} no tiene sugerencia configurada`);
            return res.json({
                message: 'El artículo no tenía sugerencia configurada',
                articulo_numero: receta.articulo_numero
            });
        }

        // Eliminar la sugerencia (establecer en NULL)
        const deleteQuery = `
            UPDATE recetas 
            SET articulo_sugerido_numero = NULL
            WHERE id = $1
            RETURNING articulo_numero
        `;
        
        await client.query(deleteQuery, [receta.id]);

        console.log(`[SUGERENCIAS] ✅ Sugerencia eliminada para: ${receta.articulo_numero}`);

        res.json({
            message: 'Sugerencia eliminada exitosamente',
            articulo_numero: receta.articulo_numero
        });

    } catch (error) {
        console.error('[SUGERENCIAS] Error al eliminar sugerencia:', error);
        res.status(500).json({ 
            error: 'Error al eliminar sugerencia de producción' 
        });
    } finally {
        client.release();
    }
}

module.exports = {
    crearReceta,
    obtenerEstadoRecetas,
    validarIntegridadRecetas,
    obtenerReceta,
    actualizarReceta,
    obtenerIngredientesExpandidos,
    eliminarReceta,
    // Nuevos endpoints de sugerencias
    obtenerSugerencia,
    guardarSugerencia,
    eliminarSugerencia,
    // Helpers reutilizables por carroAjusteRecetaService
    validarGuardrailRecetaCoherencia,
    recalcularCostoTecnicoTrasReceta,
    buscarIngredientePorNombre
};
