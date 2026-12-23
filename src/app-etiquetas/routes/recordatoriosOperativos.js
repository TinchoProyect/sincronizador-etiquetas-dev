'use strict';

/**
 * Rutas de Recordatorios y Notas Operativas (Resguardos Cíclicos Críticos + Avisos Puntuales)
 * Montado bajo `/api` en `src/app-etiquetas/server.js`.
 *
 * Reglas temporales:
 * - Toda fecha de calendario (`DATE`) se evalúa en zona `America/Argentina/Buenos_Aires`.
 * - Se devuelve siempre como string `'YYYY-MM-DD'` vía `TO_CHAR(...)` para evitar desfases UTC↔ART.
 * - No requiere daemons ni cron jobs: la activación se resuelve determinísticamente en SQL.
 */

const express = require('express');
const router = express.Router();
const pool = require('../../usuarios/pool');

const TZ_AR = 'America/Argentina/Buenos_Aires';
const CATEGORIAS_VALIDAS = new Set(['INFRAESTRUCTURA', 'FISCAL_ADMIN', 'DEPOSITO_EQUIPO', 'OPERATIVO']);
const PRIORIDADES_VALIDAS = new Set(['CRITICA', 'ALTA', 'NORMAL']);
const RECURRENCIAS_VALIDAS = new Set(['CICLICO', 'PUNTUAL']);
const ESTADOS_VALIDOS = new Set(['ACTIVO', 'PAUSADO', 'COMPLETADO']);
const MODOS_POSPOSICION = new Set(['4h', 'manana_09', '3d', '7d']);

const CODIGO_CHIP_CLARO = 'CHIP_CLARO_WABA_NODOS';

let esquemaAsegurado = false;
let promesaEsquema = null;

function esFechaYmdValida(val) {
  if (typeof val !== 'string') return false;
  const s = val.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
}

function sumarDiasYmd(ymd, dias) {
  if (!esFechaYmdValida(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + Number(dias || 0)));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function enteroPositivoONull(val) {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || Math.floor(n) !== n || n < 1) return null;
  return n;
}

function sanitizarTexto(val, maxLen = 160) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  return s.slice(0, maxLen);
}

function calcularSqlEsUrgente(alias = 'r', hoyExpr = `(NOW() AT TIME ZONE '${TZ_AR}')::date`) {
  return `(
    (${alias}.urgente_desde_fecha IS NOT NULL AND ${hoyExpr} >= ${alias}.urgente_desde_fecha)
    OR (${alias}.limite_referencia_fecha IS NOT NULL AND ${hoyExpr} >= ${alias}.limite_referencia_fecha)
    OR (
      ${alias}.tipo_recurrencia = 'CICLICO'
      AND ${alias}.umbral_urgente_dias IS NOT NULL
      AND ${alias}.ultima_ejecucion_fecha IS NOT NULL
      AND (${hoyExpr} - ${alias}.ultima_ejecucion_fecha) >= ${alias}.umbral_urgente_dias
    )
    OR (
      ${alias}.tipo_recurrencia = 'PUNTUAL'
      AND ${alias}.prioridad = 'CRITICA'
      AND (${hoyExpr} - ${alias}.proxima_alerta_fecha) >= 1
    )
  )`;
}

function sqlSelectRecordatorioConMetricas(alias = 'r', incluirUltimoLog = false) {
  const hoyExpr = `(NOW() AT TIME ZONE '${TZ_AR}')::date`;
  const esUrgenteExpr = calcularSqlEsUrgente(alias, hoyExpr);
  const ultimoLogCols = incluirUltimoLog
    ? `,
    ul.accion AS ultimo_log_accion,
    TO_CHAR(ul.fecha_efectiva, 'YYYY-MM-DD') AS ultimo_log_fecha_efectiva,
    TO_CHAR(ul.proxima_alerta_resultante, 'YYYY-MM-DD') AS ultimo_log_proxima_alerta,
    ul.usuario_nombre AS ultimo_log_usuario,
    ul.nota AS ultimo_log_nota,
    ul.created_at AS ultimo_log_created_at`
    : '';
  const ultimoLogJoin = incluirUltimoLog
    ? `
  LEFT JOIN LATERAL (
    SELECT l.accion, l.fecha_efectiva, l.proxima_alerta_resultante, l.usuario_nombre, l.nota, l.created_at
    FROM public.sistema_recordatorios_operativos_log l
    WHERE l.recordatorio_id = ${alias}.id
    ORDER BY l.created_at DESC, l.id DESC
    LIMIT 1
  ) ul ON TRUE`
    : '';

  return `
  SELECT
    ${alias}.id,
    ${alias}.codigo,
    ${alias}.titulo,
    ${alias}.recurso_detalle,
    ${alias}.instrucciones,
    ${alias}.categoria,
    ${alias}.prioridad,
    ${alias}.tipo_recurrencia,
    ${alias}.intervalo_dias,
    ${alias}.umbral_urgente_dias,
    ${alias}.limite_operador_dias,
    TO_CHAR(${alias}.ultima_ejecucion_fecha, 'YYYY-MM-DD') AS ultima_ejecucion_fecha,
    TO_CHAR(${alias}.proxima_alerta_fecha, 'YYYY-MM-DD') AS proxima_alerta_fecha,
    TO_CHAR(${alias}.urgente_desde_fecha, 'YYYY-MM-DD') AS urgente_desde_fecha,
    TO_CHAR(${alias}.limite_referencia_fecha, 'YYYY-MM-DD') AS limite_referencia_fecha,
    ${alias}.etiqueta_ciclo_actual,
    ${alias}.estado,
    ${alias}.pospuesto_hasta,
    ${alias}.veces_completado,
    ${alias}.creado_por,
    ${alias}.actualizado_por,
    ${alias}.created_at,
    ${alias}.updated_at,
    TO_CHAR(${hoyExpr}, 'YYYY-MM-DD') AS hoy_art,
    CASE WHEN ${alias}.ultima_ejecucion_fecha IS NOT NULL THEN (${hoyExpr} - ${alias}.ultima_ejecucion_fecha) ELSE NULL END AS dias_desde_ultima,
    (${hoyExpr} - ${alias}.proxima_alerta_fecha) AS dias_desde_activacion,
    (${alias}.proxima_alerta_fecha - ${hoyExpr}) AS dias_faltantes,
    CASE WHEN ${alias}.limite_referencia_fecha IS NOT NULL THEN (${alias}.limite_referencia_fecha - ${hoyExpr}) ELSE NULL END AS dias_para_limite,
    (${esUrgenteExpr}) AS es_urgente,
    CASE WHEN (${esUrgenteExpr}) THEN 'URGENTE' ELSE 'PREVENTIVO' END AS nivel,
    (NOT (${esUrgenteExpr})) AS puede_posponer_largo,
    (${alias}.estado = 'ACTIVO' AND ${alias}.proxima_alerta_fecha <= ${hoyExpr}) AS en_ventana,
    (${alias}.estado = 'ACTIVO' AND ${alias}.proxima_alerta_fecha <= ${hoyExpr} AND ${alias}.pospuesto_hasta IS NOT NULL AND ${alias}.pospuesto_hasta > NOW()) AS esta_pospuesto
    ${ultimoLogCols}
  FROM public.sistema_recordatorios_operativos ${alias}
  ${ultimoLogJoin}
  `;
}

