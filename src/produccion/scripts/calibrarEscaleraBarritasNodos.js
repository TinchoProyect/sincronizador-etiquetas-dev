#!/usr/bin/env node
'use strict';

/**
 * Calibración Única e Idempotente de la Escalera Comercial de Barritas Flor (50g)
 * -------------------------------------------------------------------------------
 * Aplica por única vez (controlado mediante `migraciones_puntuales_aplicadas` en
 * `public.nodos_configuracion_canal`) los márgenes objetivo LAMDA aprobados:
 *   - BF24X50 (Caja 24 x 50g): 57% -> Base LAMDA ~$38.845 c/IVA ($1.619/u)
 *   - BF5X50  (Pack  5 x 50g): 75% -> Base LAMDA ~$8.749  c/IVA ($1.750/u)
 *   - BF3X50  (Pack  3 x 50g): 80% -> Base LAMDA ~$6.094  c/IVA ($2.031/u)
 *
 * Recalcula también el combo padre `[CMBBAYMIX750]` vía
 * `nodosGobernanzaEscalableService.cambiarEstadoActivoCatalogoNodo` y preserva
 * intacto el margen propio (`margen_gestor_pct`) de cada dueño de tienda.
 *
 * Al quedar sellada en `migraciones_puntuales_aplicadas`, futuras ejecuciones
 * no pisan ajustes manuales posteriores del operador (salvo `--force`).
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const db = require('../config/database');
const nodosBarrialesService = require('../services/nodosBarrialesService');
const nodosGobernanzaEscalableService = require('../services/nodosGobernanzaEscalableService');

const MIGRACION_KEY = 'escalera_barritas_flor_v1_20270101';
const ESCALERA_OBJETIVO = Object.freeze([
    { sku: 'BF24X50', margen_lamda_pct: 57 },
    { sku: 'BF5X50', margen_lamda_pct: 75 },
    { sku: 'BF3X50', margen_lamda_pct: 80 }
]);

async function calibrarEscaleraBarritasNodos(opciones = {}) {
    const logActivo = opciones.log !== false;
    const force = Boolean(opciones.force);

    await nodosBarrialesService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });

    // Asegurar columna de sello único (fast-path read-only evita locks innecesarios)
    const colCheck = await db.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'nodos_configuracion_canal'
           AND column_name = 'migraciones_puntuales_aplicadas'
         LIMIT 1`
    );
    if (colCheck.rowCount === 0) {
        await db.query(
            `ALTER TABLE public.nodos_configuracion_canal
             ADD COLUMN IF NOT EXISTS migraciones_puntuales_aplicadas JSONB NOT NULL DEFAULT '{}'::jsonb`
        );
    }

    // Garantizar fila base id = 1 en nodos_configuracion_canal
    await db.query(
        `INSERT INTO public.nodos_configuracion_canal (
            id, cuenta_bancaria_id, banco_recaudador, alias_recaudador, cbu_recaudador, titular_recaudador
        )
        SELECT
            1, NULL, 'Banco Galicia', 'LAMDA.SER.MARTIN', '0070373230004007844141', 'Martín Ignacio Serrano'
        WHERE NOT EXISTS (
            SELECT 1 FROM public.nodos_configuracion_canal WHERE id = 1
        )`
    );

    const checkRes = await db.query(
        `SELECT migraciones_puntuales_aplicadas ->> $1 AS aplicada_at
         FROM public.nodos_configuracion_canal
         WHERE id = 1`,
        [MIGRACION_KEY]
    );
    const aplicadaAt = checkRes.rows[0]?.aplicada_at || null;

    if (aplicadaAt && !force) {
        if (logActivo) {
            console.log(`ℹ️ [CALIBRACION-BARRITAS] Ya aplicada previamente (${aplicadaAt}). Sin cambios.`);
        }
        return {
            ok: true,
            ya_aplicada: true,
            migracion_key: MIGRACION_KEY,
            aplicada_at: aplicadaAt
        };
    }

    // Limpiar overrides puntuales residuales sobre los 3 SKUs (sin tocar margen_gestor_pct)
    const skus = ESCALERA_OBJETIVO.map(i => i.sku);
    const limRes = await db.query(
        `UPDATE public.nodos_ofertas_gestor nog
         SET margen_lamda_override_pct = NULL,
             updated_at = NOW()
         FROM public.nodos_articulos_catalogo nac
         WHERE nac.id = nog.articulo_catalogo_id
           AND UPPER(BTRIM(nac.sku_nodo)) = ANY($1::text[])
           AND nog.margen_lamda_override_pct IS NOT NULL`,
        [skus]
    );
    if (logActivo && limRes.rowCount > 0) {
        console.log(`ℹ️ [CALIBRACION-BARRITAS] Limpiados ${limRes.rowCount} override(s) residuales en barritas.`);
    }

    const resultados = [];
    for (const item of ESCALERA_OBJETIVO) {
        const catRes = await db.query(
            `SELECT id, sku_nodo, activo
             FROM public.nodos_articulos_catalogo
             WHERE UPPER(BTRIM(sku_nodo)) = $1
             LIMIT 1`,
            [item.sku]
        );
        if (catRes.rowCount === 0) {
            if (logActivo) {
                console.warn(`⚠️ [CALIBRACION-BARRITAS] SKU ${item.sku} no encontrado en nodos_articulos_catalogo.`);
            }
            resultados.push({ sku: item.sku, encontrado: false });
            continue;
        }
        const row = catRes.rows[0];
        const upd = await nodosGobernanzaEscalableService.cambiarEstadoActivoCatalogoNodo(row.id, {
            margen_lamda_pct: item.margen_lamda_pct
        });
        resultados.push({
            sku: item.sku,
            encontrado: true,
            catalogo_id: Number(row.id),
            margen_lamda_pct: Number(upd.margen_lamda_pct),
            precio_base_nodo_final: Number(upd.precio_base_nodo_final),
            tiendas_actualizadas: Number(upd.tiendas_actualizadas || 0)
        });
        if (logActivo) {
            console.log(`✅ [CALIBRACION-BARRITAS] ${item.sku}: margen ${upd.margen_lamda_pct}% -> Base $${upd.precio_base_nodo_final} (${upd.tiendas_actualizadas || 0} oferta(s) actualizadas).`);
        }
    }

    await db.query(
        `UPDATE public.nodos_configuracion_canal
         SET migraciones_puntuales_aplicadas = COALESCE(migraciones_puntuales_aplicadas, '{}'::jsonb) || jsonb_build_object($1::text, to_jsonb(NOW()::text)),
             updated_at = NOW()
         WHERE id = 1`,
        [MIGRACION_KEY]
    );

    return {
        ok: true,
        ya_aplicada: false,
        migracion_key: MIGRACION_KEY,
        overrides_limpiados: limRes.rowCount || 0,
        articulos: resultados
    };
}

if (require.main === module) {
    const force = process.argv.includes('--force');
    calibrarEscaleraBarritasNodos({ log: true, force })
        .then((res) => {
            console.log(JSON.stringify(res, null, 2));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ [CALIBRACION-BARRITAS] Error:', err);
            process.exit(1);
        });
}

module.exports = {
    MIGRACION_KEY,
    ESCALERA_OBJETIVO,
    calibrarEscaleraBarritasNodos
};
