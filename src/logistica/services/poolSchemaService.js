'use strict';

const fs = require('fs');
const path = require('path');

let _esquemaAsegurado = false;
let _promesaEsquema = null;

/**
 * Ejecuta de forma idempotente la migración 36_pool_mayorista_b2b.sql
 * garantizando tablas, CHECK constraints, triggers e índices al arrancar :3005.
 * @param {import('pg').Pool | import('pg').Client} dbPool
 */
async function asegurarEsquemaPoolMayorista(dbPool, opts = {}) {
    if (_esquemaAsegurado && !opts.force) return { ok: true, cached: true };
    if (_promesaEsquema && !opts.force) return _promesaEsquema;

    _promesaEsquema = (async () => {
        const migs = [
            '36_pool_mayorista_b2b.sql',
            '37_pool_mayorista_fase2.sql',
            '38_pool_mayorista_v2_cartelera.sql'
        ];
        for (const mig of migs) {
            const sqlPath = path.resolve(__dirname, '../../../migrations', mig);
            if (fs.existsSync(sqlPath)) {
                const sql = await fs.promises.readFile(sqlPath, 'utf8');
                await dbPool.query(sql);
            }
        }
        _esquemaAsegurado = true;
        return { ok: true, cached: false };
    })().catch((err) => {
        _promesaEsquema = null;
        throw err;
    });

    return _promesaEsquema;
}

module.exports = {
    asegurarEsquemaPoolMayorista
};
