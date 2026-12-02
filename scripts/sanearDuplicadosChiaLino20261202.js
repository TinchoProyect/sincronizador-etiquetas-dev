#!/usr/bin/env node
/**
 * Saneamiento puntual y transaccional de duplicados Chía Gris x 1 kg y Lino x 1 kg (2026-12-02)
 * ---------------------------------------------------------------------------------------------
 * Modos:
 *   --dry-run (por defecto): audita y simula todo dentro de una transacción con ROLLBACK al final.
 *   --aplicar              : ejecuta y confirma COMMIT (por defecto sobre etiquetas_pruebas).
 *   --db=<nombre>          : base de destino (default: process.env.DB_NAME || 'etiquetas_pruebas').
 *   --confirmar-produccion-saneamiento : candado obligatorio si --db=etiquetas con --aplicar.
 */

require('dotenv').config();
const { Pool } = require('pg');
const BunkerService = require('../src/logistica/services/bunkerService');

const SKUS_A_PURGAR = ['EMB-LDOBCN', 'SCHx1', 'EMB-9EH27N'];
const SKU_CHIA_CONSERVAR = 'EMB-JYS9SJ';
const SKU_LINO_CONSERVAR = 'SLX1';
const SKU_LINO_ORIGEN_MARGENES = 'EMB-9EH27N';

function parseArgs(argv) {
    const aplicar = argv.includes('--aplicar');
    const dryRun = argv.includes('--dry-run') || !aplicar;
    const confirmarProd = argv.includes('--confirmar-produccion-saneamiento');
    const dbArg = argv.find(a => a.startsWith('--db='));
    const targetDb = dbArg ? dbArg.slice(5).trim() : (process.env.DB_NAME || 'etiquetas_pruebas');
    return { aplicar, dryRun, confirmarProd, targetDb };
}

