#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral en Laboratorio del Blindaje de Edición de Pedidos B2B (4 Capas)
 * -------------------------------------------------------------------------------------
 * - Test 1 (Capa 1): Matriz completa de esPedidoEditableEnPortal / obtenerMotivoBloqueoEdicionPedido
 * - Test 2 (Capa 2): Ejecución SQL real de supabase_migration/49_b2b_pedidos_inmutabilidad_y_rls_hardening.sql
 *                    dentro de una transacción aislada (BEGIN ... ROLLBACK) sobre un esquema de prueba
 *                    en etiquetas_pruebas (sin dejar ningún objeto ni dato residual).
 * - Test 3 (Capa 3): mapLocalStatusToSupabase, debeAutoRestaurarInmune, esPresupuestoInmuneACancelacionRemota
 *                    y verificarBloqueoPorReemplazoInmune contra datos reales de etiquetas_pruebas.
 * - Test 4 (Capa 4): esFacturaBloqueantePresupuesto contra estados locales/ARCA y sobre #8234980 en etiquetas_pruebas.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { Pool } = require('pg');

const {
  mapLocalStatusToSupabase,
  esPresupuestoInmuneACancelacionRemota,
  debeAutoRestaurarInmune
} = require('../src/actualizaPrecios/syncB2BEstados');
const {
  normalizarFingerprintItems,
  verificarBloqueoPorReemplazoInmune
} = require('../src/actualizaPrecios/syncB2BPedidos');
const {
  esFacturaBloqueantePresupuesto
} = require('../src/presupuestos/controllers/presupuestosWrite');

const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'etiquetas_pruebas',
  password: process.env.DB_PASSWORD || 'taKionga',
  port: parseInt(process.env.DB_PORT || '5432', 10)
});

async function testCapa1EditabilidadPortal() {
  const modUrl = pathToFileURL(path.resolve(__dirname, '../b2b-portal/src/utils/pedidoEditabilidad.js')).href;
  const {
    esPedidoEditableEnPortal,
    obtenerMotivoBloqueoEdicionPedido,
    getStepIndexPedido
  } = await import(modUrl);

  const editables = [
    { estado: 'Borrador', facturado: false, bloqueado_edicion: false },
    { estado: 'Pendiente', facturado: false, bloqueado_edicion: false },
    { estado: 'Standby', facturado: false, bloqueado_edicion: false },
    { estado: 'Sin Confirmar', facturado: false, bloqueado_edicion: false },
    { estado: 'Archivado', facturado: false, bloqueado_edicion: false },
    { estado: 'En Preparacion', facturado: false, bloqueado_edicion: false },
    { estado: 'En Preparación', facturado: false, bloqueado_edicion: false },
    { estado: 'En Preparacion', facturado: null, bloqueado_edicion: undefined }
  ];
  for (const p of editables) {
    assert.strictEqual(esPedidoEditableEnPortal(p), true, `Debería ser editable: ${JSON.stringify(p)}`);
    assert.strictEqual(getStepIndexPedido(p.estado), 1, `Step 1 esperado para ${p.estado}`);
  }

  const bloqueados = [
    { estado: 'En Proceso', facturado: false, bloqueado_edicion: false },
    { estado: 'Listo para Entregar', facturado: false, bloqueado_edicion: false },
    { estado: 'Listo para retirar', facturado: false, bloqueado_edicion: false },
    { estado: 'En ruta', facturado: false, bloqueado_edicion: false },
    { estado: 'Entregado', facturado: false, bloqueado_edicion: false },
    { estado: 'Reclamado', facturado: false, bloqueado_edicion: false },
    { estado: 'En Preparacion', facturado: true, bloqueado_edicion: false },
    { estado: 'En Preparacion', facturado: false, bloqueado_edicion: true },
    { estado: 'Pendiente', facturado: false, bloqueado_edicion: true },
    { estado: 'CANCELLED', facturado: false, bloqueado_edicion: false },
    { estado: 'Cancelado', facturado: false, bloqueado_edicion: false },
    { estado: 'Eliminado', facturado: false, bloqueado_edicion: false },
    null
  ];
  for (const p of bloqueados) {
    assert.strictEqual(esPedidoEditableEnPortal(p), false, `Debería estar bloqueado: ${JSON.stringify(p)}`);
    const motivo = obtenerMotivoBloqueoEdicionPedido(p);
    assert.ok(motivo && motivo.length > 5, `Motivo vacío para ${JSON.stringify(p)}`);
  }

  assert.strictEqual(getStepIndexPedido('En Proceso'), 2);
  assert.strictEqual(getStepIndexPedido('Listo para Entregar'), 3);
  assert.strictEqual(getStepIndexPedido('Listo para retirar'), 4);
  assert.strictEqual(getStepIndexPedido('En ruta'), 4);
  assert.strictEqual(getStepIndexPedido('Entregado'), 5);
  assert.strictEqual(getStepIndexPedido('Reclamado'), 5);

  console.log('✅ Test 1 (Capa 1 — Matriz editabilidad Portal B2B): OK');
}

