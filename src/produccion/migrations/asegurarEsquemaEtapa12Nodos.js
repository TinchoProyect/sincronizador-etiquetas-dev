'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 12 — MODO PRUEBA (SANDBOX) EN NODOS
 * ============================================================================
 * - Agrega `modo_prueba`, `modo_prueba_activado_at`, `modo_prueba_activado_por` en `nodos_maestro`.
 * - Agrega `es_simulacion` (+ índices parciales) sobre las 11 tablas transaccionales de Nodos.
 * - Prepara `telefono_verificado_at` en `nodos_vecinos` y `simulacion_cotizacion_json` en propuestas.
 * - Actualiza `chk_npv_reserva_stock_estado` ('SIMULADA') y particiona `unq_nodo_ventana_canasto` por `es_simulacion`.
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths).
 */

async function esquemaEtapa12YaAplicado(client) {
    const res = await client.query(
        `SELECT
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro' AND column_name = 'modo_prueba'
            ) AS col_nm_modo_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_pedidos_vecinos' AND column_name = 'es_simulacion'
            ) AS col_npv_sim_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_lotes_estacion' AND column_name = 'es_simulacion'
            ) AS col_nle_sim_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = 'telefono_verificado_at'
            ) AS col_nv_verif_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_propuestas_fracciones' AND column_name = 'simulacion_cotizacion_json'
            ) AS col_npf_sim_json_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_propuestas_combos' AND column_name = 'simulacion_cotizacion_json'
            ) AS col_npc_sim_json_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_tienda_visitantes' AND column_name = 'es_simulacion'
            ) AS col_ntv_sim_ok,
            EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'chk_npv_reserva_stock_estado'
                  AND pg_get_constraintdef(oid) ILIKE '%SIMULADA%'
            ) AS chk_simulada_ok,
            EXISTS (
                SELECT 1 FROM pg_indexes
                WHERE schemaname = 'public'
                  AND tablename = 'nodos_lotes_estacion'
                  AND indexname = 'unq_nodo_ventana_canasto'
                  AND indexdef ILIKE '%es_simulacion%'
            ) AS idx_canasto_sim_ok,
            (to_regclass('public.idx_nodos_pedidos_vecinos_sim') IS NOT NULL
             AND to_regclass('public.idx_nodos_tienda_visitantes_sim') IS NOT NULL) AS idx_parciales_ok`
    );
    const r = res.rows[0] || {};
    return Boolean(
        r.col_nm_modo_ok
        && r.col_npv_sim_ok
        && r.col_nle_sim_ok
        && r.col_nv_verif_ok
        && r.col_npf_sim_json_ok
        && r.col_npc_sim_json_ok
        && r.col_ntv_sim_ok
        && r.chk_simulada_ok
        && r.idx_canasto_sim_ok
        && r.idx_parciales_ok
    );
}

async function ejecutarMigracionEsquemaEtapa12Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_maestro
            ADD COLUMN IF NOT EXISTS modo_prueba BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS modo_prueba_activado_at TIMESTAMPTZ NULL,
            ADD COLUMN IF NOT EXISTS modo_prueba_activado_por VARCHAR(120) NULL;

        ALTER TABLE public.nodos_pedidos_vecinos
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_lotes_estacion
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_liquidaciones_lote
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_movimientos_cta_cte
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_vecinos
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS telefono_verificado_at TIMESTAMPTZ NULL;

        ALTER TABLE public.nodos_vecinos_movimientos_cc
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_propuestas_fracciones
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS simulacion_cotizacion_json JSONB NULL;

        ALTER TABLE public.nodos_propuestas_combos
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS simulacion_cotizacion_json JSONB NULL;

        ALTER TABLE public.nodos_tienda_eventos
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_tienda_carritos_activos
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;

        ALTER TABLE public.nodos_tienda_visitantes
            ADD COLUMN IF NOT EXISTS es_simulacion BOOLEAN NOT NULL DEFAULT false;
    `);

    await client.query(`
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'chk_npv_reserva_stock_estado'
                  AND pg_get_constraintdef(oid) ILIKE '%SIMULADA%'
            ) THEN
                ALTER TABLE public.nodos_pedidos_vecinos DROP CONSTRAINT IF EXISTS chk_npv_reserva_stock_estado;
                ALTER TABLE public.nodos_pedidos_vecinos
                    ADD CONSTRAINT chk_npv_reserva_stock_estado
                    CHECK (reserva_stock_estado IN ('NINGUNA', 'ACTIVA', 'CONFIRMADA', 'LIBERADA', 'EXPIRADA', 'SIMULADA'));
            END IF;

            IF NOT EXISTS (
                SELECT 1 FROM pg_indexes
                WHERE schemaname = 'public'
                  AND tablename = 'nodos_lotes_estacion'
                  AND indexname = 'unq_nodo_ventana_canasto'
                  AND indexdef ILIKE '%es_simulacion%'
            ) THEN
                ALTER TABLE public.nodos_lotes_estacion DROP CONSTRAINT IF EXISTS unq_nodo_ventana_canasto;
                DROP INDEX IF EXISTS public.unq_nodo_ventana_canasto;
                CREATE UNIQUE INDEX IF NOT EXISTS unq_nodo_ventana_canasto
                    ON public.nodos_lotes_estacion (nodo_id, fecha_entrega_label, es_simulacion);
            END IF;
        END $$;
    `);

    await client.query(`
        CREATE INDEX IF NOT EXISTS idx_nodos_pedidos_vecinos_sim
            ON public.nodos_pedidos_vecinos (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_lotes_estacion_sim
            ON public.nodos_lotes_estacion (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_liquidaciones_lote_sim
            ON public.nodos_liquidaciones_lote (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_movimientos_cta_cte_sim
            ON public.nodos_movimientos_cta_cte (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_sim
            ON public.nodos_vecinos (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_vecinos_mov_cc_sim
            ON public.nodos_vecinos_movimientos_cc (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_prop_fracc_sim
            ON public.nodos_propuestas_fracciones (nodo_solicitante_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_prop_combos_sim
            ON public.nodos_propuestas_combos (nodo_solicitante_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_sim
            ON public.nodos_tienda_eventos (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_carritos_sim
            ON public.nodos_tienda_carritos_activos (nodo_id, id) WHERE es_simulacion = true;
        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_visitantes_sim
            ON public.nodos_tienda_visitantes (ultimo_nodo_id, id) WHERE es_simulacion = true;
    `);
}

async function asegurarEsquemaEtapa12Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa12YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA12-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa12Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA12-NODOS] Esquema Modo Prueba (Sandbox) aplicado.');
        return { fast_path: false, aplico_ddl: true };
    } catch (err) {
        if (ownsClient) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownsClient) client.release();
    }
}

if (require.main === module) {
    require('dotenv').config();
    asegurarEsquemaEtapa12Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 12:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 12:', err);
            process.exit(1);
        });
}

module.exports = {
    esquemaEtapa12YaAplicado,
    ejecutarMigracionEsquemaEtapa12Nodos,
    asegurarEsquemaEtapa12Nodos
};
