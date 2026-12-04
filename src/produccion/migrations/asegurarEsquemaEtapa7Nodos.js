'use strict';

/**
 * ============================================================================
 * MIGRACIÓN Y BOOTSTRAP ETAPA 7 — STANDBY CORTE CICLO, EDICIÓN, DOMICILIO 1:1
 * ============================================================================
 * - Incorpora en `public.nodos_maestro`: `permitir_transferencia`.
 * - Incorpora en `public.nodos_vecinos` y `public.nodos_pedidos_vecinos`:
 *   las 8 columnas estructuradas de domicilio (`tipo_domicilio`, `domicilio_tipo_otro`,
 *   `domicilio_calle`, `domicilio_altura`, `domicilio_sin_numero`, `domicilio_piso_depto`,
 *   `domicilio_entrecalles`, `domicilio_referencia`).
 * - Incorpora en `public.nodos_pedidos_vecinos`: columnas de cierre operativo,
 *   vencimiento de ciclo, reprogramación, avisos de corte, suspensión, edición y reintegro.
 * - 100% fast-path read-only cuando ya está aplicado (cero DDL en hot paths HTTP).
 */

const COLS_NM_ETAPA7 = ['permitir_transferencia'];
const COLS_NV_ETAPA7 = [
    'tipo_domicilio',
    'domicilio_tipo_otro',
    'domicilio_calle',
    'domicilio_altura',
    'domicilio_sin_numero',
    'domicilio_piso_depto',
    'domicilio_entrecalles',
    'domicilio_referencia'
];
const COLS_NPV_ETAPA7 = [
    ...COLS_NV_ETAPA7,
    'fecha_corte_ciclo_at',
    'fecha_corte_ciclo_label',
    'ciclo_vencido_sin_pago',
    'reprogramado_de_fecha_label',
    'ultimo_aviso_corte_enviado_at',
    'ultimo_aviso_corte_canal',
    'suspendido_at',
    'suspendido_motivo',
    'editado_at',
    'editado_por',
    'reintegro_pendiente_monto'
];
const INDICES_ETAPA7 = ['idx_npv_corte_ciclo_pendiente'];

async function esquemaEtapa7YaAplicado(client) {
    const res = await client.query(
        `SELECT
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_maestro' AND column_name = ANY($1::text[])
            ) AS cols_nm_cnt,
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_vecinos' AND column_name = ANY($2::text[])
            ) AS cols_nv_cnt,
            (
                SELECT COUNT(*)::int FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'nodos_pedidos_vecinos' AND column_name = ANY($3::text[])
            ) AS cols_npv_cnt,
            (
                SELECT COUNT(*)::int FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY($4::text[])
            ) AS indices_cnt`,
        [COLS_NM_ETAPA7, COLS_NV_ETAPA7, COLS_NPV_ETAPA7, INDICES_ETAPA7]
    );
    const r = res.rows[0] || {};
    return Boolean(
        Number(r.cols_nm_cnt || 0) === COLS_NM_ETAPA7.length
        && Number(r.cols_nv_cnt || 0) === COLS_NV_ETAPA7.length
        && Number(r.cols_npv_cnt || 0) === COLS_NPV_ETAPA7.length
        && Number(r.indices_cnt || 0) === INDICES_ETAPA7.length
    );
}

async function ejecutarMigracionEsquemaEtapa7Nodos(client) {
    await client.query(`
        ALTER TABLE public.nodos_maestro
            ADD COLUMN IF NOT EXISTS permitir_transferencia BOOLEAN NOT NULL DEFAULT true;

        ALTER TABLE public.nodos_vecinos
            ADD COLUMN IF NOT EXISTS tipo_domicilio VARCHAR(30),
            ADD COLUMN IF NOT EXISTS domicilio_tipo_otro VARCHAR(80),
            ADD COLUMN IF NOT EXISTS domicilio_calle VARCHAR(160),
            ADD COLUMN IF NOT EXISTS domicilio_altura VARCHAR(30),
            ADD COLUMN IF NOT EXISTS domicilio_sin_numero BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS domicilio_piso_depto VARCHAR(60),
            ADD COLUMN IF NOT EXISTS domicilio_entrecalles VARCHAR(160),
            ADD COLUMN IF NOT EXISTS domicilio_referencia VARCHAR(200);

        ALTER TABLE public.nodos_pedidos_vecinos
            ADD COLUMN IF NOT EXISTS tipo_domicilio VARCHAR(30),
            ADD COLUMN IF NOT EXISTS domicilio_tipo_otro VARCHAR(80),
            ADD COLUMN IF NOT EXISTS domicilio_calle VARCHAR(160),
            ADD COLUMN IF NOT EXISTS domicilio_altura VARCHAR(30),
            ADD COLUMN IF NOT EXISTS domicilio_sin_numero BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS domicilio_piso_depto VARCHAR(60),
            ADD COLUMN IF NOT EXISTS domicilio_entrecalles VARCHAR(160),
            ADD COLUMN IF NOT EXISTS domicilio_referencia VARCHAR(200),
            ADD COLUMN IF NOT EXISTS fecha_corte_ciclo_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS fecha_corte_ciclo_label VARCHAR(120),
            ADD COLUMN IF NOT EXISTS ciclo_vencido_sin_pago BOOLEAN NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS reprogramado_de_fecha_label VARCHAR(120),
            ADD COLUMN IF NOT EXISTS ultimo_aviso_corte_enviado_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS ultimo_aviso_corte_canal VARCHAR(30),
            ADD COLUMN IF NOT EXISTS suspendido_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS suspendido_motivo VARCHAR(300),
            ADD COLUMN IF NOT EXISTS editado_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS editado_por VARCHAR(60),
            ADD COLUMN IF NOT EXISTS reintegro_pendiente_monto NUMERIC(14, 2) NOT NULL DEFAULT 0;

        CREATE INDEX IF NOT EXISTS idx_npv_corte_ciclo_pendiente
            ON public.nodos_pedidos_vecinos (fecha_corte_ciclo_at)
            WHERE COALESCE(ciclo_vencido_sin_pago, false) = false
              AND COALESCE(estado_operativo, '') <> 'ANULADO';
    `);
}

async function asegurarEsquemaEtapa7Nodos(clientOrDb = null, opciones = {}) {
    const db = require('../config/database');
    const log = opciones?.log !== false;
    const ownsClient = !clientOrDb;
    const client = clientOrDb || (await db.connect());
    try {
        const ya = await esquemaEtapa7YaAplicado(client);
        if (ya) {
            if (log) console.log('✅ [ETAPA7-NODOS] Fast-path read-only OK (0 DDL emitidos).');
            return { fast_path: true, aplico_ddl: false };
        }
        if (ownsClient) await client.query('BEGIN');
        await ejecutarMigracionEsquemaEtapa7Nodos(client);
        if (ownsClient) await client.query('COMMIT');
        if (log) console.log('✅ [ETAPA7-NODOS] Columnas de corte ciclo, edición, domicilio 1:1 y permitir_transferencia aplicadas.');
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

module.exports = {
    COLS_NM_ETAPA7,
    COLS_NV_ETAPA7,
    COLS_NPV_ETAPA7,
    INDICES_ETAPA7,
    esquemaEtapa7YaAplicado,
    ejecutarMigracionEsquemaEtapa7Nodos,
    asegurarEsquemaEtapa7Nodos
};
