'use strict';

require('dotenv').config();
const { Pool } = require('pg');

const CONFIG_VENTANA_PARAISO = [
    {
        cierre_dia: 'Martes',
        cierre_hora: '23:59',
        dia_entrega: 'Jueves',
        ventana_retiro: 'Jueves y Viernes',
        mensaje_vecino_custom: 'Tomamos pedidos hasta el martes a última hora · Entregamos entre jueves y viernes',
        excepciones: [
            {
                fecha_entrega_iso: '2026-12-10',
                cierre_iso: '2026-12-09T12:00',
                ventana_retiro: 'Jueves 10 y Viernes 11/12',
                motivo: 'Feriado 8/12 — Cierre extendido al Miércoles 09/12 12:00 hs'
            }
        ]
    }
];

async function configurarEtapa3ParaisoYEnvasadoOrigen(client) {
    // 1. Actualizar configuración comercial real de Paraíso (nodos_maestro.id = 1)
    const perfilPatch = {
        whatsapp_tienda: '5492216702981',
        whatsapp_tienda_display: '+54 9 221 670-2981',
        whatsapp_activo_numero: '5492216702981',
        mostrar_whatsapp_tienda: true,
        updated_at: new Date().toISOString()
    };

    const resParaiso = await client.query(
        `UPDATE public.nodos_maestro
         SET permitir_envio_barrial = true,
             permitir_reparto_propio = true,
             permitir_retiro_nodo = false,
             cargo_envio_barrial = 0.00,
             config_ventanas_corte = $1::jsonb,
             config_perfil_publico = COALESCE(config_perfil_publico, '{}'::jsonb) || $2::jsonb,
             updated_at = NOW()
         WHERE id = 1 AND LOWER(slug) = 'paraiso'
         RETURNING id, slug, permitir_envio_barrial, permitir_reparto_propio, permitir_retiro_nodo,
                   cargo_envio_barrial, config_ventanas_corte, config_perfil_publico`,
        [JSON.stringify(CONFIG_VENTANA_PARAISO), JSON.stringify(perfilPatch)]
    );

    // 2. Blindar artículos ENVASADO_ORIGEN sin receta (ej: FGCX1K) en bunker_articulos y stock_real_consolidado
    const sinRecetaRes = await client.query(`
        SELECT nac.sku_nodo
        FROM public.nodos_articulos_catalogo nac
        WHERE nac.activo = true
          AND COALESCE(nac.modalidad_operativa, 'FRACCIONADO_PLANTA') = 'ENVASADO_ORIGEN'
          AND NOT EXISTS (
              SELECT 1 FROM public.recetas r
              WHERE UPPER(BTRIM(r.articulo_numero)) = UPPER(BTRIM(nac.sku_nodo))
          )
    `);
    const skusSinReceta = sinRecetaRes.rows.map(r => String(r.sku_nodo || '').trim()).filter(Boolean);

    let updatedBunker = 0;
    let updatedStock = 0;
    if (skusSinReceta.length > 0) {
        const upBa = await client.query(
            `UPDATE public.bunker_articulos
             SET no_producido_por_lambda = true
             WHERE UPPER(BTRIM(articulo_id)) = ANY($1::text[])
               AND COALESCE(no_producido_por_lambda, false) = false
             RETURNING articulo_id`,
            [skusSinReceta.map(s => s.toUpperCase())]
        );
        updatedBunker = upBa.rowCount;

        for (const sku of skusSinReceta) {
            const upSrc = await client.query(
                `UPDATE public.stock_real_consolidado
                 SET no_producido_por_lambda = true
                 WHERE UPPER(BTRIM(articulo_numero)) = UPPER(BTRIM($1))
                 RETURNING articulo_numero`,
                [sku]
            );
            if (upSrc.rowCount > 0) {
                updatedStock += upSrc.rowCount;
            } else {
                await client.query(
                    `INSERT INTO public.stock_real_consolidado (articulo_numero, stock_consolidado, no_producido_por_lambda)
                     VALUES ($1, 0, true)
                     ON CONFLICT (articulo_numero) DO UPDATE SET no_producido_por_lambda = true`,
                    [sku]
                );
                updatedStock += 1;
            }
        }
    }

    return {
        paraiso: resParaiso.rows[0] || null,
        skus_envasado_origen_sin_receta: skusSinReceta,
        updated_bunker: updatedBunker,
        updated_stock: updatedStock
    };
}

if (require.main === module) {
    (async () => {
        const dbName = process.env.DB_NAME || 'etiquetas_pruebas';
        const pool = new Pool({
            user: process.env.DB_USER || 'postgres',
            host: process.env.DB_HOST || 'localhost',
            database: dbName,
            password: process.env.DB_PASSWORD || 'taKionga',
            port: Number(process.env.DB_PORT || 5432)
        });
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const res = await configurarEtapa3ParaisoYEnvasadoOrigen(client);
            await client.query('COMMIT');
            console.log(JSON.stringify({ ok: true, db: dbName, ...res }, null, 2));
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('❌ Error:', err);
            process.exitCode = 1;
        } finally {
            client.release();
            await pool.end();
        }
    })();
}

module.exports = { configurarEtapa3ParaisoYEnvasadoOrigen, CONFIG_VENTANA_PARAISO };
