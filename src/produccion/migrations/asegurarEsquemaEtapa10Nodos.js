'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 10 — TELEMETRÍA IDENTIFICADA Y CARRITOS POR NODO
 * ============================================================================
 * - Incorpora `telefonos_internos_prueba` (JSONB) en `nodos_configuracion_canal`.
 * - Incorpora `rol_trafico` en `nodos_tienda_visitantes` y `nodos_tienda_eventos`.
 * - Crea `public.nodos_tienda_carritos_activos` con clave UNIQUE `(visitor_id, nodo_id)`
 *   para que los carritos entre nodos jamás se pisen entre sí.
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths HTTP).
 */

const INDICES_ETAPA10 = [
    'idx_nodos_visitantes_tel_norm',
    'idx_nodos_eventos_nodo_rol_created',
    'unq_nodos_carritos_activos_vis_nodo',
    'idx_nodos_carritos_activos_nodo_estado_upd',
    'idx_nodos_carritos_activos_tel_norm'
];

async function esquemaEtapa10YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (to_regclass('public.nodos_tienda_carritos_activos') IS NOT NULL) AS tabla_carritos_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_configuracion_canal'
                  AND column_name = 'telefonos_internos_prueba'
            ) AS col_tel_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_tienda_visitantes'
                  AND column_name = 'rol_trafico'
            ) AS col_vis_rol_ok,
            EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'nodos_tienda_eventos'
                  AND column_name = 'rol_trafico'
            ) AS col_ev_rol_ok,
            (
                SELECT COUNT(*)::int
                FROM pg_indexes
                WHERE schemaname = 'public'
                  AND indexname = ANY($1::text[])
            ) AS indices_ok`,
        [INDICES_ETAPA10]
    );
    const r = res.rows[0] || {};
    return Boolean(
        r.tabla_carritos_ok &&
        r.col_tel_ok &&
        r.col_vis_rol_ok &&
        r.col_ev_rol_ok &&
        Number(r.indices_ok || 0) === INDICES_ETAPA10.length
    );
}

async function ejecutarMigracionEsquemaEtapa10Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_configuracion_canal
            ADD COLUMN IF NOT EXISTS telefonos_internos_prueba JSONB NOT NULL DEFAULT '[]'::jsonb;
    `);

    await client.query(`
        ALTER TABLE public.nodos_tienda_visitantes
            ADD COLUMN IF NOT EXISTS rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE';

        UPDATE public.nodos_tienda_visitantes
        SET rol_trafico = CASE WHEN es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END
        WHERE rol_trafico = 'CLIENTE'
          AND es_admin_gestor = true;

        CREATE INDEX IF NOT EXISTS idx_nodos_visitantes_tel_norm
            ON public.nodos_tienda_visitantes (telefono_normalizado)
            WHERE telefono_normalizado IS NOT NULL;
    `);

    await client.query(`
        ALTER TABLE public.nodos_tienda_eventos
            ADD COLUMN IF NOT EXISTS rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE';

        UPDATE public.nodos_tienda_eventos
        SET rol_trafico = CASE
            WHEN es_ia_bot THEN 'BOT'
            WHEN es_admin_gestor THEN 'NODO_GESTOR'
            ELSE 'CLIENTE'
        END
        WHERE rol_trafico = 'CLIENTE'
          AND (es_admin_gestor = true OR es_ia_bot = true);

        CREATE INDEX IF NOT EXISTS idx_nodos_eventos_nodo_rol_created
            ON public.nodos_tienda_eventos (nodo_id, rol_trafico, created_at DESC);
    `);

    await client.query(`
        CREATE TABLE IF NOT EXISTS public.nodos_tienda_carritos_activos (
            id BIGSERIAL PRIMARY KEY,
            visitor_id VARCHAR(80) NOT NULL,
            nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
            vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
            vecino_nombre VARCHAR(160),
            vecino_telefono VARCHAR(60),
            telefono_normalizado VARCHAR(40),
            rol_trafico VARCHAR(24) NOT NULL DEFAULT 'CLIENTE',
            es_admin_gestor BOOLEAN NOT NULL DEFAULT false,
            estado VARCHAR(24) NOT NULL DEFAULT 'EN_TIENDA',
            unidades INTEGER NOT NULL DEFAULT 0,
            subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
            items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            ultimo_paso_checkout VARCHAR(120),
            origen_trafico VARCHAR(64) DEFAULT 'Directo',
            dispositivo_modo VARCHAR(32) DEFAULT 'Celular',
            sistema_operativo VARCHAR(64) DEFAULT 'Otro',
            pedido_id_convertido INTEGER REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE SET NULL,
            abierto_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            actualizado_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT unq_nodos_carritos_activos_vis_nodo UNIQUE (visitor_id, nodo_id),
            CONSTRAINT chk_nodos_carritos_estado CHECK (estado IN ('EN_TIENDA', 'ABANDONADO', 'CONVERTIDO', 'VACIADO')),
            CONSTRAINT chk_nodos_carritos_rol CHECK (rol_trafico IN ('CLIENTE', 'NODO_GESTOR', 'LAMDA_SUPERADMIN', 'BOT'))
        );

        CREATE INDEX IF NOT EXISTS idx_nodos_carritos_activos_nodo_estado_upd
            ON public.nodos_tienda_carritos_activos (nodo_id, estado, actualizado_at DESC);

        CREATE INDEX IF NOT EXISTS idx_nodos_carritos_activos_tel_norm
            ON public.nodos_tienda_carritos_activos (telefono_normalizado)
            WHERE telefono_normalizado IS NOT NULL;
    `);

    await client.query(`
        INSERT INTO public.nodos_tienda_carritos_activos (
            visitor_id, nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
            rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json,
            origen_trafico, dispositivo_modo, sistema_operativo, abierto_at, actualizado_at
        )
        SELECT
            v.visitor_id,
            v.carrito_actual_nodo_id,
            v.vecino_id,
            v.vecino_nombre,
            v.vecino_telefono,
            v.telefono_normalizado,
            COALESCE(NULLIF(v.rol_trafico, ''), CASE WHEN v.es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END),
            COALESCE(v.es_admin_gestor, false),
            CASE
                WHEN EXTRACT(EPOCH FROM (NOW() - COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW()))) >= 600
                THEN 'ABANDONADO'
                ELSE 'EN_TIENDA'
            END,
            v.carrito_actual_unidades,
            COALESCE(v.carrito_actual_subtotal, 0),
            COALESCE(v.carrito_actual_json, '[]'::jsonb),
            COALESCE(v.ultimo_origen_trafico, 'Directo'),
            COALESCE(v.dispositivo_modo, 'Celular'),
            COALESCE(v.sistema_operativo, 'Otro'),
            COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW()),
            COALESCE(v.carrito_actualizado_at, v.ultima_visita_at, NOW())
        FROM public.nodos_tienda_visitantes v
        WHERE v.carrito_actual_nodo_id IS NOT NULL
          AND COALESCE(v.carrito_actual_unidades, 0) > 0
          AND EXISTS (SELECT 1 FROM public.nodos_maestro nm WHERE nm.id = v.carrito_actual_nodo_id)
        ON CONFLICT (visitor_id, nodo_id) DO NOTHING;
    `);
}

async function asegurarEsquemaEtapa10Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa10YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA10-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa10Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA10-NODOS] Esquema de telemetría identificada y carritos por nodo aplicado.');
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
    asegurarEsquemaEtapa10Nodos(null, { log: true })
        .then((r) => {
            console.log('Resultado Etapa 10:', JSON.stringify(r));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Error aplicando Etapa 10:', err);
            process.exit(1);
        });
}

module.exports = {
    INDICES_ETAPA10,
    esquemaEtapa10YaAplicado,
    ejecutarMigracionEsquemaEtapa10Nodos,
    asegurarEsquemaEtapa10Nodos
};
