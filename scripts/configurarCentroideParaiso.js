#!/usr/bin/env node
'use strict';

require('dotenv').config();
const { Pool } = require('pg');

const LAT_PARAISO = -35.0021028;
const LNG_PARAISO = -58.0059058;

async function main() {
    const dbName = process.env.DB_NAME || 'etiquetas_pruebas';
    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'taKionga',
        database: dbName
    });

    try {
        const res = await pool.query(
            `UPDATE public.nodos_maestro
             SET latitud = $1,
                 longitud = $2,
                 updated_at = NOW()
             WHERE LOWER(slug) = 'paraiso' OR id = 1
             RETURNING id, slug, nombre_marca, barrio_zona, direccion_retiro, latitud, longitud;`,
            [LAT_PARAISO, LNG_PARAISO]
        );

        if (res.rows.length === 0) {
            throw new Error(`No se encontró el nodo Paraíso (id=1 / slug='paraiso') en ${dbName}.`);
        }

        console.log(`✅ [CENTROIDE-PARAISO] DB=${dbName} actualizada:`, JSON.stringify(res.rows[0]));
        console.log(`🗺️ Google Maps: https://www.google.com/maps?q=${LAT_PARAISO},${LNG_PARAISO}`);
    } finally {
        await pool.end();
    }
}

main().catch((err) => {
    console.error('❌ [CENTROIDE-PARAISO] Error:', err.message);
    process.exit(1);
});