async function testCapa2MigracionSqlReal() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Crear entorno espejo mínimo de Supabase (auth.jwt(), roles anon/authenticated/service_role, tablas en esquema temporal)
    await client.query(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await client.query(`
      CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
        SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
      $$;
    `);
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END $$;
    `);

    await client.query(`
      CREATE TABLE public.clientes_b2b_pedidos_cabecera (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        cliente_id text NOT NULL,
        fecha_pedido timestamptz DEFAULT now(),
        estado text NOT NULL DEFAULT 'Borrador',
        subtotal numeric NOT NULL DEFAULT 0.00,
        descuento numeric NOT NULL DEFAULT 0.00,
        total numeric NOT NULL DEFAULT 0.00,
        observaciones text,
        sync_estado text NOT NULL DEFAULT 'Pendiente',
        sync_mensaje text,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now(),
        iva numeric DEFAULT 0.00,
        facturado boolean DEFAULT false,
        es_edicion boolean DEFAULT false,
        recibido_por_nombre text,
        recibido_por_apellido text,
        recibido_por_telefono text,
        recibido_fecha timestamptz,
        motivo_reclamo_recepcion text,
        foto_reclamo_1 text,
        foto_reclamo_2 text,
        comentarios_recepcion text,
        reclamado_fecha timestamptz,
        entregado_chofer_nombre text,
        entregado_chofer_fecha timestamptz
      );
      ALTER TABLE public.clientes_b2b_pedidos_cabecera ENABLE ROW LEVEL SECURITY;

      CREATE TABLE public.clientes_b2b_pedidos_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        pedido_id uuid NOT NULL REFERENCES public.clientes_b2b_pedidos_cabecera(id) ON DELETE CASCADE,
        producto_codigo text NOT NULL,
        producto_descripcion text NOT NULL,
        cantidad numeric NOT NULL,
        precio_unitario numeric NOT NULL,
        subtotal numeric NOT NULL,
        created_at timestamptz DEFAULT now(),
        cantidad_recibida numeric,
        motivo_incidencia text,
        comentarios text
      );
      ALTER TABLE public.clientes_b2b_pedidos_items ENABLE ROW LEVEL SECURITY;

      -- Políticas legacy inseguras de Migración 17 + básicas SELECT/INSERT
      CREATE POLICY "Permitir actualizacion publica de recepcion por UUID"
        ON public.clientes_b2b_pedidos_cabecera FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
      CREATE POLICY "Permitir actualizacion anonima de items por UUID"
        ON public.clientes_b2b_pedidos_items FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
      CREATE POLICY "Select cabecera" ON public.clientes_b2b_pedidos_cabecera FOR SELECT TO anon, authenticated USING (true);
      CREATE POLICY "Select items" ON public.clientes_b2b_pedidos_items FOR SELECT TO anon, authenticated USING (true);
      CREATE POLICY "Insert cabecera" ON public.clientes_b2b_pedidos_cabecera FOR INSERT TO authenticated WITH CHECK (true);
      CREATE POLICY "Insert items" ON public.clientes_b2b_pedidos_items FOR INSERT TO authenticated WITH CHECK (true);

      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
      GRANT EXECUTE ON FUNCTION auth.jwt() TO anon, authenticated, service_role;
      GRANT SELECT, INSERT, UPDATE ON public.clientes_b2b_pedidos_cabecera TO anon, authenticated, service_role;
      GRANT SELECT, INSERT, UPDATE ON public.clientes_b2b_pedidos_items TO anon, authenticated, service_role;
    `);

    // Insertar fixtures antes de aplicar Migración 49 para probar backfill
    const ins = await client.query(`
      INSERT INTO public.clientes_b2b_pedidos_cabecera (cliente_id, estado, facturado, total, subtotal)
      VALUES
        ('CB-TEST', 'En Preparacion', false, 1000, 1000),
        ('CB-TEST', 'En Proceso', false, 2000, 2000),
        ('CB-TEST', 'Listo para retirar', true, 3000, 3000),
        ('CB-TEST', 'Listo para Entregar', false, 4000, 4000),
        ('CB-TEST', 'En ruta', false, 5000, 5000),
        ('CB-TEST', 'Entregado', true, 6000, 6000)
      RETURNING id, estado, facturado
    `);
    const byEst = Object.fromEntries(ins.rows.map(r => [r.estado, r.id]));

    const itemRes = await client.query(`
      INSERT INTO public.clientes_b2b_pedidos_items (pedido_id, producto_codigo, producto_descripcion, cantidad, precio_unitario, subtotal)
      VALUES ($1, 'SKU1', 'Prod 1', 2, 2000, 4000)
      RETURNING id
    `, [byEst['Listo para Entregar']]);
    const itemListoId = itemRes.rows[0].id;

    // Aplicar migración 49 verbatim
    const migSql = fs.readFileSync(
      path.resolve(__dirname, '../supabase_migration/49_b2b_pedidos_inmutabilidad_y_rls_hardening.sql'),
      'utf8'
    );
    await client.query(migSql);

    // A) Verificar eliminación de políticas USING (true)
    const pols = await client.query(`
      SELECT tablename, policyname, qual, with_check
        FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('clientes_b2b_pedidos_cabecera', 'clientes_b2b_pedidos_items')
         AND cmd = 'UPDATE'
    `);
    assert.ok(!pols.rows.some(r => r.qual === 'true' || r.with_check === 'true'), 'Quedó una política UPDATE USING(true)');
    assert.ok(!pols.rows.some(r => r.policyname === 'Permitir actualizacion publica de recepcion por UUID'));
    assert.ok(!pols.rows.some(r => r.policyname === 'Permitir actualizacion anonima de items por UUID'));

    // B) Verificar backfill de bloqueado_edicion
    const bf = await client.query(`SELECT estado, bloqueado_edicion FROM public.clientes_b2b_pedidos_cabecera WHERE cliente_id = 'CB-TEST'`);
    const bfMap = Object.fromEntries(bf.rows.map(r => [r.estado, r.bloqueado_edicion]));
    assert.strictEqual(bfMap['En Preparacion'], false);
    assert.strictEqual(bfMap['En Proceso'], true);
    assert.strictEqual(bfMap['Listo para retirar'], true);
    assert.strictEqual(bfMap['Listo para Entregar'], true);
    assert.strictEqual(bfMap['En ruta'], true);
    assert.strictEqual(bfMap['Entregado'], true);

    // C) Como authenticated CB-TEST: reemplazar atómicamente pedido 'En Preparacion' -> OK
    await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({
      role: 'authenticated',
      app_metadata: { cliente_id: 'CB-TEST', rol: 'Dueno', permisos: ['compras'] }
    })]);
    await client.query('SET LOCAL ROLE authenticated');

    const repOk = await client.query(`
      SELECT * FROM public.b2b_reemplazar_pedido_portal($1, 1500, 0, 1500, 'edit ok', null, $2::jsonb)
    `, [
      byEst['En Preparacion'],
      JSON.stringify([{ producto_codigo: 'SKU2', producto_descripcion: 'Prod 2', cantidad: 1, precio_unitario: 1500, subtotal: 1500 }])
    ]);
    assert.strictEqual(repOk.rows[0].es_edicion, true);
    assert.strictEqual(repOk.rows[0].reemplaza_pedido_id, byEst['En Preparacion']);

    const checkOld = await client.query(`SELECT estado FROM public.clientes_b2b_pedidos_cabecera WHERE id = $1`, [byEst['En Preparacion']]);
    assert.strictEqual(checkOld.rows[0].estado, 'CANCELLED');

    // D) Como authenticated CB-TEST: bloquear UPDATE CANCELLED directo y RPC sobre todos los estados bloqueados/facturados
    const lockedIds = [
      byEst['En Proceso'],
      byEst['Listo para retirar'],
      byEst['Listo para Entregar'],
      byEst['En ruta'],
      byEst['Entregado']
    ];
    const countBefore = Number((await client.query(`SELECT COUNT(*) AS c FROM public.clientes_b2b_pedidos_cabecera`)).rows[0].c);

    for (const lid of lockedIds) {
      // Intento de UPDATE directo a CANCELLED
      await client.query('SAVEPOINT sp_upd');
      let updFailedOrZero = false;
      try {
        const u = await client.query(`UPDATE public.clientes_b2b_pedidos_cabecera SET estado = 'CANCELLED' WHERE id = $1`, [lid]);
        if (u.rowCount === 0) updFailedOrZero = true;
      } catch (e) {
        assert.ok(e.message.includes('PEDIDO_BLOQUEADO_INMUTABLE'), `Error inesperado UPDATE: ${e.message}`);
        updFailedOrZero = true;
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_upd');
      assert.strictEqual(updFailedOrZero, true, `No debía permitir CANCELLED sobre ${lid}`);

      // Intento de RPC reemplazo
      await client.query('SAVEPOINT sp_rpc');
      let rpcBlocked = false;
      try {
        await client.query(`
          SELECT * FROM public.b2b_reemplazar_pedido_portal($1, 999, 0, 999, 'hack', null, $2::jsonb)
        `, [lid, JSON.stringify([{ producto_codigo: 'X', producto_descripcion: 'X', cantidad: 1, precio_unitario: 999, subtotal: 999 }])]);
      } catch (e) {
        assert.ok(e.message.includes('PEDIDO_BLOQUEADO_INMUTABLE'), `Error inesperado RPC: ${e.message}`);
        rpcBlocked = true;
      }
      await client.query('ROLLBACK TO SAVEPOINT sp_rpc');
      assert.strictEqual(rpcBlocked, true, `RPC no debía permitir reemplazar ${lid}`);
    }

    const countAfter = Number((await client.query(`SELECT COUNT(*) AS c FROM public.clientes_b2b_pedidos_cabecera`)).rows[0].c);
    assert.strictEqual(countAfter, countBefore, 'Se crearon pedidos duplicados pese al bloqueo');

    // E) Como anon: RPCs de recepción/reclamo QR funcionan, y UPDATE legacy solo permite recepción pura
    await client.query(`SELECT set_config('request.jwt.claims', '{"role":"anon"}', true)`);
    await client.query('SET LOCAL ROLE anon');

    const qrOk = await client.query(`SELECT public.b2b_registrar_recepcion_qr($1, 'Juan', 'Perez', '2211234567') AS res`, [byEst['En ruta']]);
    assert.strictEqual(qrOk.rows[0].res.estado, 'Entregado');

    const recOk = await client.query(`
      SELECT public.b2b_registrar_reclamo_qr($1, 'Ana', 'Gomez', '2219999999', 'Faltante', null, null, 'Falto 1', $2::jsonb) AS res
    `, [byEst['Listo para Entregar'], JSON.stringify([{ id: itemListoId, cantidad_recibida: 1, motivo_incidencia: 'Faltante', comentarios: 'Falto 1' }])]);
    assert.strictEqual(recOk.rows[0].res.estado, 'Reclamado');
    assert.strictEqual(recOk.rows[0].res.items_actualizados, 1);

    // Intento anon legacy de alterar total en pedido despachado -> bloqueado por trigger
    await client.query('SAVEPOINT sp_anon_hack');
    let anonHackBlocked = false;
    try {
      await client.query(`UPDATE public.clientes_b2b_pedidos_cabecera SET estado = 'Entregado', recibido_por_nombre = 'Test', total = 1 WHERE id = $1`, [byEst['Listo para retirar']]);
    } catch (e) {
      assert.ok(e.message.includes('PEDIDO_BLOQUEADO_INMUTABLE'));
      anonHackBlocked = true;
    }
    await client.query('ROLLBACK TO SAVEPOINT sp_anon_hack');
    assert.strictEqual(anonHackBlocked, true);

    // Intento anon legacy de alterar cantidad de ítem -> bloqueado por trigger
    await client.query('SAVEPOINT sp_anon_item');
    let anonItemBlocked = false;
    try {
      await client.query(`UPDATE public.clientes_b2b_pedidos_items SET cantidad = 999 WHERE id = $1`, [itemListoId]);
    } catch (e) {
      assert.ok(e.message.includes('PEDIDO_BLOQUEADO_INMUTABLE'));
      anonItemBlocked = true;
    }
    await client.query('ROLLBACK TO SAVEPOINT sp_anon_item');
    assert.strictEqual(anonItemBlocked, true);

    // F) Como anon legacy puro (compatibilidad con QR abierto antes del deploy): UPDATE recepción válida OK
    const legacyQr = await client.query(`
      UPDATE public.clientes_b2b_pedidos_cabecera
         SET estado = 'Entregado', recibido_por_nombre = 'Carlos', recibido_fecha = now()
       WHERE id = $1
    `, [byEst['Listo para retirar']]);
    assert.strictEqual(legacyQr.rowCount, 1);

    // G) service_role puede modificar sin restricciones
    await client.query('RESET ROLE');
    await client.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await client.query('SET LOCAL ROLE service_role');
    const srvUpd = await client.query(`
      UPDATE public.clientes_b2b_pedidos_cabecera
         SET estado = 'Listo para retirar', bloqueado_edicion = true
       WHERE id = $1
    `, [byEst['Listo para retirar']]);
    assert.strictEqual(srvUpd.rowCount, 1);

    await client.query('RESET ROLE');
    await client.query('ROLLBACK');
    console.log('✅ Test 2 (Capa 2 — Migración 49 SQL real: RLS + triggers + 3 RPCs): OK');
  } catch (err) {
    try { await client.query('RESET ROLE'); } catch (_) {}
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

async function testCapa3SyncBidireccional() {
  // Mapeo de estados
  assert.strictEqual(
    mapLocalStatusToSupabase({ estado: 'Facturado', secuencia: 'Retira_Deposito', estado_logistico: 'PENDIENTE', activo: true }),
    'Listo para retirar'
  );
  assert.strictEqual(
    mapLocalStatusToSupabase({ estado: 'Presupuesto/Orden', secuencia: 'Imprimir', tiene_snapshot_impresion: true, activo: true }),
    'En Proceso'
  );
  assert.strictEqual(
    mapLocalStatusToSupabase({ estado: 'Facturado', secuencia: 'Retira_Deposito', estado_logistico: 'ENTREGADO_DEPOSITO', activo: true }),
    'Entregado'
  );
  assert.strictEqual(
    mapLocalStatusToSupabase({ estado: 'Presupuesto/Orden', secuencia: 'Imprimir', tiene_snapshot_impresion: false, activo: true }),
    'En Preparacion'
  );

  // debeAutoRestaurarInmune
  assert.strictEqual(debeAutoRestaurarInmune({ id: 1, activo: true, archivado: false, estado: 'Facturado', factura_id: 556 }), true);
  assert.strictEqual(debeAutoRestaurarInmune({ id: 2, activo: false, archivado: false, estado: 'Anulado', factura_id: 556 }), false);
  assert.strictEqual(debeAutoRestaurarInmune({ id: 3, activo: true, archivado: true, estado: 'Facturado', factura_id: 556 }), false);
  assert.strictEqual(debeAutoRestaurarInmune({ id: 4, activo: true, archivado: false, estado: 'Presupuesto/Orden', secuencia: 'Imprimir' }), false);

  // Fingerprint
  const fpA = normalizarFingerprintItems([{ mappedCode: 'apnx2', cantidad: 1 }, { mappedCode: 'GDFX1', cantidad: 1 }]);
  const fpB = normalizarFingerprintItems([{ articulo: 'GDFX1', cantidad: '1.00' }, { articulo: 'APNx2', cantidad: '1' }]);
  assert.strictEqual(fpA, fpB);

  // Pruebas contra datos reales de #8234980 y #8234984 en etiquetas_pruebas
  const client = await pool.connect();
  try {
    // 1) Bloqueo explícito por reemplaza_pedido_id apuntando a #8234980
    const chk1 = await verificarBloqueoPorReemplazoInmune(
      client,
      { reemplaza_pedido_id: '2ccb8d31-7c83-45c4-bb10-0aec4419a4af', es_edicion: true },
      '0387',
      [{ mappedCode: 'CCW4X2', cantidad: 1 }]
    );
    assert.strictEqual(chk1.bloquear, true);
    assert.strictEqual(Number(chk1.originalId), 8234980);

    // 2) Bloqueo por huella exacta desde caché antigua (es_edicion=true sin reemplaza_pedido_id)
    const dets980 = await client.query(`SELECT articulo AS "mappedCode", cantidad FROM public.presupuestos_detalles WHERE id_presupuesto = 8234980`);
    const chk2 = await verificarBloqueoPorReemplazoInmune(
      client,
      { es_edicion: true },
      '0387',
      dets980.rows
    );
    assert.strictEqual(chk2.bloquear, true);
    assert.strictEqual(Number(chk2.originalId), 8234980);

    // 3) Paso libre para pedido complementario nuevo (TSEx5 + HSX5, es_edicion=false)
    const dets984 = await client.query(`SELECT articulo AS "mappedCode", cantidad FROM public.presupuestos_detalles WHERE id_presupuesto = 8234984`);
    const chk3 = await verificarBloqueoPorReemplazoInmune(
      client,
      { es_edicion: false },
      '0387',
      dets984.rows
    );
    assert.strictEqual(chk3.bloquear, false);

    // 4) Paso libre para reemplazo sobre pedido editable (#8234984 en Imprimir sin snapshot/factura)
    const chk4 = await verificarBloqueoPorReemplazoInmune(
      client,
      { reemplaza_pedido_id: '2cc1ec8a-f489-42ce-a81f-5fee44341e44', es_edicion: true },
      '0387',
      dets984.rows
    );
    assert.strictEqual(chk4.bloquear, false);

    console.log('✅ Test 3 (Capa 3 — Sync bidireccional y bloqueo anti-duplicado): OK');
  } finally {
    client.release();
  }
}

async function testCapa4BloqueoFiscalInterno() {
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'APROBADA_LOCAL', cae: null }), true);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'APROBADA', cae: null }), true);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'EMITIDA', cae: null }), true);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'COMPLETADA', cae: null }), true);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'BORRADOR', cae: '79999123456' }), true);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'BORRADOR', cae: null }), false);
  assert.strictEqual(esFacturaBloqueantePresupuesto({ estado: 'RECHAZADA', cae: null }), false);
  assert.strictEqual(esFacturaBloqueantePresupuesto(null), false);

  const res = await pool.query(`SELECT id, estado, cae FROM public.factura_facturas WHERE presupuesto_id = 8234980 LIMIT 1`);
  assert.strictEqual(res.rows.length, 1);
  assert.strictEqual(esFacturaBloqueantePresupuesto(res.rows[0]), true);

  console.log('✅ Test 4 (Capa 4 — Bloqueo fiscal interno y ARCA en Presupuestos): OK');
}

async function main() {
  try {
    await testCapa1EditabilidadPortal();
    await testCapa2MigracionSqlReal();
    await testCapa3SyncBidireccional();
    await testCapa4BloqueoFiscalInterno();
    console.log('\n🎉 TODAS LAS PRUEBAS DEL BLINDAJE DE PEDIDOS B2B (4 CAPAS) PASARON EN LABORATORIO.');
  } finally {
    await pool.end().catch(() => {});
  }
}

main().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('❌ Falló la verificación:', err);
  process.exit(1);
});
