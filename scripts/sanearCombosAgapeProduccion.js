'use strict';

/**
 * Script idempotente y auditado de saneamiento puntual para los 2 combos reales de Ágape:
 * - CMBBAYMIX750
 * - CMBCHBYX800
 *
 * Qué hace (solo bajo --aplicar --confirmar; por defecto corre en --dry-run read-only):
 * 1. Persiste minutos_mano_obra = 1.0000 y tarifa_colaborador_id = 1 en public.bunker_articulos
 *    para ambos combos (sin modificar precios, márgenes ni modo_precio_combo).
 * 2. Quita el emoji 🧡 de la nomenclatura oficial de CMBBAYMIX750 en:
 *    - public.bunker_articulos (descripcion_generada y propiedades_dinamicas.posiciones.pos_1.valor)
 *    - public.bunker_diccionario (#1607 / "Barra y mix 🧡" -> "Barra y mix", re-apuntando
 *      public.bunker_relacion_atributo_principal sin colisionar unq_bunker_relacion_atributo_id_categoria)
 *    - public.nodos_articulos_catalogo (nombre_publico y nomenclatura_bunker)
 *    - public.articulos / public.recetas si tuvieran el nombre heredado con 🧡
 * 3. Conserva intacto el alias comercial de Ágape en public.nodos_ofertas_gestor
 *    (nombre_vidriera_personalizado = "Combo Barra y mix 🧡") y ambos combos en Modo 1 al 25%.
 *
 * Uso:
 *   node scripts/sanearCombosAgapeProduccion.js --dry-run
 *   node scripts/sanearCombosAgapeProduccion.js --aplicar --confirmar
 */

require('dotenv').config();
const db = require('../src/produccion/config/database');

const SKUS_OBJETIVO = ['CMBBAYMIX750', 'CMBCHBYX800'];
const SKU_CON_EMOJI = 'CMBBAYMIX750';
const EMOJI_TARGET_REGEX = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu;

