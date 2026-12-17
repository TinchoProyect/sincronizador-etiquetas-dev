/**
 * Script idempotente de saneamiento GPS exclusivo para el domicilio de Diego Ferronato (NB-1007)
 *
 * REGLA ESTRICTA DE NEGOCIO:
 *  - Corrige ÚNICAMENTE las coordenadas contaminadas por el centroide automático de Paraíso
 *    sobre Diagonal 74 2540, La Plata:
 *      - public.nodos_vecinos_domicilios (id = 5) -> latitud, longitud, gps_origen
 *      - public.nodos_vecinos (id = 6) -> latitud, longitud, gps_origen, gps_updated_at
 *      - public.nodos_pedidos_vecinos (codigo_pedido = 'NB-1007') -> latitud, longitud, gps_origen
 *  - JAMÁS modifica estado_operativo, hito_tracking_actual, estado_pago, en_hoja_ruta,
 *    presupuestos, stock ni cuenta corriente (Matías debe cerrar NB-1007 desde su alerta).
 *
 * Uso:
 *   node scripts/sanearGpsDomicilioDiegoNB1007Produccion.js            # --dry-run (default)
 *   node scripts/sanearGpsDomicilioDiegoNB1007Produccion.js --aplicar  # aplica cambios en DB
 */
require('dotenv').config();
const db = require('../src/produccion/config/database');
const nodosService = require('../src/produccion/services/nodosBarrialesService');

// Coordenadas reales verificadas vía geocodificador oficial para "Diagonal 74 2540, La Plata, Buenos Aires"
const COORDS_FALLBACK_AUDITADAS = {
  lat: -34.9347362,
  lng: -57.9536103,
  fuente: 'photon_auditada_2026_12_17'
};

async function resolverCoordsRealesDiego() {
  try {
    const geo = await nodosService.geocodificarDireccionParaTienda('paraiso', 'Diagonal 74 2540, La Plata, Buenos Aires');
    const hit = (geo?.resultados || []).find(r =>
      r &&
      Number.isFinite(Number(r.lat)) &&
      Number.isFinite(Number(r.lng)) &&
      /diagonal\s*74/i.test(String(r.calle || r.display_name || '')) &&
      Number(r.lat) > -34.96 && Number(r.lat) < -34.90
    );
    if (hit) {
      return {
        lat: Number(Number(hit.lat).toFixed(7)),
        lng: Number(Number(hit.lng).toFixed(7)),
        fuente: `geocodificador_${hit.fuente || 'vivo'}`
      };
    }
  } catch (err) {
    console.warn('⚠️ Geocodificador en vivo no disponible, usando coordenadas auditadas:', err.message);
  }
  return { ...COORDS_FALLBACK_AUDITADAS };
}

function esDomicilioDiegoDiag74(txt) {
  const s = String(txt || '').toLowerCase();
  return /diag/.test(s) && /74/.test(s) && /2540/.test(s);
}

