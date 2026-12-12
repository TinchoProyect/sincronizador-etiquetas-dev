// filepath: src/actualizaPrecios/syncB2BRetiros.js
'use strict';

if (!globalThis.WebSocket) { try { globalThis.WebSocket = require('ws'); } catch (_) {} }
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
const { Pool } = require('pg');
const {
  vincularContactoRetiroEnClienteBunker,
  obtenerDomicilioPredeterminadoCliente,
  buscarArticuloPorCodigoCanonico
} = require('../logistica/services/retirosCheckinService');
const {
  sincronizarMetadatosEvidenciasOrden,
  limpiarEvidenciasHuerfanasStaging,
  eliminarEvidenciasDeOrden
} = require('../logistica/services/retirosEvidenciasService');

function crearPoolLocalSync() {
  return new Pool({
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'etiquetas',
    password: process.env.DB_PASSWORD || 'ta3Mionga',
    port: parseInt(process.env.DB_PORT || '5432'),
  });
}

// ===== 2) Configuración de API Supabase =====
const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;

// Helper para realizar llamadas HTTP con reintentos
async function fetchWithRetry(url, options = {}, retries = 3, delay = 1000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s timeout
    
    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      
      if (response.ok) {
        return response;
      }
      
      const errorText = await response.text();
      console.warn(`⚠️ [Supabase REST] Intento ${attempt}/${retries} falló: HTTP ${response.status} - ${errorText}`);
      if ((response.status === 400 || response.status === 404) && errorText.includes('PGRST204')) {
        const errCol = new Error(`COLUMNA_NO_EXISTE: ${errorText}`);
        errCol.code = 'PGRST204';
        throw errCol;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err.code === 'PGRST204') throw err;
      const isTimeout = err.name === 'AbortError';
      console.error(`❌ [Supabase Conn] Intento ${attempt}/${retries} error: ${isTimeout ? 'TIMEOUT' : err.message}`);
    }
    
    if (attempt < retries) {
      const backoff = delay * Math.pow(2, attempt - 1);
      console.log(`🔄 Reintentando en ${backoff}ms...`);
      await new Promise(resolve => setTimeout(resolve, backoff));
    }
  }
  throw new Error(`Agotados los ${retries} reintentos de conexión con Supabase.`);
}