function limpiarTextoOficial(str) {
    if (typeof str !== 'string') return str;
    return str
        .replace(EMOJI_TARGET_REGEX, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

function limpiarPropiedadesDinamicas(propsRaw, limpiarEmoji = true) {
    if (!propsRaw || typeof propsRaw !== 'object') return { changed: false, value: propsRaw };
    const clone = JSON.parse(JSON.stringify(propsRaw));
    let changed = false;

    if (clone.articulo_principal && typeof clone.articulo_principal === 'object') {
        const apObj = clone.articulo_principal;
        if (apObj.id !== undefined && clone.articulo_principal_id === undefined) {
            clone.articulo_principal_id = apObj.id;
        }
        if (apObj.abreviatura && !clone.articulo_principal_abreviatura) {
            clone.articulo_principal_abreviatura = apObj.abreviatura;
        }
        clone.articulo_principal = String(apObj.valor || apObj.termino || 'Combo').trim() || 'Combo';
        changed = true;
    }

    if (limpiarEmoji) {
        const pos1Valor = clone?.posiciones?.pos_1?.valor;
        if (typeof pos1Valor === 'string') {
            const limpio = limpiarTextoOficial(pos1Valor);
            if (limpio !== pos1Valor) {
                clone.posiciones.pos_1.valor = limpio;
                changed = true;
            }
        }
        if (typeof clone.definicion === 'string') {
            const limpio = limpiarTextoOficial(clone.definicion);
            if (limpio !== clone.definicion) {
                clone.definicion = limpio;
                changed = true;
            }
        }
    }
    return { changed, value: clone };
}

async function auditarEstadoActual(client) {
    const bunkerRes = await client.query(`
        SELECT articulo_id, descripcion_generada, propiedades_dinamicas,
               minutos_mano_obra, tarifa_colaborador_id, costo_base
        FROM public.bunker_articulos
        WHERE articulo_id = ANY($1::text[])
        ORDER BY articulo_id
    `, [SKUS_OBJETIVO]);

    const dicRes = await client.query(`
        SELECT id, termino, abreviatura, categoria
        FROM public.bunker_diccionario
        WHERE id = 1607
           OR LOWER(TRIM(termino)) IN ('barra y mix', 'barra y mix 🧡')
           OR (LOWER(COALESCE(categoria, '')) = 'definicion' AND termino LIKE '%🧡%')
        ORDER BY id
    `);

    const catRes = await client.query(`
        SELECT id, sku_nodo, nombre_publico, nomenclatura_bunker,
               modo_precio_combo, margen_lamda_pct, precio_base_nodo_final,
               precio_manual_override
        FROM public.nodos_articulos_catalogo
        WHERE sku_nodo = ANY($1::text[])
        ORDER BY sku_nodo
    `, [SKUS_OBJETIVO]);

    const ofertasRes = await client.query(`
        SELECT nog.id, nm.slug, nm.nombre_marca, cat.sku_nodo,
               nog.habilitado_lamda, nog.publicado_tienda,
               nog.nombre_vidriera_personalizado, nog.precio_venta_vecino
        FROM public.nodos_ofertas_gestor nog
        JOIN public.nodos_articulos_catalogo cat ON cat.id = nog.articulo_catalogo_id
        JOIN public.nodos_maestro nm ON nm.id = nog.nodo_id
        WHERE cat.sku_nodo = ANY($1::text[])
        ORDER BY cat.sku_nodo, nm.id
    `, [SKUS_OBJETIVO]);

    const artRes = await client.query(`
        SELECT numero, nombre
        FROM public.articulos
        WHERE numero = ANY($1::text[])
           OR nombre LIKE '%Barra y mix 🧡%'
        ORDER BY numero
    `, [SKUS_OBJETIVO]);

    const relColRes = await client.query(`
        SELECT id, familia_id, articulo_principal_id, termino_id, termino_texto, categoria
        FROM public.bunker_relacion_atributo_principal
        WHERE termino_id = ANY($1::int[])
        ORDER BY id
    `, [dicRes.rows.map((r) => r.id)]);

    return {
        bunker: bunkerRes.rows,
        diccionario: dicRes.rows,
        relaciones: relColRes.rows,
        catalogo: catRes.rows,
        ofertas: ofertasRes.rows,
        articulos: artRes.rows
    };
}

function construirPlan(estado) {
    const acciones = [];

    for (const art of estado.bunker) {
        const nuevoMin = 1.0;
        const nuevaTarifa = 1;
        const curMin = art.minutos_mano_obra === null ? null : Number(art.minutos_mano_obra);
        const curTar = art.tarifa_colaborador_id === null ? null : Number(art.tarifa_colaborador_id);

        const descLimpia = art.articulo_id === SKU_CON_EMOJI
            ? limpiarTextoOficial(art.descripcion_generada)
            : art.descripcion_generada;
        const propsLimpia = limpiarPropiedadesDinamicas(art.propiedades_dinamicas, art.articulo_id === SKU_CON_EMOJI);

        const cambiaMo = curMin !== nuevoMin || curTar !== nuevaTarifa;
        const cambiaDesc = descLimpia !== art.descripcion_generada;

        if (cambiaMo || cambiaDesc || propsLimpia.changed) {
            acciones.push({
                tabla: 'bunker_articulos',
                articulo_id: art.articulo_id,
                antes: {
                    descripcion_generada: art.descripcion_generada,
                    articulo_principal: art.propiedades_dinamicas?.articulo_principal ?? null,
                    pos_1_valor: art.propiedades_dinamicas?.posiciones?.pos_1?.valor ?? null,
                    minutos_mano_obra: curMin,
                    tarifa_colaborador_id: curTar
                },
                despues: {
                    descripcion_generada: descLimpia,
                    articulo_principal: propsLimpia.value?.articulo_principal ?? null,
                    pos_1_valor: propsLimpia.value?.posiciones?.pos_1?.valor ?? null,
                    minutos_mano_obra: nuevoMin,
                    tarifa_colaborador_id: nuevaTarifa
                },
                propsValue: propsLimpia.value
            });
        }
    }

    const termSucio = estado.diccionario.find((d) =>
        (d.id === 1607 && /🧡/.test(d.termino || '')) ||
        (LOWER(d.categoria) === 'definicion' && limpiarTextoOficial(d.termino || '').toLowerCase() === 'barra y mix' && /🧡/.test(d.termino || ''))
    );
    const termLimpioExistente = estado.diccionario.find((d) =>
        (!termSucio || d.id !== termSucio.id) &&
        LOWER(d.categoria) === 'definicion' &&
        String(d.termino || '').trim().toLowerCase() === 'barra y mix'
    );

    if (termSucio) {
        acciones.push({
            tabla: 'bunker_diccionario',
            terminoSucioId: termSucio.id,
            terminoSucioTexto: termSucio.termino,
            terminoLimpioExistenteId: termLimpioExistente ? termLimpioExistente.id : null,
            modo: termLimpioExistente ? 'REAPUNTAR_Y_ELIMINAR_DUPLICADO' : 'RENOMBRAR_IN_PLACE',
            nuevoTermino: 'Barra y mix'
        });
    }

    for (const cat of estado.catalogo) {
        if (cat.sku_nodo !== SKU_CON_EMOJI) continue;
        const pubLimpio = limpiarTextoOficial(cat.nombre_publico);
        const nomLimpio = limpiarTextoOficial(cat.nomenclatura_bunker);
        if (pubLimpio !== cat.nombre_publico || nomLimpio !== cat.nomenclatura_bunker) {
            acciones.push({
                tabla: 'nodos_articulos_catalogo',
                id: cat.id,
                sku_nodo: cat.sku_nodo,
                antes: {
                    nombre_publico: cat.nombre_publico,
                    nomenclatura_bunker: cat.nomenclatura_bunker,
                    modo_precio_combo: cat.modo_precio_combo,
                    margen_lamda_pct: cat.margen_lamda_pct,
                    precio_base_nodo_final: cat.precio_base_nodo_final
                },
                despues: {
                    nombre_publico: pubLimpio,
                    nomenclatura_bunker: nomLimpio,
                    modo_precio_combo: cat.modo_precio_combo,
                    margen_lamda_pct: cat.margen_lamda_pct,
                    precio_base_nodo_final: cat.precio_base_nodo_final
                }
            });
        }
    }

    for (const art of estado.articulos) {
        const nomLimpio = limpiarTextoOficial(art.nombre);
        if (nomLimpio !== art.nombre) {
            acciones.push({
                tabla: 'articulos',
                numero: art.numero,
                antes: art.nombre,
                despues: nomLimpio
            });
        }
    }

    return acciones;
}

function LOWER(s) {
    return String(s || '').trim().toLowerCase();
}

async function aplicarPlan(client, acciones) {
    for (const act of acciones) {
        if (act.tabla === 'bunker_articulos') {
            await client.query(`
                UPDATE public.bunker_articulos
                SET descripcion_generada = $2,
                    propiedades_dinamicas = $3::jsonb,
                    minutos_mano_obra = $4,
                    tarifa_colaborador_id = $5,
                    updated_at = NOW()
                WHERE articulo_id = $1
            `, [
                act.articulo_id,
                act.despues.descripcion_generada,
                JSON.stringify(act.propsValue || {}),
                act.despues.minutos_mano_obra,
                act.despues.tarifa_colaborador_id
            ]);
        } else if (act.tabla === 'bunker_diccionario') {
            if (act.modo === 'REAPUNTAR_Y_ELIMINAR_DUPLICADO' && act.terminoLimpioExistenteId) {
                // Eliminar primero las relaciones que chocarían con unq_bunker_relacion_atributo_id_categoria
                await client.query(`
                    DELETE FROM public.bunker_relacion_atributo_principal old_rel
                    USING public.bunker_relacion_atributo_principal clean_rel
                    WHERE old_rel.termino_id = $1
                      AND clean_rel.termino_id = $2
                      AND old_rel.familia_id = clean_rel.familia_id
                      AND old_rel.articulo_principal_id = clean_rel.articulo_principal_id
                      AND LOWER(old_rel.categoria) = LOWER(clean_rel.categoria)
                `, [act.terminoSucioId, act.terminoLimpioExistenteId]);

                await client.query(`
                    UPDATE public.bunker_relacion_atributo_principal
                    SET termino_id = $2,
                        termino_texto = $3
                    WHERE termino_id = $1
                `, [act.terminoSucioId, act.terminoLimpioExistenteId, act.nuevoTermino]);

                await client.query(`
                    DELETE FROM public.bunker_diccionario
                    WHERE id = $1
                `, [act.terminoSucioId]);
            } else {
                await client.query(`
                    UPDATE public.bunker_diccionario
                    SET termino = $2
                    WHERE id = $1
                `, [act.terminoSucioId, act.nuevoTermino]);

                await client.query(`
                    UPDATE public.bunker_relacion_atributo_principal
                    SET termino_texto = $2
                    WHERE termino_id = $1
                `, [act.terminoSucioId, act.nuevoTermino]);
            }
        } else if (act.tabla === 'nodos_articulos_catalogo') {
            await client.query(`
                UPDATE public.nodos_articulos_catalogo
                SET nombre_publico = $2,
                    nomenclatura_bunker = $3,
                    updated_at = NOW()
                WHERE id = $1
            `, [act.id, act.despues.nombre_publico, act.despues.nomenclatura_bunker]);
        } else if (act.tabla === 'articulos') {
            await client.query(`
                UPDATE public.articulos
                SET nombre = $2
                WHERE numero = $1
            `, [act.numero, act.despues]);
        }
    }
}

async function main() {
    const args = process.argv.slice(2);
    const aplicar = args.includes('--aplicar');
    const confirmar = args.includes('--confirmar');

    if (aplicar && !confirmar) {
        console.error('❌ Para ejecutar escrituras debes pasar --aplicar --confirmar explícitamente.');
        process.exit(1);
    }

    const client = await db.connect();
    try {
        const dbInfo = await client.query('SELECT current_database() AS db_name');
        const dbName = dbInfo.rows[0]?.db_name;
        console.log(`🔎 Base conectada: ${dbName} | Modo: ${aplicar ? 'APLICAR (transaccional)' : 'DRY-RUN (100% solo lectura)'}`);

        const estadoAntes = await auditarEstadoActual(client);
        const plan = construirPlan(estadoAntes);

        console.log('\n📋 Estado actual auditado:');
        console.log(JSON.stringify({
            bunker: estadoAntes.bunker.map((b) => ({
                articulo_id: b.articulo_id,
                descripcion_generada: b.descripcion_generada,
                pos_1_valor: b.propiedades_dinamicas?.posiciones?.pos_1?.valor ?? null,
                minutos_mano_obra: b.minutos_mano_obra,
                tarifa_colaborador_id: b.tarifa_colaborador_id
            })),
            diccionario: estadoAntes.diccionario,
            catalogo: estadoAntes.catalogo,
            ofertas_agape: estadoAntes.ofertas.filter((o) => o.slug === 'agape')
        }, null, 2));

        console.log(`\n🛠️ Acciones planificadas (${plan.length}):`);
        console.log(JSON.stringify(plan, null, 2));

        if (!aplicar) {
            console.log('\n✅ DRY-RUN completado sin escrituras.');
            return;
        }

        if (plan.length === 0) {
            console.log('\n✅ Nada para sanear: ambos combos ya se encuentran saneados (idempotente).');
            return;
        }

        await client.query('BEGIN');
        await aplicarPlan(client, plan);
        const estadoDespues = await auditarEstadoActual(client);
        await client.query('COMMIT');

        console.log('\n✅ Saneamiento aplicado con COMMIT exitoso. Estado posterior:');
        console.log(JSON.stringify({
            bunker: estadoDespues.bunker.map((b) => ({
                articulo_id: b.articulo_id,
                descripcion_generada: b.descripcion_generada,
                pos_1_valor: b.propiedades_dinamicas?.posiciones?.pos_1?.valor ?? null,
                minutos_mano_obra: b.minutos_mano_obra,
                tarifa_colaborador_id: b.tarifa_colaborador_id
            })),
            diccionario: estadoDespues.diccionario,
            catalogo: estadoDespues.catalogo,
            ofertas_agape: estadoDespues.ofertas.filter((o) => o.slug === 'agape')
        }, null, 2));
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ Error en saneamiento:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await db.end().catch(() => {});
    }
}

main();
