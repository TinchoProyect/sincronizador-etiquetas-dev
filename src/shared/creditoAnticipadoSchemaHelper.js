'use strict';

/**
 * Helper idempotente de esquema PostgreSQL para Doble Candado Adaptativo,
 * Estado PENDIENTE_LIBERACION y Carril de Pago Anticipado aislado del FIFO.
 *
 * Se ejecuta una vez por proceso/pool (cacheada) usando DDL IF NOT EXISTS.
 */

const _esquemaAsegurado = new WeakSet();
const _promesasEnCurso = new WeakMap();

async function asegurarEsquemaCreditoAnticipado(db) {
    if (!db) return false;
    // Si es un pg.Client de transacción puntual no usamos WeakSet global por si hubo ROLLBACK previo;
    // solo cacheamos sobre pools o ejecutamos seguro con IF NOT EXISTS.
    const esPool = typeof db.connect === 'function' && typeof db.totalCount === 'number';
    if (esPool && _esquemaAsegurado.has(db)) return true;
    if (esPool && _promesasEnCurso.has(db)) return _promesasEnCurso.get(db);

    const ejecutar = async () => {
        await db.query(`
            ALTER TABLE public.bunker_clientes
                ADD COLUMN IF NOT EXISTS limite_credito_manual NUMERIC(14,2),
                ADD COLUMN IF NOT EXISTS excepcion_corte_credito BOOLEAN NOT NULL DEFAULT false,
                ADD COLUMN IF NOT EXISTS motivo_excepcion_credito TEXT;
        `);

        await db.query(`
            ALTER TABLE public.presupuestos
                ADD COLUMN IF NOT EXISTS modalidad_cobro VARCHAR(30) NOT NULL DEFAULT 'CUENTA_CORRIENTE',
                ADD COLUMN IF NOT EXISTS estado_liberacion_credito VARCHAR(30),
                ADD COLUMN IF NOT EXISTS liberacion_credito_meta JSONB;
        `);

        await db.query(`
            CREATE TABLE IF NOT EXISTS public.presupuestos_cobros_anticipados (
                id SERIAL PRIMARY KEY,
                presupuesto_id INTEGER NOT NULL REFERENCES public.presupuestos(id) ON DELETE CASCADE,
                bunker_cliente_id INTEGER NOT NULL REFERENCES public.bunker_clientes(id),
                movimiento_bancario_id INTEGER NOT NULL REFERENCES public.fin_movimientos_bancarios(id),
                monto_aplicado NUMERIC(14,2) NOT NULL CHECK (monto_aplicado > 0),
                estado VARCHAR(20) NOT NULL DEFAULT 'APLICADO',
                observaciones TEXT,
                responsable VARCHAR(120),
                creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);

        await db.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS uq_presu_cobro_ant_mov_activo
                ON public.presupuestos_cobros_anticipados (movimiento_bancario_id)
                WHERE estado = 'APLICADO';
        `);

        await db.query(`
            CREATE INDEX IF NOT EXISTS idx_presu_cobro_ant_presupuesto
                ON public.presupuestos_cobros_anticipados (presupuesto_id)
                WHERE estado = 'APLICADO';
        `);

        await db.query(`
            CREATE INDEX IF NOT EXISTS idx_presu_cobro_ant_cliente
                ON public.presupuestos_cobros_anticipados (bunker_cliente_id)
                WHERE estado = 'APLICADO';
        `);

        await db.query(`
            CREATE INDEX IF NOT EXISTS idx_presupuestos_estado_lib_pend
                ON public.presupuestos (estado_liberacion_credito)
                WHERE estado_liberacion_credito = 'PENDIENTE_LIBERACION';
        `);

        if (esPool) {
            _esquemaAsegurado.add(db);
        }
        return true;
    };

    if (esPool) {
        const p = ejecutar().finally(() => _promesasEnCurso.delete(db));
        _promesasEnCurso.set(db, p);
        return p;
    }
    return ejecutar();
}

module.exports = {
    asegurarEsquemaCreditoAnticipado
};
