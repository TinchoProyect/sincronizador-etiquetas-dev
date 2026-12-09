'use strict';

require('dotenv').config();
const assert = require('assert');
const { Pool } = require('pg');

const GW_URL = 'http://127.0.0.1:3005';
const PROD_URL = 'http://127.0.0.1:3002';

function distanciaMetros(lat1, lng1, lat2, lng2) {
    const toRad = (v) => (Number(v) * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function run() {
    const pool = new Pool({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 5432),
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'taKionga',
        database: 'etiquetas_pruebas'
    });

    console.log('1) Validando geocodificación La Plata vía Gateway :3005 (host público Marca Blanca)...');
    const queries = [
        '39 667',
        '39 667 entre 8 y 9',
        'Calle 39 667, Gran La Plata, Buenos Aires',
        'Calle 39 667, La Plata'
    ];
    for (const q of queries) {
        const res = await fetch(
            `${GW_URL}/api/produccion/nodos/tienda/pulpha/geocodificar?q=${encodeURIComponent(q)}`,
            { headers: { 'X-Forwarded-Host': 'tienda.lamdaser.com' } }
        );
        const data = await res.json();
        assert.strictEqual(res.status, 200, `Expected 200 for "${q}", got ${res.status}`);
        assert.strictEqual(data.ok, true, `Expected ok=true for "${q}"`);
        assert(Array.isArray(data.resultados) && data.resultados.length >= 1, `No results for "${q}"`);
        const first = data.resultados[0];
        const dist = distanciaMetros(-34.9077479, -57.9624413, Number(first.lat), Number(first.lng));
        assert(dist < 150, `Expected <150m from 39 667 for "${q}", got ${Math.round(dist)}m (${first.display_name})`);
        for (const item of data.resultados) {
            const distCentro = distanciaMetros(-34.9214, -57.9545, Number(item.lat), Number(item.lng));
            assert(distCentro <= 35000, `Out-of-region result leaked for "${q}": ${item.display_name}`);
        }
        assert(!/\blamda\b/i.test(JSON.stringify(data)), `Prohibited brand token leaked in geocodificar response for "${q}"`);
        console.log(`   ✅ "${q}" -> ${first.display_name} (${Math.round(dist)} m)`);
    }

    console.log('2) Validando /tienda/pulpha/geocodificar-inverso vía Gateway :3005 (host público)...');
    const resInv = await fetch(
        `${GW_URL}/api/produccion/nodos/tienda/pulpha/geocodificar-inverso?lat=-34.9876101&lng=-57.9725806`,
        { headers: { 'X-Forwarded-Host': 'tienda.lamdaser.com' } }
    );
    const dataInv = await resInv.json();
    assert.strictEqual(resInv.status, 200, `Expected 200 on geocodificar-inverso, got ${resInv.status}`);
    assert.strictEqual(dataInv.ok, true);
    assert(dataInv.resumen_corto && dataInv.resumen_corto.length >= 5, 'Expected non-empty resumen_corto');
    assert(/80|Los Hornos/i.test(`${dataInv.resumen_corto} ${dataInv.display_name}`), `Unexpected reverse address: ${dataInv.resumen_corto}`);
    assert(!/\blamda\b/i.test(JSON.stringify(dataInv)), 'Prohibited brand token leaked in geocodificar-inverso');
    console.log(`   ✅ Inverso (-34.9876101, -57.9725806) -> "${dataInv.resumen_corto}"`);

    console.log('3) Validando GET /api/logistica/rutas/geocodificar-ar...');
    const resLogGeo = await fetch(`${GW_URL}/api/logistica/rutas/geocodificar-ar?q=${encodeURIComponent('39 667')}&partido=La%20Plata`);
    const dataLogGeo = await resLogGeo.json();
    assert.strictEqual(resLogGeo.status, 200);
    assert.strictEqual(dataLogGeo.success, true);
    assert(Array.isArray(dataLogGeo.resultados) && dataLogGeo.resultados.length >= 1);
    console.log(`   ✅ Logística geocoder -> ${dataLogGeo.resultados[0].display_name}`);

    console.log('4) Validando PUT ubicación NL-* (PC + Móvil) con propagación atómica y restauración...');
    const pedPick = (await pool.query(
        `SELECT id, codigo_pedido, vecino_id, domicilio_vecino_id, latitud, longitud, gps_origen, domicilio_calle, domicilio_altura, domicilio_referencia, direccion_entrega
         FROM public.nodos_pedidos_vecinos
         WHERE domicilio_vecino_id IS NOT NULL
         ORDER BY id DESC LIMIT 1`
    )).rows[0];
    assert(pedPick, 'Se requiere al menos un pedido NL con domicilio_vecino_id en etiquetas_pruebas');

    const epOrig = (await pool.query(
        `SELECT id, calle, altura, referencias_domicilio, localidad_nombre, cotizacion_snapshot_json
         FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`,
        [pedPick.id]
    )).rows[0];
    const nvdOrig = (await pool.query(
        `SELECT id, calle, altura, referencia, localidad, latitud, longitud, gps_origen
         FROM public.nodos_vecinos_domicilios WHERE id = $1`,
        [pedPick.domicilio_vecino_id]
    )).rows[0];
    const nvOrig = (await pool.query(
        `SELECT id, latitud, longitud, gps_origen, gps_verificado_gestor, domicilio_calle, domicilio_altura, domicilio_referencia, entrecalles_referencia, direccion_calle, localidad_habitual, domicilios_guardados
         FROM public.nodos_vecinos WHERE id = $1`,
        [pedPick.vecino_id]
    )).rows[0];

    const tokenMovil = Buffer.from(`2:${Date.now()}`).toString('base64');

    try {
        // 4a. Rechazo sin coordenada válida
        const resBad = await fetch(`${GW_URL}/api/logistica/rutas/nodo-local/${pedPick.id}/ubicacion`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ latitud: 0, longitud: 0 })
        });
        assert.strictEqual(resBad.status, 400);

        // 4b. PC PUT con actualizar_libreta_vecino = true
        const resPc = await fetch(`${GW_URL}/api/logistica/rutas/nodo-local/${pedPick.id}/ubicacion`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                latitud: -34.9077479,
                longitud: -57.9624413,
                gps_origen: 'LOGISTICA_MANUAL',
                actualizar_libreta_vecino: true
            })
        });
        const dataPc = await resPc.json();
        assert.strictEqual(resPc.status, 200, `PC PUT error: ${JSON.stringify(dataPc)}`);
        assert.strictEqual(dataPc.success, true);
        assert.strictEqual(Number(dataPc.parada.latitud), -34.9077479);
        assert.strictEqual(Number(dataPc.parada.longitud), -57.9624413);

        const npvAfterPc = (await pool.query(`SELECT latitud, longitud, gps_origen FROM public.nodos_pedidos_vecinos WHERE id = $1`, [pedPick.id])).rows[0];
        assert.strictEqual(Number(npvAfterPc.latitud), -34.9077479);
        assert.strictEqual(npvAfterPc.gps_origen, 'LOGISTICA_MANUAL');

        if (epOrig) {
            const epAfterPc = (await pool.query(`SELECT cotizacion_snapshot_json FROM public.nodos_pedidos_envios_postales WHERE pedido_id = $1`, [pedPick.id])).rows[0];
            assert.strictEqual(Number(epAfterPc.cotizacion_snapshot_json.latitud), -34.9077479);
            assert.strictEqual(Number(epAfterPc.cotizacion_snapshot_json.longitud), -57.9624413);
        }

        const nvdAfterPc = (await pool.query(`SELECT latitud, longitud, gps_origen FROM public.nodos_vecinos_domicilios WHERE id = $1`, [pedPick.domicilio_vecino_id])).rows[0];
        assert.strictEqual(Number(nvdAfterPc.latitud), -34.9077479);
        assert.strictEqual(nvdAfterPc.gps_origen, 'LOGISTICA_MANUAL');

        const nvAfterPc = (await pool.query(`SELECT latitud, longitud, gps_origen, gps_verificado_gestor, domicilios_guardados FROM public.nodos_vecinos WHERE id = $1`, [pedPick.vecino_id])).rows[0];
        assert.strictEqual(Number(nvAfterPc.latitud), -34.9077479);
        assert.strictEqual(nvAfterPc.gps_verificado_gestor, true);
        const matchJson = (nvAfterPc.domicilios_guardados || []).find(d => Number(d.domicilio_vecino_id) === Number(pedPick.domicilio_vecino_id));
        if (matchJson) {
            assert.strictEqual(Number(matchJson.latitud), -34.9077479);
            assert.strictEqual(matchJson.gps_origen, 'LOGISTICA_MANUAL');
        }
        console.log(`   ✅ PC PUT propagó a las 4 tablas para ${pedPick.codigo_pedido} (NL-${pedPick.id})`);

        // 4c. Móvil PUT con actualizar_libreta_vecino = false y CHOFER_GPS
        const resMob = await fetch(`${GW_URL}/api/logistica/movil/rutas/nodo-local/NL-${pedPick.id}/ubicacion`, {
            method: 'PUT',
            headers: {
                'Authorization': `Bearer ${tokenMovil}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                latitud: -34.9081111,
                longitud: -57.9632222,
                gps_origen: 'CHOFER_GPS',
                actualizar_libreta_vecino: false
            })
        });
        const dataMob = await resMob.json();
        assert.strictEqual(resMob.status, 200, `Mob PUT error: ${JSON.stringify(dataMob)}`);
        assert.strictEqual(Number(dataMob.parada.latitud), -34.9081111);

        // Libreta NO debe haber cambiado al usar actualizar_libreta_vecino = false
        const nvdAfterMob = (await pool.query(`SELECT latitud, gps_origen FROM public.nodos_vecinos_domicilios WHERE id = $1`, [pedPick.domicilio_vecino_id])).rows[0];
        assert.strictEqual(Number(nvdAfterMob.latitud), -34.9077479);
        console.log(`   ✅ Móvil PUT actualizó pedido con CHOFER_GPS manteniendo libreta intacta cuando actualizar_libreta_vecino=false`);
    } finally {
        // Restaurar estado original en etiquetas_pruebas
        await pool.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET latitud = $1, longitud = $2, gps_origen = $3, domicilio_calle = $4, domicilio_altura = $5,
                 domicilio_referencia = $6, direccion_entrega = $7, updated_at = NOW()
             WHERE id = $8`,
            [pedPick.latitud, pedPick.longitud, pedPick.gps_origen, pedPick.domicilio_calle, pedPick.domicilio_altura,
             pedPick.domicilio_referencia, pedPick.direccion_entrega, pedPick.id]
        );
        if (epOrig) {
            await pool.query(
                `UPDATE public.nodos_pedidos_envios_postales
                 SET cotizacion_snapshot_json = $1::jsonb, calle = $2, altura = $3, referencias_domicilio = $4, localidad_nombre = $5, updated_at = NOW()
                 WHERE id = $6`,
                [JSON.stringify(epOrig.cotizacion_snapshot_json || {}), epOrig.calle, epOrig.altura, epOrig.referencias_domicilio, epOrig.localidad_nombre, epOrig.id]
            );
        }
        if (nvdOrig) {
            await pool.query(
                `UPDATE public.nodos_vecinos_domicilios
                 SET latitud = $1, longitud = $2, gps_origen = $3, calle = $4, altura = $5, referencia = $6, localidad = $7, updated_at = NOW()
                 WHERE id = $8`,
                [nvdOrig.latitud, nvdOrig.longitud, nvdOrig.gps_origen, nvdOrig.calle, nvdOrig.altura, nvdOrig.referencia, nvdOrig.localidad, nvdOrig.id]
            );
        }
        if (nvOrig) {
            await pool.query(
                `UPDATE public.nodos_vecinos
                 SET latitud = $1, longitud = $2, gps_origen = $3, gps_verificado_gestor = $4,
                     domicilio_calle = $5, domicilio_altura = $6, domicilio_referencia = $7, entrecalles_referencia = $8,
                     direccion_calle = $9, localidad_habitual = $10, domicilios_guardados = $11::jsonb, updated_at = NOW()
                 WHERE id = $12`,
                [nvOrig.latitud, nvOrig.longitud, nvOrig.gps_origen, nvOrig.gps_verificado_gestor,
                 nvOrig.domicilio_calle, nvOrig.domicilio_altura, nvOrig.domicilio_referencia, nvOrig.entrecalles_referencia,
                 nvOrig.direccion_calle, nvOrig.localidad_habitual, JSON.stringify(nvOrig.domicilios_guardados || []), nvOrig.id]
            );
        }
        await pool.end();
        console.log('   🧹 Snapshot de prueba restaurado limpiamente en etiquetas_pruebas.');
    }

    console.log('\n🎉 SUITE E2E COMPLETADA: 100% PASS');
}

run().catch((err) => {
    console.error('❌ E2E FALLÓ:', err);
    process.exit(1);
});
