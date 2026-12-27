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
        const ola1Check = await dbPool.query(
            `SELECT to_regclass('public.pool_flete_tramos') AS t`
        ).catch(() => ({ rows: [{ t: null }] }));
        const yaTieneOla1 = Boolean(ola1Check?.rows?.[0]?.t);

        const migs = yaTieneOla1
            ? [
                '45_pool_mayorista_ola1.sql',
                '46_pool_pase_calle_alta_diferida.sql',
                '47_pool_compulsa_transporte_ola2.sql',
                '48_pool_productor_ux_ensayo_ola3.sql',
                '49_pool_acceso_estable_espejo.sql',
                '50_pool_ola4_camara_dos_bolsillos_mapa_compulsa.sql',
                '51_pool_ola5_corredores_radar_transportes.sql',
                '52_pool_ola6_cierre_integral_y_arca_delegado.sql'
            ]
            : [
                '36_pool_mayorista_b2b.sql',
                '37_pool_mayorista_fase2.sql',
                '38_pool_mayorista_v2_cartelera.sql',
                '39_pool_modo_proximamente_interes.sql',
                '40_pool_interes_comentario.sql',
                '45_pool_mayorista_ola1.sql',
                '46_pool_pase_calle_alta_diferida.sql',
                '47_pool_compulsa_transporte_ola2.sql',
                '48_pool_productor_ux_ensayo_ola3.sql',
                '49_pool_acceso_estable_espejo.sql',
                '50_pool_ola4_camara_dos_bolsillos_mapa_compulsa.sql',
                '51_pool_ola5_corredores_radar_transportes.sql',
                '52_pool_ola6_cierre_integral_y_arca_delegado.sql'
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