async function resolverIdClienteLegacyDesdeB2B(localClient, clienteIdRaw) {
  const txt = String(clienteIdRaw || '').trim();
  if (!txt) return null;

  const resBc = await localClient.query(
    `SELECT lomas_soft_id
     FROM public.bunker_clientes
     WHERE UPPER(BTRIM(codigo_bunker_cliente)) = UPPER($1)
        OR lomas_soft_id = $1
     LIMIT 1`,
    [txt]
  );
  if (resBc.rowCount > 0 && resBc.rows[0].lomas_soft_id) {
    const parsed = parseInt(String(resBc.rows[0].lomas_soft_id).replace(/\D/g, ''), 10);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  if (/^\d+$/.test(txt)) {
    const parsedDirect = parseInt(txt, 10);
    if (Number.isInteger(parsedDirect) && parsedDirect > 0) return parsedDirect;
  }
  return null;
}

async function insertarDetalleOrdenTratamiento(localClient, idOrden, ret) {
  await localClient.query('DELETE FROM public.ordenes_tratamiento_detalles WHERE id_orden_tratamiento = $1', [idOrden]);
  const sinEtiq = Boolean(ret.sin_datos_etiqueta);
  const codRaw = sinEtiq ? null : (ret.codigo_articulo_informado || ret.articulo_numero || null);
  const artMatch = codRaw ? await buscarArticuloPorCodigoCanonico(localClient, codRaw) : { found: false };
  const sugNum = (!sinEtiq && artMatch.found) ? artMatch.articulo_numero : (sinEtiq ? null : (ret.articulo_numero_sugerido || null));
  const sugDesc = (!sinEtiq && artMatch.found) ? artMatch.descripcion : (sinEtiq ? null : (ret.articulo_descripcion_sugerida || null));
  const sugOrig = (!sinEtiq && artMatch.found) ? artMatch.origen : (sinEtiq ? null : (ret.articulo_origen_sugerencia || null));

  await localClient.query(
    `INSERT INTO public.ordenes_tratamiento_detalles (
      id_orden_tratamiento, articulo_numero, descripcion_externa, kilos, bultos, tipo_bulto, motivo,
      codigo_articulo_informado, numero_lote_informado, sin_datos_etiqueta, motivo_sin_etiqueta,
      articulo_numero_sugerido, articulo_descripcion_sugerida, articulo_origen_sugerencia
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [
      idOrden,
      codRaw,
      ret.descripcion_externa || null,
      ret.kilos ? parseFloat(ret.kilos) : null,
      ret.bultos ? parseInt(ret.bultos, 10) : null,
      ret.tipo_bulto || 'Bolsa',
      ret.motivo || null,
      sinEtiq ? null : (ret.codigo_articulo_informado || null),
      sinEtiq ? null : (ret.numero_lote_informado || null),
      sinEtiq,
      ret.motivo_sin_etiqueta || null,
      sugNum,
      sugDesc,
      sugOrig
    ]
  );

  return { sugNum, sugDesc, sugOrig };
}

/**
 * Procesa dentro de una transacción un registro de clientes_b2b_retiros hacia PostgreSQL local.
 * Soporta tanto check-ins de órdenes originadas en ERP como devoluciones autónomas iniciadas desde el Portal B2B.
 */
async function procesarRetiroDesdeSupabase(localClient, ret) {
  if (!ret) return { action: 'skipped', reason: 'empty' };
  const hash = String(ret.codigo_qr_hash || '').trim();
  const idCandRaw = Number(ret.id_orden_local || ret.id);
  const idCandInt = (Number.isInteger(idCandRaw) && idCandRaw > 0 && idCandRaw <= 2147483647) ? idCandRaw : null;

  const findRes = await localClient.query(
    `SELECT id, id_cliente, estado_logistico
     FROM public.ordenes_tratamiento
     WHERE ($1 <> '' AND codigo_qr_hash = $1)
        OR ($2::integer IS NOT NULL AND id = $2)
     ORDER BY (CASE WHEN $1 <> '' AND codigo_qr_hash = $1 THEN 0 ELSE 1 END) ASC
     LIMIT 1
     FOR UPDATE`,
    [hash, idCandInt]
  );
  const existing = findRes.rows[0] || null;

  if (ret.estado_logistico === 'CANCELADO') {
    if (!existing) {
      const evDel = await eliminarEvidenciasDeOrden(localClient, { idOrden: null, codigoQrHash: hash });
      return { action: 'cancelled_staging', evidencias_eliminadas: evDel.deletedCount };
    }
    if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(existing.estado_logistico)) {
      return { action: 'skipped', reason: 'ya_despachado', id_orden_local: existing.id };
    }
    await localClient.query(
      `UPDATE public.ordenes_tratamiento
       SET estado_logistico = 'CANCELADO',
           estado_tratamiento = 'ANULADO',
           id_ruta = NULL
       WHERE id = $1`,
      [existing.id]
    );
    const evDel = await eliminarEvidenciasDeOrden(localClient, { idOrden: existing.id, codigoQrHash: hash });
    return { action: 'cancelled', id_orden_local: existing.id, evidencias_eliminadas: evDel.deletedCount };
  }

  if (!['PENDIENTE_VALIDACION', 'PENDIENTE_CLIENTE'].includes(ret.estado_logistico)) {
    return { action: 'skipped', reason: `estado_${ret.estado_logistico}` };
  }

  if (existing) {
    if (ret.estado_logistico === 'PENDIENTE_VALIDACION') {
      await localClient.query(
        `UPDATE public.ordenes_tratamiento
         SET estado_logistico = CASE WHEN estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION') THEN 'PENDIENTE_VALIDACION' ELSE estado_logistico END,
             responsable_nombre = COALESCE(NULLIF($1, ''), responsable_nombre),
             responsable_apellido = COALESCE(NULLIF($2, ''), responsable_apellido),
             responsable_cargo = COALESCE(NULLIF($3, ''), responsable_cargo),
             responsable_celular = COALESCE(NULLIF($4, ''), responsable_celular)
         WHERE id = $5`,
        [
          ret.responsable_nombre || '',
          ret.responsable_apellido || '',
          ret.responsable_cargo || '',
          ret.responsable_celular || '',
          existing.id
        ]
      );
      const sug = await insertarDetalleOrdenTratamiento(localClient, existing.id, ret);
      await sincronizarMetadatosEvidenciasOrden(localClient, {
        idOrden: existing.id,
        codigoQrHash: hash,
        articuloNumero: sug.sugNum || ret.codigo_articulo_informado || null,
        numeroLote: ret.numero_lote_informado || null,
        motivoTecnico: ret.motivo || null
      });
      if (ret.responsable_celular && existing.id_cliente) {
        await vincularContactoRetiroEnClienteBunker(localClient, {
          idCliente: existing.id_cliente,
          nombre: ret.responsable_nombre,
          apellido: ret.responsable_apellido,
          cargo: ret.responsable_cargo,
          celular: ret.responsable_celular,
          origen: 'CHECKIN_B2B'
        });
      }
      return { action: 'updated', id_orden_local: existing.id, articulo_sugerido: sug.sugNum || null };
    }
    return { action: 'unchanged', id_orden_local: existing.id };
  }

  // Alta autónoma iniciada por cliente en Portal B2B -> insertar en ordenes_tratamiento para que aparezca en Pool
  const idClienteLegacy = await resolverIdClienteLegacyDesdeB2B(localClient, ret.cliente_id);
  if (!idClienteLegacy) {
    return { action: 'skipped', reason: `cliente_no_mapeado:${ret.cliente_id}` };
  }
  const domPred = await obtenerDomicilioPredeterminadoCliente(localClient, idClienteLegacy);
  const hashFinal = hash || require('crypto').randomBytes(32).toString('hex');

  const insOrd = await localClient.query(
    `INSERT INTO public.ordenes_tratamiento (
      id_cliente, id_domicilio_entrega, estado_logistico, codigo_qr_hash, fecha_creacion,
      responsable_nombre, responsable_apellido, responsable_cargo, responsable_celular, estado_tratamiento
    ) VALUES ($1, $2, $3, $4, COALESCE($5::timestamp, NOW()), $6, $7, $8, $9, 'RETIRO_PENDIENTE')
    RETURNING id, id_domicilio_entrega`,
    [
      idClienteLegacy,
      domPred?.id || null,
      ret.estado_logistico || 'PENDIENTE_VALIDACION',
      hashFinal,
      ret.fecha_creacion || null,
      ret.responsable_nombre || null,
      ret.responsable_apellido || null,
      ret.responsable_cargo || null,
      ret.responsable_celular || null
    ]
  );

  const nuevoId = insOrd.rows[0].id;
  let sug = { sugNum: null };
  if (ret.descripcion_externa || ret.kilos) {
    sug = await insertarDetalleOrdenTratamiento(localClient, nuevoId, ret);
  }
  await sincronizarMetadatosEvidenciasOrden(localClient, {
    idOrden: nuevoId,
    codigoQrHash: hashFinal,
    articuloNumero: sug.sugNum || ret.codigo_articulo_informado || null,
    numeroLote: ret.numero_lote_informado || null,
    motivoTecnico: ret.motivo || null
  });
  if (ret.responsable_celular) {
    await vincularContactoRetiroEnClienteBunker(localClient, {
      idCliente: idClienteLegacy,
      nombre: ret.responsable_nombre,
      apellido: ret.responsable_apellido,
      cargo: ret.responsable_cargo,
      celular: ret.responsable_celular,
      origen: 'B2B_AUTONOMO'
    });
  }

  return {
    action: 'inserted_autonomous',
    id_orden_local: nuevoId,
    id_cliente: idClienteLegacy,
    id_domicilio_entrega: insOrd.rows[0].id_domicilio_entrega || null,
    articulo_sugerido: sug.sugNum || null
  };
}

async function sincronizarRetiros() {
  if (
    process.env.LAMDA_MODO_LABORATORIO === 'true' ||
    String(process.env.DB_NAME || '').trim() === 'etiquetas_pruebas'
  ) {
    console.warn('🧪 [SYNC-B2B-RETIROS] Modo Laboratorio detectado (etiquetas_pruebas). Sincronización con Supabase Producción omitida.');
    return { skipped: true, reason: 'modo_laboratorio' };
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.error('💥 ERROR CRÍTICO: Variables de Supabase B2B faltantes en .env');
    if (require.main === module) process.exit(1);
    return { skipped: true, reason: 'missing_credentials' };
  }

  let localPool;
  let localClient;

  try {
    console.log('═══════════════════════════════════════════════════════');
    console.log('📡 [SYNC-B2B-RETIROS] SINCRONIZADOR DE TICKETS DE RETIRO B2B');
    console.log('═══════════════════════════════════════════════════════');
    console.log(`🔌 Conectado a BD Local: ${process.env.DB_NAME || 'etiquetas'}`);
    console.log(`🌍 Entorno: ${process.env.NODE_ENV || 'production'}`);
    console.log(`☁️  Supabase URL: ${process.env.SUPABASE_B2B_URL}`);
    console.log('═══════════════════════════════════════════════════════');

    localPool = crearPoolLocalSync();
    localClient = await localPool.connect();
    await limpiarEvidenciasHuerfanasStaging(localClient, 24);

    // =================================================================
    // PASO 1: Sincronización Inversa (Supabase ➔ Local)
    // PRIORIDAD MÁXIMA: Bajar primero los check-ins y cancelaciones de clientes
    // =================================================================
    console.log('🔄 Paso 1: Iniciando Sincronización Inversa (Supabase ➔ Local)...');
    
    const urlQuery = `${SUPABASE_URL}/rest/v1/clientes_b2b_retiros?sincronizado_local=eq.false`;
    const optionsQuery = {
      method: 'GET',
      headers: {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`
      }
    };
    
    const resSupa = await fetchWithRetry(urlQuery, optionsQuery);
    const retirosSupa = await resSupa.json();
    console.log(`📊 Check-ins / Actualizaciones pendientes en Supabase: ${retirosSupa.length}`);
    
    let bajadosCount = 0;
    
    for (const ret of retirosSupa) {
      console.log(`📥 Procesando Retiro #${ret.id} [${ret.estado_logistico}] para cliente ID: ${ret.cliente_id}...`);
      
      try {
        await localClient.query('BEGIN');
        const resProc = await procesarRetiroDesdeSupabase(localClient, ret);
        await localClient.query('COMMIT');
        
        // 3. Confirmar a Supabase que ya se bajó localmente
        const urlPatch = `${SUPABASE_URL}/rest/v1/clientes_b2b_retiros?id=eq.${ret.id}`;
        const patchLegacy = {
          sincronizado_local: true,
          fecha_sincronizacion_local: new Date().toISOString()
        };
        const patchFull = resProc.id_orden_local
          ? { ...patchLegacy, id_orden_local: resProc.id_orden_local }
          : patchLegacy;
        const buildPatchOpts = (bodyObj) => ({
          method: 'PATCH',
          headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(bodyObj)
        });
        try {
          await fetchWithRetry(urlPatch, buildPatchOpts(patchFull));
        } catch (errPatch) {
          if (errPatch.code === 'PGRST204') {
            await fetchWithRetry(urlPatch, buildPatchOpts(patchLegacy));
          } else {
            throw errPatch;
          }
        }
        
        console.log(`✅ Retiro #${ret.id} sincronizado localmente (${resProc.action}${resProc.id_orden_local ? ` -> RT-${resProc.id_orden_local}` : ''}).`);
        bajadosCount++;
        
      } catch (txErr) {
        await localClient.query('ROLLBACK');
        console.error(`❌ Error transaccional en base local para retiro #${ret.id}:`, txErr.message);
      }
    }
    
    console.log(`✅ Sincronización Inversa completada. Se bajaron ${bajadosCount} check-ins.`);

    // =================================================================
    // PASO 2: Sincronización Directa (Local ➔ Supabase)
    // Subir órdenes locales creadas/modificadas en los últimos 30 días
    // Protegiendo los datos que el cliente ya haya cargado en Supabase
    // =================================================================
    console.log('\n🔄 Paso 2: Iniciando Sincronización Directa (Local ➔ Supabase)...');
    
    const sqlLocal = `
      SELECT 
        o.id, 
        o.id_cliente, 
        o.codigo_qr_hash, 
        o.estado_logistico, 
        o.fecha_creacion,
        o.responsable_nombre,
        o.responsable_apellido,
        o.responsable_cargo,
        o.responsable_celular,
        o.chofer_nombre,
        o.fecha_validacion_chofer,
        o.id_domicilio_entrega,
        o.id_ruta,
        d.articulo_numero,
        d.descripcion_externa,
        d.kilos,
        d.bultos,
        d.tipo_bulto,
        d.motivo,
        d.codigo_articulo_informado,
        d.numero_lote_informado,
        d.sin_datos_etiqueta,
        d.motivo_sin_etiqueta,
        d.articulo_numero_sugerido,
        d.articulo_descripcion_sugerida,
        d.articulo_origen_sugerencia,
        bc.codigo_bunker_cliente as bunker_cliente_id
      FROM public.ordenes_tratamiento o
      LEFT JOIN public.ordenes_tratamiento_detalles d ON d.id_orden_tratamiento = o.id
      LEFT JOIN public.bunker_clientes bc ON bc.lomas_soft_id = TRIM(CAST(o.id_cliente AS TEXT)) OR (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
      WHERE o.fecha_creacion >= NOW() - INTERVAL '30 days'
    `;
    
    const resLocal = await localClient.query(sqlLocal);
    console.log(`📊 Órdenes locales encontradas recientes: ${resLocal.rows.length}`);
    
    let subidosCount = 0;
    
    for (const row of resLocal.rows) {
      if (!row.bunker_cliente_id) {
        console.warn(`⚠️ Advertencia: Lote/Tratamiento #${row.id} no tiene mapeo a cliente Búnker para ID local: ${row.id_cliente}. Se omite.`);
        continue;
      }
      
      const payloadLegacy = {
        id: parseInt(row.id),
        cliente_id: row.bunker_cliente_id,
        codigo_qr_hash: row.codigo_qr_hash,
        estado_logistico: row.estado_logistico,
        fecha_creacion: row.fecha_creacion,
        responsable_nombre: row.responsable_nombre || null,
        responsable_apellido: row.responsable_apellido || null,
        responsable_celular: row.responsable_celular || null,
        articulo_numero: row.articulo_numero || null,
        descripcion_externa: row.descripcion_externa || null,
        kilos: row.kilos ? parseFloat(row.kilos) : null,
        bultos: row.bultos ? parseInt(row.bultos) : null,
        motivo: row.motivo || null,
        chofer_nombre: row.chofer_nombre || null,
        fecha_validacion_chofer: row.fecha_validacion_chofer || null,
        id_domicilio_entrega: row.id_domicilio_entrega ? parseInt(row.id_domicilio_entrega) : null,
        id_ruta: row.id_ruta ? parseInt(row.id_ruta) : null
      };

      const payloadCompleto = {
        ...payloadLegacy,
        responsable_cargo: row.responsable_cargo || null,
        tipo_bulto: row.tipo_bulto || 'Bolsa',
        codigo_articulo_informado: row.codigo_articulo_informado || null,
        numero_lote_informado: row.numero_lote_informado || null,
        sin_datos_etiqueta: Boolean(row.sin_datos_etiqueta),
        motivo_sin_etiqueta: row.motivo_sin_etiqueta || null,
        articulo_numero_sugerido: row.articulo_numero_sugerido || null,
        articulo_descripcion_sugerida: row.articulo_descripcion_sugerida || null,
        articulo_origen_sugerencia: row.articulo_origen_sugerencia || null
      };

      const urlUpsert = `${SUPABASE_URL}/rest/v1/clientes_b2b_retiros`;
      const payloadPatchCompleto = { ...payloadCompleto, id_orden_local: parseInt(row.id, 10) };
      delete payloadPatchCompleto.id;
      const payloadPatchLegacy = { ...payloadLegacy };
      delete payloadPatchLegacy.id;

      const buildPatchHashOpts = (bodyObj) => ({
        method: 'PATCH',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        },
        body: JSON.stringify(bodyObj)
      });

      const buildUpsertOpts = (bodyObj) => ({
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
          'Prefer': 'resolution=merge-duplicates'
        },
        body: JSON.stringify(bodyObj)
      });

      try {
        let patchedCount = 0;
        if (row.codigo_qr_hash) {
          const urlPatchHash = `${urlUpsert}?codigo_qr_hash=eq.${encodeURIComponent(row.codigo_qr_hash)}`;
          let patchRes;
          try {
            patchRes = await fetchWithRetry(urlPatchHash, buildPatchHashOpts(payloadPatchCompleto));
          } catch (errCols) {
            if (errCols.code === 'PGRST204') {
              patchRes = await fetchWithRetry(urlPatchHash, buildPatchHashOpts(payloadPatchLegacy));
            } else {
              throw errCols;
            }
          }
          const patchedRows = await patchRes.json().catch(() => []);
          patchedCount = Array.isArray(patchedRows) ? patchedRows.length : 0;
        }

        if (patchedCount === 0) {
          try {
            await fetchWithRetry(urlUpsert, buildUpsertOpts(payloadCompleto));
          } catch (errCols) {
            if (errCols.code === 'PGRST204') {
              await fetchWithRetry(urlUpsert, buildUpsertOpts(payloadLegacy));
            } else {
              throw errCols;
            }
          }
        }
        subidosCount++;
      } catch (upsertErr) {
        console.error(`❌ Error al subir orden local #${row.id} a Supabase:`, upsertErr.message);
      }
    }
    
    console.log(`✅ Sincronización Directa completada. Se subieron/actualizaron ${subidosCount} órdenes.`);

  } catch (err) {
    console.error('💥 Excepción general en el Sincronizador de Retiros B2B:', err.message);
  } finally {
    if (localClient) localClient.release();
    if (localPool) await localPool.end();
  }
}