async function main() {
    const { aplicar, dryRun, confirmarProd, targetDb } = parseArgs(process.argv.slice(2));

    if (targetDb === 'etiquetas' && aplicar && !confirmarProd) {
        console.error('❌ BLOQUEO DE SEGURIDAD: Para aplicar sobre Producción (`etiquetas`) se exige --confirmar-produccion-saneamiento.');
        process.exit(1);
    }

    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '1234',
        database: targetDb
    });

    console.log('==================================================================');
    console.log(`🧹 SANEAMIENTO PUNTUAL CHÍA GRIS & LINO x 1KG (${dryRun ? 'DRY-RUN / ROLLBACK' : 'APLICAR / COMMIT'})`);
    console.log(`   Base objetivo: ${targetDb}`);
    console.log('==================================================================');

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // 1. Re-auditar en vivo los SKUs a purgar (por si hubo actividad concurrente)
        const estadoAuditoria = [];
        for (const sku of SKUS_A_PURGAR) {
            const aud = await BunkerService.auditarDependenciasBaja(client, sku);
            estadoAuditoria.push({ sku, aud });
            if (!aud.existe) {
                console.log(`ℹ️  [${sku}] Ya no existe en bunker_articulos (se omite purga).`);
                continue;
            }
            if (!aud.puede_eliminar) {
                throw new Error(`ABORTADO por seguridad: [${sku}] adquirió actividad operativa real -> ${aud.resumen_bloqueo}`);
            }
            console.log(`✅ [${sku}] Verificado en vivo: 0 stock, 0 presupuestos, 0 facturas, 0 carros, 0 movs (${aud.descartables.length} tipos técnicos limpiables).`);
        }

        // 2. Verificar integridad de EMB-JYS9SJ (Chía Gris x 1 kg)
        const resChia = await client.query(
            `SELECT ba.articulo_id, ba.descripcion_generada, COALESCE(src.stock_consolidado, 0)::numeric AS stock
             FROM public.bunker_articulos ba
             LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
             WHERE UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM($1))
             LIMIT 1`,
            [SKU_CHIA_CONSERVAR]
        );
        if (resChia.rows.length === 0) {
            throw new Error(`No se encontró [${SKU_CHIA_CONSERVAR}] en bunker_articulos.`);
        }
        console.log(`🛡️  [${SKU_CHIA_CONSERVAR}] Conservado intacto: ${resChia.rows[0].descripcion_generada} (Stock=${Number(resChia.rows[0].stock)})`);

        // 3. Consolidar SLX1 (Lino x 1 kg — Opción 1)
        const resLino = await client.query(
            `SELECT * FROM public.bunker_articulos WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1)) LIMIT 1`,
            [SKU_LINO_CONSERVAR]
        );
        if (resLino.rows.length === 0) {
            throw new Error(`No se encontró [${SKU_LINO_CONSERVAR}] en bunker_articulos.`);
        }
        const slx1 = resLino.rows[0];

        const resPedLino = await client.query(
            `SELECT COUNT(*)::int AS cnt
             FROM public.nodos_pedidos_items
             WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1))
                OR articulo_catalogo_id IN (SELECT id FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1)))`,
            [SKU_LINO_CONSERVAR]
        );
        if (Number(resPedLino.rows[0]?.cnt || 0) > 0) {
            throw new Error(`ABORTADO: [${SKU_LINO_CONSERVAR}] ya posee pedidos vecinales en nodos_pedidos_items.`);
        }

        const resFuenteLino = await client.query(
            `SELECT rubro, sub_rubro, mantener_utilidad, porcentaje_iva, costo_base
             FROM public.bunker_articulos
             WHERE UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($1))
             LIMIT 1`,
            [SKU_LINO_ORIGEN_MARGENES]
        );
        const fuenteLino = resFuenteLino.rows[0] || {
            rubro: 'SEMILLAS',
            sub_rubro: 'LINO',
            mantener_utilidad: true,
            porcentaje_iva: 10.5,
            costo_base: 2805.45
        };

        // Limpiar metadatos de Nodos en propiedades_dinamicas de SLX1 y alinear rubro/sub_rubro/mantener_utilidad
        let propsSlx1 = slx1.propiedades_dinamicas || {};
        if (typeof propsSlx1 === 'string') {
            try { propsSlx1 = JSON.parse(propsSlx1); } catch (_) { propsSlx1 = {}; }
        }
        delete propsSlx1.canal_nodos_barriales;
        delete propsSlx1.sku_nodo;
        delete propsSlx1.compartido_mayorista;
        delete propsSlx1.listas_mayoristas_compartidas;
        delete propsSlx1.presentacion_etiqueta_nodo;

        await client.query(
            `UPDATE public.bunker_articulos
             SET rubro = $2,
                 sub_rubro = $3,
                 mantener_utilidad = $4,
                 minutos_mano_obra = COALESCE(minutos_mano_obra, 5),
                 tarifa_colaborador_id = COALESCE(tarifa_colaborador_id, 1),
                 propiedades_dinamicas = $5::jsonb,
                 updated_at = NOW()
             WHERE articulo_id = $1`,
            [
                SKU_LINO_CONSERVAR,
                fuenteLino.rubro || 'SEMILLAS',
                fuenteLino.sub_rubro || 'LINO',
                fuenteLino.mantener_utilidad !== false,
                JSON.stringify(propsSlx1)
            ]
        );

        // Copiar márgenes y listas mayoristas desde EMB-9EH27N hacia SLX1 (si EMB-9EH27N sigue presente)
        if (resFuenteLino.rows.length > 0) {
            const resListasMay = await client.query(
                `SELECT la.*, lp.canal_comercial
                 FROM public.bunker_lista_articulos la
                 JOIN public.bunker_listas_precios lp ON lp.id = la.lista_id
                 WHERE UPPER(BTRIM(la.articulo_numero)) = UPPER(BTRIM($1))
                   AND COALESCE(lp.canal_comercial, 'MAYORISTA') = 'MAYORISTA'`,
                [SKU_LINO_ORIGEN_MARGENES]
            );
            for (const la of resListasMay.rows) {
                await client.query(
                    `INSERT INTO public.bunker_lista_articulos (
                        lista_id, articulo_numero, margen_ganancia, costo_base_sobrescrito,
                        costo_tiempo, mano_obra_activa, minutos_mano_obra, tarifa_colaborador_id,
                        iva, precio_final, modo_calculo, modo_iva, es_patron, fuente_costo_default,
                        disponible, en_suspenso, motivo_suspenso, suspenso_desde, updated_at
                     ) VALUES (
                        $1, $2, $3, NULL,
                        $4, $5, 5, 1,
                        $6, $7, $8, $9, $10, $11,
                        $12, false, NULL, NULL, NOW()
                     )
                     ON CONFLICT (lista_id, articulo_numero) DO UPDATE SET
                        margen_ganancia = EXCLUDED.margen_ganancia,
                        costo_base_sobrescrito = NULL,
                        costo_tiempo = EXCLUDED.costo_tiempo,
                        mano_obra_activa = EXCLUDED.mano_obra_activa,
                        minutos_mano_obra = COALESCE(public.bunker_lista_articulos.minutos_mano_obra, EXCLUDED.minutos_mano_obra),
                        tarifa_colaborador_id = COALESCE(public.bunker_lista_articulos.tarifa_colaborador_id, EXCLUDED.tarifa_colaborador_id),
                        iva = EXCLUDED.iva,
                        precio_final = EXCLUDED.precio_final,
                        modo_calculo = EXCLUDED.modo_calculo,
                        modo_iva = EXCLUDED.modo_iva,
                        disponible = EXCLUDED.disponible,
                        en_suspenso = false,
                        motivo_suspenso = NULL,
                        suspenso_desde = NULL,
                        updated_at = NOW()`,
                    [
                        la.lista_id,
                        SKU_LINO_CONSERVAR,
                        la.margen_ganancia,
                        la.costo_tiempo || 583.3333,
                        la.mano_obra_activa !== false,
                        la.iva,
                        la.precio_final,
                        la.modo_calculo || 'AUTOMATIC',
                        la.modo_iva || 'COMPLETO',
                        Boolean(la.es_patron),
                        la.fuente_costo_default || null,
                        la.disponible === true
                    ]
                );

                await client.query(
                    `INSERT INTO public.bunker_margenes (articulo_id, lista_id, margen_porcentaje)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (articulo_id, lista_id) DO UPDATE SET margen_porcentaje = EXCLUDED.margen_porcentaje`,
                    [SKU_LINO_CONSERVAR, la.lista_id, Number(la.margen_ganancia || 0)]
                );
            }
            console.log(`📋 [${SKU_LINO_CONSERVAR}] Copiadas ${resListasMay.rows.length} listas mayoristas desde [${SKU_LINO_ORIGEN_MARGENES}].`);
        }

        // Deshabilitar Lista 8 (Canal NODOS) en SLX1 y quitar de catálogo/ofertas de Nodos
        const resListasNodos = await client.query(
            `SELECT id FROM public.bunker_listas_precios WHERE COALESCE(canal_comercial, 'MAYORISTA') = 'NODOS'`
        );
        for (const ln of resListasNodos.rows) {
            await client.query(
                `UPDATE public.bunker_lista_articulos
                 SET disponible = false,
                     margen_ganancia = 0,
                     en_suspenso = false,
                     motivo_suspenso = NULL,
                     suspenso_desde = NULL,
                     updated_at = NOW()
                 WHERE lista_id = $1 AND UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($2))`,
                [ln.id, SKU_LINO_CONSERVAR]
            );
            await client.query(
                `UPDATE public.bunker_margenes
                 SET margen_porcentaje = 0
                 WHERE lista_id = $1 AND UPPER(BTRIM(articulo_id)) = UPPER(BTRIM($2))`,
                [ln.id, SKU_LINO_CONSERVAR]
            );
        }

        await client.query(
            `DELETE FROM public.nodos_ofertas_gestor
             WHERE articulo_catalogo_id IN (
                 SELECT id FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1))
             )`,
            [SKU_LINO_CONSERVAR]
        );
        const delCatSlx1 = await client.query(
            `DELETE FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1))`,
            [SKU_LINO_CONSERVAR]
        );
        console.log(`🔌 [${SKU_LINO_CONSERVAR}] Lista 8 (Nodos) deshabilitada y eliminadas ${delCatSlx1.rowCount} fila(s) de catálogo Nodos.`);

        // Auditar y garantizar receta de SLX1 (puente SLX5, MP 81 Semilla de Lino 1kg + Envase 178 Bolsa 20 x 30, fase_produccion = 'interna')
        const resRecSlx1 = await client.query(
            `SELECT id, articulo_sugerido_numero FROM public.recetas WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1)) ORDER BY id ASC LIMIT 1`,
            [SKU_LINO_CONSERVAR]
        );
        if (resRecSlx1.rows.length > 0) {
            const recId = resRecSlx1.rows[0].id;
            await client.query(
                `UPDATE public.recetas SET articulo_sugerido_numero = 'SLX5' WHERE id = $1`,
                [recId]
            );
            const resIngRec = await client.query(
                `SELECT id, ingrediente_id, nombre_ingrediente, unidad_medida, cantidad, fase_produccion
                 FROM public.receta_ingredientes
                 WHERE receta_id = $1
                 ORDER BY id ASC`,
                [recId]
            );
            const tieneLino81 = resIngRec.rows.some(r => Number(r.ingrediente_id) === 81);
            const tieneBolsa178 = resIngRec.rows.some(r => Number(r.ingrediente_id) === 178);
            if (!tieneLino81 || !tieneBolsa178) {
                await client.query(`DELETE FROM public.receta_ingredientes WHERE receta_id = $1`, [recId]);
                await client.query(
                    `INSERT INTO public.receta_ingredientes (receta_id, nombre_ingrediente, unidad_medida, cantidad, ingrediente_id, fase_produccion)
                     VALUES ($1, 'Semilla de Lino', 'Kilo', 1.000000, 81, 'interna'),
                            ($1, 'Bolsa 20 x 30', 'Unidades', 1.000000, 178, 'interna')`,
                    [recId]
                );
                console.log(`🥣 [${SKU_LINO_CONSERVAR}] Receta #${recId} corregida a Semilla de Lino (1kg) + Bolsa 20 x 30 (1u).`);
            } else {
                await client.query(
                    `UPDATE public.receta_ingredientes SET fase_produccion = 'interna' WHERE receta_id = $1 AND fase_produccion <> 'interna'`,
                    [recId]
                );
                console.log(`🥣 [${SKU_LINO_CONSERVAR}] Receta #${recId} verificada: puente SLX5, Lino (81) + Bolsa 20 x 30 (178), fase=interna.`);
            }
        }

        // 4. Purgar atómicamente EMB-LDOBCN, SCHx1 y EMB-9EH27N
        for (const sku of SKUS_A_PURGAR) {
            const est = estadoAuditoria.find(x => x.sku === sku);
            if (!est || !est.aud.existe) continue;
            const resDel = await BunkerService.eliminarArticuloTransaccional(null, sku, client);
            if (!resDel || !resDel.eliminado) {
                throw new Error(`Fallo al purgar [${sku}].`);
            }
            console.log(`🗑️  [${sku}] Purgado limpiamente (${(resDel.purgado || []).map(p => `${p.tabla}:${p.cantidad}`).join(', ')}).`);
        }

        // 5. Post-verificación dentro de la transacción: 0 duplicados y 0 huérfanos
        const postChia = await client.query(
            `SELECT ba.articulo_id, COALESCE(src.stock_consolidado, 0)::numeric AS stock
             FROM public.bunker_articulos ba
             LEFT JOIN public.stock_real_consolidado src ON UPPER(BTRIM(src.articulo_numero)) = UPPER(BTRIM(ba.articulo_id))
             WHERE LOWER(BTRIM(ba.descripcion_generada)) = 'sem chia gris x 1kg'`
        );
        const postLino = await client.query(
            `SELECT ba.articulo_id, ba.rubro, ba.sub_rubro
             FROM public.bunker_articulos ba
             WHERE LOWER(BTRIM(ba.descripcion_generada)) = 'sem lino x 1kg'`
        );
        if (postChia.rows.length !== 1 || postChia.rows[0].articulo_id !== SKU_CHIA_CONSERVAR) {
            throw new Error(`Post-check Chía falló: ${JSON.stringify(postChia.rows)}`);
        }
        if (postLino.rows.length !== 1 || postLino.rows[0].articulo_id !== SKU_LINO_CONSERVAR) {
            throw new Error(`Post-check Lino falló: ${JSON.stringify(postLino.rows)}`);
        }

        const checksHuerfanos = [
            { tabla: 'bunker_articulos', col: 'articulo_id' },
            { tabla: 'articulos', col: 'numero' },
            { tabla: 'stock_real_consolidado', col: 'articulo_numero' },
            { tabla: 'recetas', col: 'articulo_numero' },
            { tabla: 'bunker_lista_articulos', col: 'articulo_numero' },
            { tabla: 'bunker_margenes', col: 'articulo_id' },
            { tabla: 'nodos_articulos_catalogo', col: 'sku_nodo' }
        ];
        for (const ch of checksHuerfanos) {
            const rOrph = await client.query(
                `SELECT COUNT(*)::int AS cnt FROM public.${ch.tabla} WHERE UPPER(BTRIM(${ch.col})) = ANY($1::text[])`,
                [SKUS_A_PURGAR.map(s => s.toUpperCase())]
            );
            if (Number(rOrph.rows[0]?.cnt || 0) > 0) {
                throw new Error(`Huérfanos detectados en ${ch.tabla} tras purga: ${rOrph.rows[0].cnt}`);
            }
        }

        if (dryRun) {
            await client.query('ROLLBACK');
            console.log('\n🧪 [DRY-RUN] Simulación completa validada con 0 huérfanos. Transacción revertida (ROLLBACK) sin modificar datos.');
        } else {
            await client.query('COMMIT');
            console.log(`\n✅ [APLICADO] Saneamiento confirmado en '${targetDb}' con 0 duplicados y 0 huérfanos.`);
        }
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        console.error('❌ Error en saneamiento:', err.message);
        process.exitCode = 1;
    } finally {
        client.release();
        await pool.end();
    }
}

main();