async function run() {
  const aplicar = process.argv.includes('--aplicar');
  const dbName = process.env.DB_NAME || '(desconocida)';
  console.log(`\n🧭 Saneamiento GPS Diego Ferronato (NB-1007) — Modo: ${aplicar ? 'APLICAR' : 'DRY-RUN'} — DB: ${dbName}`);

  const client = await db.connect();
  try {
    const [domRes, vecRes, pedRes] = await Promise.all([
      client.query('SELECT id, vecino_id, calle, altura, latitud, longitud, gps_origen FROM public.nodos_vecinos_domicilios WHERE id = 5'),
      client.query('SELECT id, nodo_id, nombre_completo, direccion_calle, domicilio_calle, domicilio_altura, latitud, longitud, gps_origen FROM public.nodos_vecinos WHERE id = 6'),
      client.query("SELECT id, codigo_pedido, nodo_id, vecino_id, domicilio_vecino_id, direccion_entrega, latitud, longitud, gps_origen, hito_tracking_actual, estado_operativo FROM public.nodos_pedidos_vecinos WHERE codigo_pedido = 'NB-1007' AND nodo_id = 1")
    ]);

    const dom = domRes.rows[0] || null;
    const vec = vecRes.rows[0] || null;
    const ped = pedRes.rows[0] || null;

    if (!dom && !vec && !ped) {
      console.log('ℹ️ No existen los registros objetivo (id=5 / vecino=6 / NB-1007) en esta base. Nada para hacer.');
      return { ok: true, sin_objetivos: true };
    }

    const dirDom = dom ? `${dom.calle || ''} ${dom.altura || ''}`.trim() : '';
    const dirVec = vec ? (vec.direccion_calle || `${vec.domicilio_calle || ''} ${vec.domicilio_altura || ''}`.trim()) : '';
    const dirCheck = dirDom || ped?.direccion_entrega || dirVec;
    if (!ped && !esDomicilioDiegoDiag74(dirCheck)) {
      console.log(`ℹ️ Pedido NB-1007 no encontrado en ${dbName} y dom_id=5 corresponde a otro registro ("${dirCheck}"). Sin modificaciones.`);
      return { ok: true, sin_objetivos: true, dry_run: !aplicar };
    }
    if (!esDomicilioDiegoDiag74(dirCheck) && (!ped || !esDomicilioDiegoDiag74(ped.direccion_entrega))) {
      throw new Error(`Guardia de seguridad activada: los registros no corresponden a "Diag 74 2540" (leído: "${dirCheck}"). Abortado sin modificar nada.`);
    }

    const destino = await resolverCoordsRealesDiego();
    console.log('📌 Destino auditado:', destino);
    console.log('📄 Estado actual:', {
      domicilio_id_5: dom ? { dir: dirDom, lat: dom.latitud, lng: dom.longitud, gps_origen: dom.gps_origen } : null,
      vecino_id_6: vec ? { nombre: vec.nombre_completo, dir: dirVec, lat: vec.latitud, lng: vec.longitud, gps_origen: vec.gps_origen } : null,
      pedido_NB1007: ped ? { id: ped.id, dir: ped.direccion_entrega, lat: ped.latitud, lng: ped.longitud, gps_origen: ped.gps_origen, hito: ped.hito_tracking_actual, estado: ped.estado_operativo } : null
    });

    if (!aplicar) {
      console.log('🧪 DRY-RUN finalizado sin escribir en DB. Pasá --aplicar para ejecutar la actualización únicamente de coordenadas.');
      return { ok: true, dry_run: true, destino };
    }

    await client.query('BEGIN');
    const cambios = { domicilio: 0, vecino: 0, pedido: 0 };

    if (dom) {
      const rDom = await client.query(
        `UPDATE public.nodos_vecinos_domicilios
            SET latitud = $1,
                longitud = $2,
                gps_origen = 'SANEAMIENTO_DIRECCION_REAL',
                updated_at = NOW()
          WHERE id = 5
            AND (latitud IS DISTINCT FROM $1 OR longitud IS DISTINCT FROM $2 OR gps_origen IS DISTINCT FROM 'SANEAMIENTO_DIRECCION_REAL')`,
        [destino.lat, destino.lng]
      );
      cambios.domicilio = rDom.rowCount;
    }

    if (vec) {
      const rVec = await client.query(
        `UPDATE public.nodos_vecinos
            SET latitud = $1,
                longitud = $2,
                gps_origen = 'SANEAMIENTO_DIRECCION_REAL',
                gps_updated_at = NOW(),
                updated_at = NOW()
          WHERE id = 6
            AND (latitud IS DISTINCT FROM $1 OR longitud IS DISTINCT FROM $2 OR gps_origen IS DISTINCT FROM 'SANEAMIENTO_DIRECCION_REAL')`,
        [destino.lat, destino.lng]
      );
      cambios.vecino = rVec.rowCount;
    }

    if (ped) {
      const rPed = await client.query(
        `UPDATE public.nodos_pedidos_vecinos
            SET latitud = $1,
                longitud = $2,
                gps_origen = 'SANEAMIENTO_DIRECCION_REAL'
          WHERE codigo_pedido = 'NB-1007'
            AND (latitud IS DISTINCT FROM $1 OR longitud IS DISTINCT FROM $2 OR gps_origen IS DISTINCT FROM 'SANEAMIENTO_DIRECCION_REAL')`,
        [destino.lat, destino.lng]
      );
      cambios.pedido = rPed.rowCount;
    }

    await client.query('COMMIT');
    console.log('✅ Saneamiento aplicado (sin alterar hito/estado de NB-1007):', cambios);
    return { ok: true, dry_run: false, destino, cambios };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  run()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Error en saneamiento NB-1007:', err.message);
      process.exit(1);
    });
}

module.exports = { run, resolverCoordsRealesDiego };