/**
 * Refleja en Supabase (Portal B2B) cuando administración descarta un retiro pendiente
 * desde el Pool de Logística, respetando aislamiento absoluto en Modo Laboratorio.
 */
async function marcarRetiroCanceladoEnSupabaseB2B({ idOrden = null, codigoQrHash = '' } = {}) {
  if (
    process.env.LAMDA_MODO_LABORATORIO === 'true' ||
    String(process.env.DB_NAME || '').trim() === 'etiquetas_pruebas' ||
    !SUPABASE_URL ||
    !SUPABASE_KEY
  ) {
    return { synced: false, reason: 'modo_laboratorio' };
  }

  const hash = String(codigoQrHash || '').trim();
  const idNum = parseInt(idOrden, 10);
  const body = JSON.stringify({
    estado_logistico: 'CANCELADO',
    sincronizado_local: true,
    fecha_sincronizacion_local: new Date().toISOString()
  });
  const opts = {
    method: 'PATCH',
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation'
    },
    body
  };

  const filtros = [];
  if (hash) filtros.push(`codigo_qr_hash=eq.${encodeURIComponent(hash)}`);
  if (Number.isInteger(idNum) && idNum > 0) {
    filtros.push(`id_orden_local=eq.${idNum}`);
    filtros.push(`id=eq.${idNum}`);
  }

  for (const f of filtros) {
    try {
      const res = await fetchWithRetry(`${SUPABASE_URL}/rest/v1/clientes_b2b_retiros?${f}`, opts, 2, 500);
      const rows = await res.json().catch(() => []);
      if (Array.isArray(rows) && rows.length > 0) {
        return { synced: true, updated: rows.length, filter: f };
      }
    } catch (err) {
      if (err.code === 'PGRST204') continue;
      return { synced: false, error: err.message };
    }
  }
  return { synced: true, updated: 0 };
}

// Ejecutar si se llama directamente por CLI o fork child process
if (require.main === module) {
  sincronizarRetiros();
}

module.exports = {
  sincronizarRetiros,
  procesarRetiroDesdeSupabase,
  marcarRetiroCanceladoEnSupabaseB2B
};
