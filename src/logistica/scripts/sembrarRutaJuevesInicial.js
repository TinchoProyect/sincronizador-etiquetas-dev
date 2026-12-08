'use strict';

/**
 * Seed Idempotente — Ruta Inaugural "Ruta del Jueves" (Gran La Plata)
 * --------------------------------------------------------------------
 * Uso en Laboratorio:
 *   $env:LAMDA_MODO_LABORATORIO="true"; $env:DB_NAME="etiquetas_pruebas"; $env:DB_PASSWORD="taKionga"
 *   node src/logistica/scripts/sembrarRutaJuevesInicial.js
 *
 * Notas:
 * - Crea o actualiza la Ruta Maestra `RUTA_JUEVES_LP` (Jueves = día 4, cierre Miércoles 10:00 hs,
 *   franja "Jueves de 09:00 a 16:00 hs", tarifa $0) y su zona base `ZONA_JUEVES_BASE`.
 * - No vincula ningún nodo todavía para mantener 0 impacto colateral hasta Fase 3 / Fase 5.
 */

const path = require('path');
try {
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
} catch (_) {}

const { pool } = require('../config/database');
const RutasMaestrasModel = require('../models/rutasMaestrasModel');
const GeoPoligonoHelper = require('../../shared/geoPoligonoHelper');

const CODIGO_RUTA_JUEVES = 'RUTA_JUEVES_LP';
const CODIGO_ZONA_JUEVES = 'ZONA_JUEVES_BASE';

// Recorrido base: Depósito 19 y 40 -> Ensenada -> Berisso -> Regreso por Av. 72 -> 19 y 40
const WAYPOINTS_RUTA_JUEVES = [
    { lat: -34.918594, lng: -57.971787 }, // Depósito 19 y 40
    { lat: -34.894200, lng: -57.951500 }, // Diag. 74 / Acceso Ensenada
    { lat: -34.864500, lng: -57.909500 }, // Ensenada Centro
    { lat: -34.874200, lng: -57.884200 }, // Berisso Centro
    { lat: -34.913500, lng: -57.899500 }, // Av. 122 / Conexión Circunvalación
    { lat: -34.941500, lng: -57.921000 }, // Av. 72 y Av. 7
    { lat: -34.948500, lng: -57.937000 }, // Av. 72 y Av. 19
    { lat: -34.918594, lng: -57.971787 }  // Regreso Depósito 19 y 40
];

async function sembrarRutaJuevesInicial() {
    await RutasMaestrasModel.asegurarEsquema();

    const pbRes = await pool.query(
        `SELECT id FROM public.puntos_base WHERE activo = true ORDER BY id ASC LIMIT 1`
    );
    const puntoBaseSalidaId = pbRes.rows[0] ? pbRes.rows[0].id : null;

    const existenteRes = await pool.query(
        `SELECT id FROM public.logistica_rutas_maestras WHERE codigo = $1 LIMIT 1`,
        [CODIGO_RUTA_JUEVES]
    );

    const payloadRuta = {
        codigo: CODIGO_RUTA_JUEVES,
        nombre: 'Ruta del Jueves — Ensenada / Berisso / Av. 72',
        descripcion: 'Salida Depósito 19 y 40 → Ensenada → Berisso → regreso por Circunvalación / Av. 72 → 19 y 40.',
        color: '#0ea5e9',
        dia_semana_entrega: 4, // Convención 0..6: 4 = Jueves
        franja_horaria_entrega: 'Jueves de 09:00 a 16:00 hs',
        cierre_dia_semana: 3, // Convención 0..6: 3 = Miércoles
        cierre_hora: '10:00',
        punto_base_salida_id: puntoBaseSalidaId,
        tarifa_neta_default: 0,
        envio_gratis_desde_default: 0,
        activo: true
    };

    const ruta = existenteRes.rows[0]
        ? await RutasMaestrasModel.actualizarRuta(existenteRes.rows[0].id, payloadRuta)
        : await RutasMaestrasModel.crearRuta(payloadRuta);

    const zonaExistente = (ruta.zonas || []).find(z => z.codigo === CODIGO_ZONA_JUEVES);
    const poligonoInicial = GeoPoligonoHelper.generarPoligonoBufferDeCamino(WAYPOINTS_RUTA_JUEVES, 900);

    const zona = await RutasMaestrasModel.guardarZona(ruta.id, {
        codigo: CODIGO_ZONA_JUEVES,
        nombre: 'Corredor 19 y 40 · Ensenada · Berisso · Av. 72',
        waypoints_json: WAYPOINTS_RUTA_JUEVES,
        ancho_metros: 900,
        poligono_json: zonaExistente && Array.isArray(zonaExistente.poligono_json) && zonaExistente.poligono_json.length >= 3
            ? zonaExistente.poligono_json
            : poligonoInicial,
        codigos_postales: ['1900', '1923', '1925'],
        tarifa_neta_override: null,
        envio_gratis_desde_override: null,
        orden: 1,
        activo: true
    }, zonaExistente ? zonaExistente.id : null);

    return {
        ruta_id: ruta.id,
        ruta_codigo: ruta.codigo,
        zona_id: zona.id,
        zona_codigo: zona.codigo,
        vertices: Array.isArray(zona.poligono_json) ? zona.poligono_json.length : 0,
        punto_base_salida_id: puntoBaseSalidaId
    };
}

if (require.main === module) {
    sembrarRutaJuevesInicial()
        .then(res => {
            console.log('✅ [SEED-RUTA-JUEVES] Resultado:', JSON.stringify(res));
            return pool.end();
        })
        .catch(async err => {
            console.error('❌ [SEED-RUTA-JUEVES] Error:', err);
            await pool.end().catch(() => {});
            process.exit(1);
        });
}

module.exports = { sembrarRutaJuevesInicial, CODIGO_RUTA_JUEVES, CODIGO_ZONA_JUEVES, WAYPOINTS_RUTA_JUEVES };