async function asegurarEsquemaRecordatoriosOperativos() {
  if (esquemaAsegurado) return;
  if (promesaEsquema) return promesaEsquema;

  promesaEsquema = (async () => {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.sistema_recordatorios_operativos (
        id SERIAL PRIMARY KEY,
        codigo VARCHAR(80) NULL,
        titulo VARCHAR(160) NOT NULL,
        recurso_detalle VARCHAR(220) NULL,
        instrucciones TEXT NULL,
        categoria VARCHAR(40) NOT NULL DEFAULT 'OPERATIVO',
        prioridad VARCHAR(20) NOT NULL DEFAULT 'ALTA',
        tipo_recurrencia VARCHAR(20) NOT NULL DEFAULT 'PUNTUAL'
          CHECK (tipo_recurrencia IN ('CICLICO', 'PUNTUAL')),
        intervalo_dias INTEGER NULL CHECK (intervalo_dias IS NULL OR intervalo_dias >= 1),
        umbral_urgente_dias INTEGER NULL CHECK (umbral_urgente_dias IS NULL OR umbral_urgente_dias >= 1),
        limite_operador_dias INTEGER NULL CHECK (limite_operador_dias IS NULL OR limite_operador_dias >= 1),
        ultima_ejecucion_fecha DATE NULL,
        proxima_alerta_fecha DATE NOT NULL,
        urgente_desde_fecha DATE NULL,
        limite_referencia_fecha DATE NULL,
        etiqueta_ciclo_actual VARCHAR(160) NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'ACTIVO'
          CHECK (estado IN ('ACTIVO', 'PAUSADO', 'COMPLETADO')),
        pospuesto_hasta TIMESTAMPTZ NULL,
        veces_completado INTEGER NOT NULL DEFAULT 0,
        creado_por VARCHAR(120) NULL,
        actualizado_por VARCHAR(120) NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE UNIQUE INDEX IF NOT EXISTS uq_sistema_rec_op_codigo
        ON public.sistema_recordatorios_operativos (codigo)
        WHERE codigo IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_sistema_rec_op_activos_fecha
        ON public.sistema_recordatorios_operativos (proxima_alerta_fecha)
        WHERE estado = 'ACTIVO';

      CREATE TABLE IF NOT EXISTS public.sistema_recordatorios_operativos_log (
        id SERIAL PRIMARY KEY,
        recordatorio_id INTEGER NOT NULL
          REFERENCES public.sistema_recordatorios_operativos(id) ON DELETE CASCADE,
        accion VARCHAR(30) NOT NULL,
        fecha_efectiva DATE NULL,
        proxima_alerta_resultante DATE NULL,
        pospuesto_hasta_resultante TIMESTAMPTZ NULL,
        usuario_nombre VARCHAR(120) NULL,
        nota TEXT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_sistema_rec_op_log_rec_fecha
        ON public.sistema_recordatorios_operativos_log (recordatorio_id, created_at DESC);
    `);

    // Seed idempotente del chip prepago Claro (+54 9 221 536-1147)
    // Ventana inicial corta de 30 días desde 13/12/2026 (aviso preventivo el 02/01/2027, urgente el 08/01/2027, límite 12/01/2027).
    // Una vez confirmada la primera recarga paga, pasa automáticamente al ciclo regular 120 / 150 / 180 días.
    const seedRes = await pool.query(
      `INSERT INTO public.sistema_recordatorios_operativos (
        codigo,
        titulo,
        recurso_detalle,
        instrucciones,
        categoria,
        prioridad,
        tipo_recurrencia,
        intervalo_dias,
        umbral_urgente_dias,
        limite_operador_dias,
        ultima_ejecucion_fecha,
        proxima_alerta_fecha,
        urgente_desde_fecha,
        limite_referencia_fecha,
        etiqueta_ciclo_actual,
        estado,
        creado_por,
        actualizado_por
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10,
        $11::date, $12::date, $13::date, $14::date,
        $15, 'ACTIVO', 'Sistema LAMDA', 'Sistema LAMDA'
      )
      ON CONFLICT (codigo) WHERE codigo IS NOT NULL DO NOTHING
      RETURNING id, TO_CHAR(proxima_alerta_fecha, 'YYYY-MM-DD') AS proxima_alerta_fecha`,
      [
        CODIGO_CHIP_CLARO,
        'Recarga chip prepago Claro — Respuestas automáticas Nodos',
        'Línea Claro Prepago +54 9 221 536-1147 (Meta WABA / Nodos y Clientes)',
        'Realizar una recarga mínima prepago Claro desde Mi Claro, Mercado Pago o Home Banking para mantener activa la línea automática y evitar suspensión o baja por inactividad.',
        'INFRAESTRUCTURA',
        'CRITICA',
        'CICLICO',
        120,
        150,
        180,
        '2026-12-13',
        '2027-01-02',
        '2027-01-08',
        '2027-01-12',
        'Primera recarga paga pendiente (ventana inicial 30 días)'
      ]
    );

    if (seedRes.rowCount > 0) {
      const inserted = seedRes.rows[0];
      await pool.query(
        `INSERT INTO public.sistema_recordatorios_operativos_log (
          recordatorio_id, accion, fecha_efectiva, proxima_alerta_resultante, usuario_nombre, nota
        ) VALUES ($1, 'CREADO', '2026-12-13'::date, $2::date, 'Sistema LAMDA', $3)`,
        [
          inserted.id,
          inserted.proxima_alerta_fecha,
          'Alta inicial automática del chip Claro activado con saldo promocional. Primer aviso corto a los 20 días; luego ciclo regular 120/150/180 días.'
        ]
      );
    }

    esquemaAsegurado = true;
  })().catch((err) => {
    promesaEsquema = null;
    throw err;
  });

  return promesaEsquema;
}

asegurarEsquemaRecordatoriosOperativos().catch((err) => {
  console.warn('⚠️ [RECORDATORIOS-OP] Aviso asegurando esquema al iniciar:', err.message);
});

async function obtenerHoyArt(client = pool) {
  const r = await client.query(`SELECT TO_CHAR((NOW() AT TIME ZONE '${TZ_AR}')::date, 'YYYY-MM-DD') AS hoy_art`);
  return r.rows[0].hoy_art;
}

async function obtenerRecordatorioPorId(id, client = pool, incluirUltimoLog = true) {
  const q = `${sqlSelectRecordatorioConMetricas('r', incluirUltimoLog)} WHERE r.id = $1 LIMIT 1`;
  const r = await client.query(q, [id]);
  return r.rows[0] || null;
}

/**
 * GET /api/pizarra/recordatorios-operativos
 * Alimenta el widget en la Pizarra Principal (liviano, sin cron).
 */
router.get('/pizarra/recordatorios-operativos', async (_req, res) => {
  try {
    await asegurarEsquemaRecordatoriosOperativos();

    const hoyArt = await obtenerHoyArt();
    const resActivos = await pool.query(`
      ${sqlSelectRecordatorioConMetricas('r', false)}
      WHERE r.estado = 'ACTIVO'
      ORDER BY
        r.proxima_alerta_fecha ASC,
        CASE r.prioridad WHEN 'CRITICA' THEN 1 WHEN 'ALTA' THEN 2 ELSE 3 END ASC,
        r.id ASC
    `);

    const activos = resActivos.rows || [];
    const enVentana = activos.filter((x) => Boolean(x.en_ventana));
    const visiblesAhora = enVentana
      .filter((x) => !x.esta_pospuesto)
      .sort((a, b) => {
        if (Boolean(a.es_urgente) !== Boolean(b.es_urgente)) return a.es_urgente ? -1 : 1;
        const pMap = { CRITICA: 1, ALTA: 2, NORMAL: 3 };
        const diffP = (pMap[a.prioridad] || 9) - (pMap[b.prioridad] || 9);
        if (diffP !== 0) return diffP;
        return String(a.proxima_alerta_fecha || '').localeCompare(String(b.proxima_alerta_fecha || ''));
      });

    const pospuestosEnRadar = enVentana
      .filter((x) => Boolean(x.esta_pospuesto))
      .sort((a, b) => new Date(a.pospuesto_hasta).getTime() - new Date(b.pospuesto_hasta).getTime());

    const futuros = activos.filter((x) => !x.en_ventana && Number(x.dias_faltantes) > 0);
    const proximoRaw = futuros[0] || null;
    const proximo = proximoRaw
      ? {
          id: proximoRaw.id,
          codigo: proximoRaw.codigo,
          titulo: proximoRaw.titulo,
          recurso_detalle: proximoRaw.recurso_detalle,
          categoria: proximoRaw.categoria,
          prioridad: proximoRaw.prioridad,
          proxima_alerta_fecha: proximoRaw.proxima_alerta_fecha,
          dias_faltantes: Number(proximoRaw.dias_faltantes),
          etiqueta_ciclo_actual: proximoRaw.etiqueta_ciclo_actual
        }
      : null;

    res.json({
      success: true,
      hoy_art: hoyArt,
      visibles_ahora: visiblesAhora,
      pospuestos_en_radar: pospuestosEnRadar,
      resumen: {
        total_activos_agenda: activos.length,
        total_en_ventana: enVentana.length,
        visibles_ahora_count: visiblesAhora.length,
        pospuestos_count: pospuestosEnRadar.length,
        urgentes_count: visiblesAhora.filter((x) => Boolean(x.es_urgente)).length,
        proximo
      }
    });
  } catch (error) {
    console.error('❌ [RECORDATORIOS-OP] Error en GET /pizarra/recordatorios-operativos:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/sistema/recordatorios-operativos
 * Listado completo para el modal de gestión (incluye activos, pausados, completados e historial reciente).
 */
router.get('/sistema/recordatorios-operativos', async (_req, res) => {
  try {
    await asegurarEsquemaRecordatoriosOperativos();

    const [hoyArt, resItems, resHist] = await Promise.all([
      obtenerHoyArt(),
      pool.query(`
        ${sqlSelectRecordatorioConMetricas('r', true)}
        ORDER BY
          CASE r.estado WHEN 'ACTIVO' THEN 1 WHEN 'PAUSADO' THEN 2 ELSE 3 END ASC,
          (CASE WHEN r.estado = 'ACTIVO' AND r.proxima_alerta_fecha <= (NOW() AT TIME ZONE '${TZ_AR}')::date THEN 0 ELSE 1 END) ASC,
          r.proxima_alerta_fecha ASC,
          r.id ASC
      `),
      pool.query(`
        SELECT
          l.id,
          l.recordatorio_id,
          r.titulo AS recordatorio_titulo,
          r.codigo AS recordatorio_codigo,
          l.accion,
          TO_CHAR(l.fecha_efectiva, 'YYYY-MM-DD') AS fecha_efectiva,
          TO_CHAR(l.proxima_alerta_resultante, 'YYYY-MM-DD') AS proxima_alerta_resultante,
          l.pospuesto_hasta_resultante,
          l.usuario_nombre,
          l.nota,
          l.created_at
        FROM public.sistema_recordatorios_operativos_log l
        JOIN public.sistema_recordatorios_operativos r ON r.id = l.recordatorio_id
        ORDER BY l.created_at DESC, l.id DESC
        LIMIT 40
      `)
    ]);

    res.json({
      success: true,
      hoy_art: hoyArt,
      data: resItems.rows || [],
      historial_reciente: resHist.rows || []
    });
  } catch (error) {
    console.error('❌ [RECORDATORIOS-OP] Error en GET /sistema/recordatorios-operativos:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/sistema/recordatorios-operativos/:id/historial
 */
router.get('/sistema/recordatorios-operativos/:id/historial', async (req, res) => {
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const item = await obtenerRecordatorioPorId(id, pool, true);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    const hist = await pool.query(
      `SELECT
        id,
        recordatorio_id,
        accion,
        TO_CHAR(fecha_efectiva, 'YYYY-MM-DD') AS fecha_efectiva,
        TO_CHAR(proxima_alerta_resultante, 'YYYY-MM-DD') AS proxima_alerta_resultante,
        pospuesto_hasta_resultante,
        usuario_nombre,
        nota,
        created_at
      FROM public.sistema_recordatorios_operativos_log
      WHERE recordatorio_id = $1
      ORDER BY created_at DESC, id DESC`,
      [id]
    );

    res.json({ success: true, item, historial: hist.rows || [] });
  } catch (error) {
    console.error('❌ [RECORDATORIOS-OP] Error obteniendo historial:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/sistema/recordatorios-operativos
 * Alta de nuevo recordatorio cíclico o puntual.
 */
router.post('/sistema/recordatorios-operativos', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const b = req.body || {};

    const titulo = sanitizarTexto(b.titulo, 160);
    if (!titulo) {
      return res.status(400).json({ success: false, error: 'El título es obligatorio.' });
    }

    const codigo = sanitizarTexto(b.codigo, 80);
    const recursoDetalle = sanitizarTexto(b.recurso_detalle, 220);
    const instrucciones = sanitizarTexto(b.instrucciones, 2000);
    const categoria = CATEGORIAS_VALIDAS.has(String(b.categoria || '').toUpperCase())
      ? String(b.categoria).toUpperCase()
      : 'OPERATIVO';
    const prioridad = PRIORIDADES_VALIDAS.has(String(b.prioridad || '').toUpperCase())
      ? String(b.prioridad).toUpperCase()
      : 'ALTA';
    const tipoRecurrencia = RECURRENCIAS_VALIDAS.has(String(b.tipo_recurrencia || '').toUpperCase())
      ? String(b.tipo_recurrencia).toUpperCase()
      : 'PUNTUAL';
    const etiquetaCicloActual = sanitizarTexto(b.etiqueta_ciclo_actual, 160);
    const usuarioNombre = sanitizarTexto(b.usuario_nombre, 120) || 'Operador LAMDA';

    const hoyArt = await obtenerHoyArt(client);

    let intervaloDias = null;
    let umbralUrgenteDias = null;
    let limiteOperadorDias = null;
    let ultimaEjecucionFecha = null;
    let proximaAlertaFecha = null;
    let urgenteDesdeFecha = null;
    let limiteReferenciaFecha = null;

    if (tipoRecurrencia === 'CICLICO') {
      intervaloDias = enteroPositivoONull(b.intervalo_dias);
      if (!intervaloDias) {
        return res.status(400).json({ success: false, error: 'En recordatorios cíclicos debés indicar un intervalo en días (>= 1).' });
      }
      umbralUrgenteDias = enteroPositivoONull(b.umbral_urgente_dias);
      limiteOperadorDias = enteroPositivoONull(b.limite_operador_dias);

      ultimaEjecucionFecha = b.ultima_ejecucion_fecha && String(b.ultima_ejecucion_fecha).trim()
        ? String(b.ultima_ejecucion_fecha).trim()
        : hoyArt;
      if (!esFechaYmdValida(ultimaEjecucionFecha)) {
        return res.status(400).json({ success: false, error: 'Fecha base / última realización inválida (usar AAAA-MM-DD).' });
      }

      if (b.proxima_alerta_fecha && String(b.proxima_alerta_fecha).trim()) {
        proximaAlertaFecha = String(b.proxima_alerta_fecha).trim();
        if (!esFechaYmdValida(proximaAlertaFecha)) {
          return res.status(400).json({ success: false, error: 'Próxima fecha de aviso inválida (usar AAAA-MM-DD).' });
        }
      } else {
        proximaAlertaFecha = sumarDiasYmd(ultimaEjecucionFecha, intervaloDias);
      }

      if (b.urgente_desde_fecha && String(b.urgente_desde_fecha).trim()) {
        urgenteDesdeFecha = String(b.urgente_desde_fecha).trim();
        if (!esFechaYmdValida(urgenteDesdeFecha)) {
          return res.status(400).json({ success: false, error: 'Fecha de escalamiento urgente inválida (usar AAAA-MM-DD).' });
        }
      } else if (umbralUrgenteDias) {
        urgenteDesdeFecha = sumarDiasYmd(ultimaEjecucionFecha, umbralUrgenteDias);
      }

      if (b.limite_referencia_fecha && String(b.limite_referencia_fecha).trim()) {
        limiteReferenciaFecha = String(b.limite_referencia_fecha).trim();
        if (!esFechaYmdValida(limiteReferenciaFecha)) {
          return res.status(400).json({ success: false, error: 'Fecha límite de referencia inválida (usar AAAA-MM-DD).' });
        }
      } else if (limiteOperadorDias) {
        limiteReferenciaFecha = sumarDiasYmd(ultimaEjecucionFecha, limiteOperadorDias);
      }
    } else {
      proximaAlertaFecha = String(b.proxima_alerta_fecha || '').trim();
      if (!esFechaYmdValida(proximaAlertaFecha)) {
        return res.status(400).json({ success: false, error: 'Para un recordatorio puntual debés indicar una fecha de aviso válida (AAAA-MM-DD).' });
      }
      if (b.urgente_desde_fecha && String(b.urgente_desde_fecha).trim()) {
        urgenteDesdeFecha = String(b.urgente_desde_fecha).trim();
        if (!esFechaYmdValida(urgenteDesdeFecha)) {
          return res.status(400).json({ success: false, error: 'Fecha de escalamiento urgente inválida (usar AAAA-MM-DD).' });
        }
      }
      if (b.limite_referencia_fecha && String(b.limite_referencia_fecha).trim()) {
        limiteReferenciaFecha = String(b.limite_referencia_fecha).trim();
        if (!esFechaYmdValida(limiteReferenciaFecha)) {
          return res.status(400).json({ success: false, error: 'Fecha límite de referencia inválida (usar AAAA-MM-DD).' });
        }
      }
    }

    await client.query('BEGIN');
    const ins = await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos (
        codigo, titulo, recurso_detalle, instrucciones,
        categoria, prioridad, tipo_recurrencia,
        intervalo_dias, umbral_urgente_dias, limite_operador_dias,
        ultima_ejecucion_fecha, proxima_alerta_fecha, urgente_desde_fecha, limite_referencia_fecha,
        etiqueta_ciclo_actual, estado, creado_por, actualizado_por
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7,
        $8, $9, $10,
        $11::date, $12::date, $13::date, $14::date,
        $15, 'ACTIVO', $16, $16
      ) RETURNING id`,
      [
        codigo, titulo, recursoDetalle, instrucciones,
        categoria, prioridad, tipoRecurrencia,
        intervaloDias, umbralUrgenteDias, limiteOperadorDias,
        ultimaEjecucionFecha, proximaAlertaFecha, urgenteDesdeFecha, limiteReferenciaFecha,
        etiquetaCicloActual, usuarioNombre
      ]
    );

    const newId = ins.rows[0].id;
    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, fecha_efectiva, proxima_alerta_resultante, usuario_nombre, nota
      ) VALUES ($1, 'CREADO', $2::date, $3::date, $4, $5)`,
      [
        newId,
        ultimaEjecucionFecha,
        proximaAlertaFecha,
        usuarioNombre,
        tipoRecurrencia === 'CICLICO'
          ? `Alta de recordatorio cíclico cada ${intervaloDias} días${etiquetaCicloActual ? ` (${etiquetaCicloActual})` : ''}.`
          : 'Alta de recordatorio puntual de única vez.'
      ]
    );

    const item = await obtenerRecordatorioPorId(newId, client, true);
    await client.query('COMMIT');
    res.status(201).json({ success: true, data: item });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    if (error && error.code === '23505') {
      return res.status(409).json({ success: false, error: 'Ya existe un recordatorio con ese código único.' });
    }
    console.error('❌ [RECORDATORIOS-OP] Error creando recordatorio:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/sistema/recordatorios-operativos/:id
 * Edita configuración completa del recordatorio.
 */
router.put('/sistema/recordatorios-operativos/:id', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const actual = await obtenerRecordatorioPorId(id, client, false);
    if (!actual) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    const b = req.body || {};
    const titulo = b.titulo !== undefined ? sanitizarTexto(b.titulo, 160) : actual.titulo;
    if (!titulo) {
      return res.status(400).json({ success: false, error: 'El título es obligatorio.' });
    }

    const recursoDetalle = b.recurso_detalle !== undefined ? sanitizarTexto(b.recurso_detalle, 220) : actual.recurso_detalle;
    const instrucciones = b.instrucciones !== undefined ? sanitizarTexto(b.instrucciones, 2000) : actual.instrucciones;
    const categoria = b.categoria !== undefined && CATEGORIAS_VALIDAS.has(String(b.categoria).toUpperCase())
      ? String(b.categoria).toUpperCase()
      : actual.categoria;
    const prioridad = b.prioridad !== undefined && PRIORIDADES_VALIDAS.has(String(b.prioridad).toUpperCase())
      ? String(b.prioridad).toUpperCase()
      : actual.prioridad;
    const tipoRecurrencia = b.tipo_recurrencia !== undefined && RECURRENCIAS_VALIDAS.has(String(b.tipo_recurrencia).toUpperCase())
      ? String(b.tipo_recurrencia).toUpperCase()
      : actual.tipo_recurrencia;
    const etiquetaCicloActual = b.etiqueta_ciclo_actual !== undefined
      ? sanitizarTexto(b.etiqueta_ciclo_actual, 160)
      : actual.etiqueta_ciclo_actual;
    const usuarioNombre = sanitizarTexto(b.usuario_nombre, 120) || 'Operador LAMDA';

    let intervaloDias = null;
    let umbralUrgenteDias = null;
    let limiteOperadorDias = null;
    let ultimaEjecucionFecha = null;
    let proximaAlertaFecha = null;
    let urgenteDesdeFecha = null;
    let limiteReferenciaFecha = null;

    if (tipoRecurrencia === 'CICLICO') {
      intervaloDias = b.intervalo_dias !== undefined
        ? enteroPositivoONull(b.intervalo_dias)
        : actual.intervalo_dias;
      if (!intervaloDias) {
        return res.status(400).json({ success: false, error: 'En recordatorios cíclicos el intervalo en días debe ser >= 1.' });
      }
      umbralUrgenteDias = b.umbral_urgente_dias !== undefined
        ? enteroPositivoONull(b.umbral_urgente_dias)
        : actual.umbral_urgente_dias;
      limiteOperadorDias = b.limite_operador_dias !== undefined
        ? enteroPositivoONull(b.limite_operador_dias)
        : actual.limite_operador_dias;

      ultimaEjecucionFecha = b.ultima_ejecucion_fecha !== undefined
        ? (String(b.ultima_ejecucion_fecha || '').trim() || null)
        : actual.ultima_ejecucion_fecha;
      if (ultimaEjecucionFecha && !esFechaYmdValida(ultimaEjecucionFecha)) {
        return res.status(400).json({ success: false, error: 'Fecha base / última realización inválida (usar AAAA-MM-DD).' });
      }

      if (b.proxima_alerta_fecha !== undefined && String(b.proxima_alerta_fecha || '').trim()) {
        proximaAlertaFecha = String(b.proxima_alerta_fecha).trim();
        if (!esFechaYmdValida(proximaAlertaFecha)) {
          return res.status(400).json({ success: false, error: 'Próxima fecha de aviso inválida (usar AAAA-MM-DD).' });
        }
      } else if (ultimaEjecucionFecha) {
        proximaAlertaFecha = sumarDiasYmd(ultimaEjecucionFecha, intervaloDias);
      } else {
        proximaAlertaFecha = actual.proxima_alerta_fecha;
      }

      if (b.urgente_desde_fecha !== undefined) {
        const s = String(b.urgente_desde_fecha || '').trim();
        if (s && !esFechaYmdValida(s)) {
          return res.status(400).json({ success: false, error: 'Fecha de escalamiento urgente inválida.' });
        }
        urgenteDesdeFecha = s || (umbralUrgenteDias && ultimaEjecucionFecha ? sumarDiasYmd(ultimaEjecucionFecha, umbralUrgenteDias) : null);
      } else {
        urgenteDesdeFecha = actual.urgente_desde_fecha;
      }

      if (b.limite_referencia_fecha !== undefined) {
        const s = String(b.limite_referencia_fecha || '').trim();
        if (s && !esFechaYmdValida(s)) {
          return res.status(400).json({ success: false, error: 'Fecha límite de referencia inválida.' });
        }
        limiteReferenciaFecha = s || (limiteOperadorDias && ultimaEjecucionFecha ? sumarDiasYmd(ultimaEjecucionFecha, limiteOperadorDias) : null);
      } else {
        limiteReferenciaFecha = actual.limite_referencia_fecha;
      }
    } else {
      proximaAlertaFecha = b.proxima_alerta_fecha !== undefined
        ? String(b.proxima_alerta_fecha || '').trim()
        : actual.proxima_alerta_fecha;
      if (!esFechaYmdValida(proximaAlertaFecha)) {
        return res.status(400).json({ success: false, error: 'Para un recordatorio puntual debés indicar una fecha de aviso válida (AAAA-MM-DD).' });
      }
      ultimaEjecucionFecha = actual.ultima_ejecucion_fecha;
      if (b.urgente_desde_fecha !== undefined) {
        const s = String(b.urgente_desde_fecha || '').trim();
        if (s && !esFechaYmdValida(s)) {
          return res.status(400).json({ success: false, error: 'Fecha de escalamiento urgente inválida.' });
        }
        urgenteDesdeFecha = s || null;
      } else {
        urgenteDesdeFecha = actual.urgente_desde_fecha;
      }
      if (b.limite_referencia_fecha !== undefined) {
        const s = String(b.limite_referencia_fecha || '').trim();
        if (s && !esFechaYmdValida(s)) {
          return res.status(400).json({ success: false, error: 'Fecha límite de referencia inválida.' });
        }
        limiteReferenciaFecha = s || null;
      } else {
        limiteReferenciaFecha = actual.limite_referencia_fecha;
      }
    }

    await client.query('BEGIN');
    await client.query(
      `UPDATE public.sistema_recordatorios_operativos
       SET titulo = $2,
           recurso_detalle = $3,
           instrucciones = $4,
           categoria = $5,
           prioridad = $6,
           tipo_recurrencia = $7,
           intervalo_dias = $8,
           umbral_urgente_dias = $9,
           limite_operador_dias = $10,
           ultima_ejecucion_fecha = $11::date,
           proxima_alerta_fecha = $12::date,
           urgente_desde_fecha = $13::date,
           limite_referencia_fecha = $14::date,
           etiqueta_ciclo_actual = $15,
           actualizado_por = $16,
           updated_at = NOW()
       WHERE id = $1`,
      [
        id, titulo, recursoDetalle, instrucciones,
        categoria, prioridad, tipoRecurrencia,
        intervaloDias, umbralUrgenteDias, limiteOperadorDias,
        ultimaEjecucionFecha, proximaAlertaFecha, urgenteDesdeFecha, limiteReferenciaFecha,
        etiquetaCicloActual, usuarioNombre
      ]
    );

    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, fecha_efectiva, proxima_alerta_resultante, usuario_nombre, nota
      ) VALUES ($1, 'EDITADO', $2::date, $3::date, $4, $5)`,
      [
        id,
        ultimaEjecucionFecha,
        proximaAlertaFecha,
        usuarioNombre,
        sanitizarTexto(b.nota_cambio, 500) || 'Actualización de configuración del recordatorio.'
      ]
    );

    const updated = await obtenerRecordatorioPorId(id, client, true);
    await client.query('COMMIT');
    res.json({ success: true, data: updated });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('❌ [RECORDATORIOS-OP] Error actualizando recordatorio:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * PATCH /api/sistema/recordatorios-operativos/:id/estado
 * Pausa, reanuda o reactiva un recordatorio.
 */
router.patch('/sistema/recordatorios-operativos/:id/estado', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const actual = await obtenerRecordatorioPorId(id, client, false);
    if (!actual) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    const nuevoEstado = String(req.body?.estado || '').toUpperCase();
    if (!ESTADOS_VALIDOS.has(nuevoEstado)) {
      return res.status(400).json({ success: false, error: 'Estado inválido. Usar ACTIVO, PAUSADO o COMPLETADO.' });
    }

    let proximaAlerta = actual.proxima_alerta_fecha;
    if (nuevoEstado === 'ACTIVO' && req.body?.proxima_alerta_fecha && String(req.body.proxima_alerta_fecha).trim()) {
      const f = String(req.body.proxima_alerta_fecha).trim();
      if (!esFechaYmdValida(f)) {
        return res.status(400).json({ success: false, error: 'Fecha de próximo aviso inválida.' });
      }
      proximaAlerta = f;
    }

    const usuarioNombre = sanitizarTexto(req.body?.usuario_nombre, 120) || 'Operador LAMDA';
    const nota = sanitizarTexto(req.body?.nota, 500);
    const accionLog = nuevoEstado === 'PAUSADO'
      ? 'PAUSADO'
      : (nuevoEstado === 'COMPLETADO' ? 'COMPLETADO_MANUAL' : 'REACTIVADO');

    await client.query('BEGIN');
    await client.query(
      `UPDATE public.sistema_recordatorios_operativos
       SET estado = $2,
           proxima_alerta_fecha = $3::date,
           pospuesto_hasta = NULL,
           actualizado_por = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [id, nuevoEstado, proximaAlerta, usuarioNombre]
    );

    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, proxima_alerta_resultante, usuario_nombre, nota
      ) VALUES ($1, $2, $3::date, $4, $5)`,
      [
        id,
        accionLog,
        nuevoEstado === 'ACTIVO' ? proximaAlerta : null,
        usuarioNombre,
        nota || (nuevoEstado === 'PAUSADO' ? 'Recordatorio pausado manualmente.' : `Estado cambiado a ${nuevoEstado}.`)
      ]
    );

    const updated = await obtenerRecordatorioPorId(id, client, true);
    await client.query('COMMIT');
    res.json({ success: true, data: updated });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('❌ [RECORDATORIOS-OP] Error cambiando estado:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/sistema/recordatorios-operativos/:id/confirmar
 * Confirma cumplimiento:
 * - Si es CICLICO: reinicia el ciclo desde `fecha_efectiva` con sus intervalos regulares
 *   y limpia `etiqueta_ciclo_actual` (ej.: cierra la ventana corta inicial del chip Claro).
 * - Si es PUNTUAL: marca estado `COMPLETADO` y no vuelve a aparecer en la Pizarra.
 */
router.post('/sistema/recordatorios-operativos/:id/confirmar', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const hoyArt = await obtenerHoyArt(client);
    const fechaRaw = req.body?.fecha_efectiva ? String(req.body.fecha_efectiva).trim() : hoyArt;
    if (!esFechaYmdValida(fechaRaw)) {
      return res.status(400).json({ success: false, error: 'La fecha efectiva es inválida (usar AAAA-MM-DD).' });
    }
    const nota = sanitizarTexto(req.body?.nota, 500);
    const usuarioNombre = sanitizarTexto(req.body?.usuario_nombre, 120) || 'Operador LAMDA';

    await client.query('BEGIN');
    const lockRes = await client.query(
      `SELECT * FROM public.sistema_recordatorios_operativos WHERE id = $1 FOR UPDATE`,
      [id]
    );
    if (lockRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    const rec = lockRes.rows[0];
    let proximaAlertaResultante = null;
    let urgenteDesdeResultante = null;
    let limiteRefResultante = null;
    let nuevoEstado = 'COMPLETADO';

    if (rec.tipo_recurrencia === 'CICLICO') {
      const intervalo = Math.max(1, parseInt(rec.intervalo_dias || 1, 10));
      proximaAlertaResultante = sumarDiasYmd(fechaRaw, intervalo);
      urgenteDesdeResultante = rec.umbral_urgente_dias
        ? sumarDiasYmd(fechaRaw, parseInt(rec.umbral_urgente_dias, 10))
        : null;
      limiteRefResultante = rec.limite_operador_dias
        ? sumarDiasYmd(fechaRaw, parseInt(rec.limite_operador_dias, 10))
        : null;
      nuevoEstado = 'ACTIVO';

      await client.query(
        `UPDATE public.sistema_recordatorios_operativos
         SET ultima_ejecucion_fecha = $2::date,
             proxima_alerta_fecha = $3::date,
             urgente_desde_fecha = $4::date,
             limite_referencia_fecha = $5::date,
             etiqueta_ciclo_actual = NULL,
             pospuesto_hasta = NULL,
             estado = 'ACTIVO',
             veces_completado = COALESCE(veces_completado, 0) + 1,
             actualizado_por = $6,
             updated_at = NOW()
         WHERE id = $1`,
        [id, fechaRaw, proximaAlertaResultante, urgenteDesdeResultante, limiteRefResultante, usuarioNombre]
      );
    } else {
      await client.query(
        `UPDATE public.sistema_recordatorios_operativos
         SET ultima_ejecucion_fecha = $2::date,
             etiqueta_ciclo_actual = NULL,
             pospuesto_hasta = NULL,
             estado = 'COMPLETADO',
             veces_completado = COALESCE(veces_completado, 0) + 1,
             actualizado_por = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [id, fechaRaw, usuarioNombre]
      );
    }

    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, fecha_efectiva, proxima_alerta_resultante, usuario_nombre, nota
      ) VALUES ($1, 'CONFIRMADO', $2::date, $3::date, $4, $5)`,
      [
        id,
        fechaRaw,
        proximaAlertaResultante,
        usuarioNombre,
        nota || (rec.tipo_recurrencia === 'CICLICO'
          ? `Cumplimiento confirmado. Próximo ciclo reprogramado para ${proximaAlertaResultante}.`
          : 'Recordatorio puntual marcado como cumplido y cerrado.')
      ]
    );

    const updated = await obtenerRecordatorioPorId(id, client, true);
    await client.query('COMMIT');
    res.json({
      success: true,
      tipo_recurrencia: rec.tipo_recurrencia,
      nuevo_estado: nuevoEstado,
      proxima_alerta_fecha: proximaAlertaResultante,
      urgente_desde_fecha: urgenteDesdeResultante,
      limite_referencia_fecha: limiteRefResultante,
      data: updated
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('❌ [RECORDATORIOS-OP] Error confirmando cumplimiento:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/sistema/recordatorios-operativos/:id/posponer
 * Modos permitidos: '4h' | 'manana_09' | '3d' | '7d'.
 * En estado URGENTE bloquea '3d' y '7d' (HTTP 400).
 */
router.post('/sistema/recordatorios-operativos/:id/posponer', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const modo = String(req.body?.modo || '').trim();
    if (!MODOS_POSPOSICION.has(modo)) {
      return res.status(400).json({ success: false, error: 'Modo de posposición inválido. Usar 4h, manana_09, 3d o 7d.' });
    }

    const actual = await obtenerRecordatorioPorId(id, client, false);
    if (!actual) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    if (actual.estado !== 'ACTIVO') {
      return res.status(400).json({ success: false, error: 'Solo se pueden posponer recordatorios activos.' });
    }

    if (actual.es_urgente && (modo === '3d' || modo === '7d')) {
      return res.status(400).json({
        success: false,
        error: 'En estado URGENTE solo se permite posponer +4 hs o hasta mañana 09:00.'
      });
    }

    let exprPospuesto;
    let labelModo;
    if (modo === '4h') {
      exprPospuesto = `NOW() + INTERVAL '4 hours'`;
      labelModo = '+4 horas';
    } else if (modo === 'manana_09') {
      exprPospuesto = `((((NOW() AT TIME ZONE '${TZ_AR}')::date + INTERVAL '1 day') + TIME '09:00:00') AT TIME ZONE '${TZ_AR}')`;
      labelModo = 'Mañana 09:00';
    } else if (modo === '3d') {
      exprPospuesto = `((((NOW() AT TIME ZONE '${TZ_AR}')::date + INTERVAL '3 days') + TIME '09:00:00') AT TIME ZONE '${TZ_AR}')`;
      labelModo = '+3 días (09:00)';
    } else {
      exprPospuesto = `((((NOW() AT TIME ZONE '${TZ_AR}')::date + INTERVAL '7 days') + TIME '09:00:00') AT TIME ZONE '${TZ_AR}')`;
      labelModo = '+7 días (09:00)';
    }

    const usuarioNombre = sanitizarTexto(req.body?.usuario_nombre, 120) || 'Operador LAMDA';
    const nota = sanitizarTexto(req.body?.nota, 500);

    await client.query('BEGIN');
    const upd = await client.query(
      `UPDATE public.sistema_recordatorios_operativos
       SET pospuesto_hasta = ${exprPospuesto},
           actualizado_por = $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING pospuesto_hasta`,
      [id, usuarioNombre]
    );

    const pospuestoHasta = upd.rows[0].pospuesto_hasta;
    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, pospuesto_hasta_resultante, usuario_nombre, nota
      ) VALUES ($1, 'POSPUESTO', $2, $3, $4)`,
      [id, pospuestoHasta, usuarioNombre, nota || `Aviso pospuesto: ${labelModo}.`]
    );

    const updated = await obtenerRecordatorioPorId(id, client, true);
    await client.query('COMMIT');
    res.json({ success: true, modo, pospuesto_hasta: pospuestoHasta, data: updated });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('❌ [RECORDATORIOS-OP] Error posponiendo recordatorio:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * POST /api/sistema/recordatorios-operativos/:id/reactivar-aviso
 * Limpia `pospuesto_hasta` para volver a mostrar el aviso ahora mismo en la Pizarra.
 */
router.post('/sistema/recordatorios-operativos/:id/reactivar-aviso', async (req, res) => {
  const client = await pool.connect();
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const actual = await obtenerRecordatorioPorId(id, client, false);
    if (!actual) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }

    const usuarioNombre = sanitizarTexto(req.body?.usuario_nombre, 120) || 'Operador LAMDA';
    await client.query('BEGIN');
    await client.query(
      `UPDATE public.sistema_recordatorios_operativos
       SET pospuesto_hasta = NULL,
           actualizado_por = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [id, usuarioNombre]
    );
    await client.query(
      `INSERT INTO public.sistema_recordatorios_operativos_log (
        recordatorio_id, accion, usuario_nombre, nota
      ) VALUES ($1, 'REACTIVADO', $2, 'Posposición quitada manualmente para mostrar el aviso en la Pizarra.')`,
      [id, usuarioNombre]
    );
    const updated = await obtenerRecordatorioPorId(id, client, true);
    await client.query('COMMIT');
    res.json({ success: true, data: updated });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    console.error('❌ [RECORDATORIOS-OP] Error reactivando aviso:', error);
    res.status(500).json({ success: false, error: error.message });
  } finally {
    client.release();
  }
});

/**
 * DELETE /api/sistema/recordatorios-operativos/:id
 */
router.delete('/sistema/recordatorios-operativos/:id', async (req, res) => {
  try {
    await asegurarEsquemaRecordatoriosOperativos();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id < 1) {
      return res.status(400).json({ success: false, error: 'ID inválido.' });
    }

    const del = await pool.query(
      `DELETE FROM public.sistema_recordatorios_operativos WHERE id = $1 RETURNING id, titulo`,
      [id]
    );
    if (del.rowCount === 0) {
      return res.status(404).json({ success: false, error: 'Recordatorio no encontrado.' });
    }
    res.json({ success: true, deleted: del.rows[0] });
  } catch (error) {
    console.error('❌ [RECORDATORIOS-OP] Error eliminando recordatorio:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

module.exports = router;
