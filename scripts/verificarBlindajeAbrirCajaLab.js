#!/usr/bin/env node
'use strict';

/**
 * Verificación Integral en Laboratorio del Blindaje de Abrecajas (Bloque B)
 * -------------------------------------------------------------------------
 * Verifica contra `etiquetas_pruebas` (sin dejar residuos):
 *  1. Caso real de hoy: NCELCH2x6 (12 kg Cuarto) -> NMELCHx10 (10 kg Mariposa) x2 -> bloqueado (HTTP 400).
 *  2. Exceso de kilos en mismo producto: NMELCHx10 -> NMELCHx5 x3 (15 kg) -> CONSERVACION_KILOS_EXCEDIDA (HTTP 400).
 *  3. Destino >= origen: NMELCHx5 -> NMELCHx10 x1 -> PESO_DESTINO_INVALIDO (HTTP 400).
 *  4. Mismo SKU: NMELCHx10 -> NMELCHx10 -> MISMO_ARTICULO.
 *  5. Distinto principal: NCELCH2x6 (Nuez) -> ATX150 (Almendra) -> PRODUCTO_PRINCIPAL_INCOMPATIBLE.
 *  6. Advertencia de merma: NMELCHx10 -> NMELCHx5 x1 (5 kg) -> ok: true, warning.
 *  7. Todos los packs/aperturas legítimas reales de etiquetas_pruebas -> ok: true.
 *  8. ensureTablaAprendizaje ancla (NMELCHx10, NMELCHx5, es_canonico=true), limpia pares inválidos
 *     y obtenerCatalogoAbrirCaja expone lote_id_corto_uuid='FE27D823' y es_canonico=true.
 *  9. registrarAperturaCaja imputa correctamente al destino LCX23AYN usando lote 'FE27D823'
 *     (y revierte todo al finalizar para dejar etiquetas_pruebas idéntica).
 */

const assert = require('assert');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const pool = require('../src/produccion/config/database');
const { validarCompatibilidadApertura } = require('../src/produccion/utils/abrirCajaValidacion');
const {
  ensureTablaAprendizaje,
  obtenerCatalogoAbrirCaja,
  registrarAperturaCaja
} = require('../src/produccion/controllers/abrirCaja');

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

async function fetchBunkerMap(skus) {
  const r = await pool.query(`
    SELECT BTRIM(articulo_id) AS articulo_id, descripcion_generada, kilos_unidad, propiedades_dinamicas, es_pack, pack_unidades, pack_hijo_codigo
    FROM public.bunker_articulos
    WHERE BTRIM(articulo_id) = ANY($1)
  `, [skus]);
  return new Map(r.rows.map(row => [row.articulo_id, row]));
}

async function main() {
  // Candado de seguridad: solo Laboratorio
  const dbCheck = await pool.query('SELECT current_database() AS db');
  const dbName = dbCheck.rows[0].db;
  assert.strictEqual(dbName, 'etiquetas_pruebas', `Este test solo puede correr en etiquetas_pruebas, actual=${dbName}`);

  const skus = ['NCELCH2x6', 'NMELCHx10', 'NMELCHx5', 'NCBEAM2X5', 'NCECAMX5', 'NMAMAF2X5', 'NMALX5', 'AT10X150', 'ATX150', 'GDF5x1', 'GDFX1', 'EMB-2WG4XI', 'EMB-W2DGA9'];
  const bMap = await fetchBunkerMap(skus);

  // 1. Caso real de hoy: NCELCH2x6 (Cuarto 12kg) -> NMELCHx10 (Mariposa 10kg) x2
  const v1 = validarCompatibilidadApertura(bMap.get('NCELCH2x6'), bMap.get('NMELCHx10'), 2);
  assert.strictEqual(v1.ok, false);
  assert.strictEqual(v1.codigo, 'ATRIBUTO_BUNKER_INCOMPATIBLE');
  assert.strictEqual(v1.eje, 'tratamiento');

  const res1 = mockRes();
  await registrarAperturaCaja({
    body: { codigo_caja: 'NCELCH2x6', codigo_unidad: 'NMELCHx10', cantidad_cajas: 1, unidades_por_caja: 2, usuario_id: 7, lote: 'LK3RHEJS' }
  }, res1);
  assert.strictEqual(res1.statusCode, 400);
  assert.strictEqual(res1.body.error, 'ATRIBUTO_BUNKER_INCOMPATIBLE');
  console.log('✅ Test 1 (Caso real NCELCH2x6 -> NMELCHx10 x2 bloqueado HTTP 400): OK');

  // 2. Exceso de kilos en mismo producto: NMELCHx10 (10kg) -> NMELCHx5 (5kg) x3 = 15kg
  const v2 = validarCompatibilidadApertura(bMap.get('NMELCHx10'), bMap.get('NMELCHx5'), 3);
  assert.strictEqual(v2.ok, false);
  assert.strictEqual(v2.codigo, 'CONSERVACION_KILOS_EXCEDIDA');

  const res2 = mockRes();
  await registrarAperturaCaja({
    body: { codigo_caja: 'NMELCHx10', codigo_unidad: 'NMELCHx5', cantidad_cajas: 1, unidades_por_caja: 3, usuario_id: 7, lote: 'FE27D823' }
  }, res2);
  assert.strictEqual(res2.statusCode, 400);
  assert.strictEqual(res2.body.error, 'CONSERVACION_KILOS_EXCEDIDA');
  console.log('✅ Test 2 (Conservación de kilos excedida NMELCHx10 -> 3x NMELCHx5 HTTP 400): OK');

  // 3. Destino >= origen: NMELCHx5 -> NMELCHx10 x1
  const v3 = validarCompatibilidadApertura(bMap.get('NMELCHx5'), bMap.get('NMELCHx10'), 1);
  assert.strictEqual(v3.ok, false);
  assert.strictEqual(v3.codigo, 'PESO_DESTINO_INVALIDO');

  const res3 = mockRes();
  await registrarAperturaCaja({
    body: { codigo_caja: 'NMELCHx5', codigo_unidad: 'NMELCHx10', cantidad_cajas: 1, unidades_por_caja: 1, usuario_id: 7, lote: 'TEST' }
  }, res3);
  assert.strictEqual(res3.statusCode, 400);
  assert.strictEqual(res3.body.error, 'PESO_DESTINO_INVALIDO');
  console.log('✅ Test 3 (Destino >= origen NMELCHx5 -> NMELCHx10 bloqueado HTTP 400): OK');

  // 4. Mismo SKU
  const v4 = validarCompatibilidadApertura(bMap.get('NMELCHx10'), bMap.get('NMELCHx10'), 2);
  assert.strictEqual(v4.ok, false);
  assert.strictEqual(v4.codigo, 'MISMO_ARTICULO');
  console.log('✅ Test 4 (Mismo SKU bloqueado): OK');

  // 5. Distinto producto principal
  const v5 = validarCompatibilidadApertura(bMap.get('NCELCH2x6'), bMap.get('ATX150'), 1);
  assert.strictEqual(v5.ok, false);
  assert.strictEqual(v5.codigo, 'PRODUCTO_PRINCIPAL_INCOMPATIBLE');
  console.log('✅ Test 5 (Distinto artículo principal Nuez -> Almendra bloqueado): OK');

  // 6. Advertencia de merma: NMELCHx10 -> NMELCHx5 x1 (5kg < 9.5kg)
  const v6 = validarCompatibilidadApertura(bMap.get('NMELCHx10'), bMap.get('NMELCHx5'), 1);
  assert.strictEqual(v6.ok, true);
  assert.strictEqual(v6.nivel, 'warning');
  assert.strictEqual(v6.codigo, 'MERMA_KILOS_ADVERTENCIA');
  console.log('✅ Test 6 (Advertencia de merma no bloqueante): OK');

  // 7. Todos los packs/aperturas legítimas reales de etiquetas_pruebas
  const legitimos = [
    ['NMELCHx10', 'NMELCHx5', 2],
    ['NCBEAM2X5', 'NCECAMX5', 2],
    ['NMAMAF2X5', 'NMALX5', 2],
    ['AT10X150', 'ATX150', 10],
    ['GDF5x1', 'GDFX1', 5],
    ['EMB-2WG4XI', 'EMB-W2DGA9', 96]
  ];
  for (const [cajaSku, unidSku, u] of legitimos) {
    const c = bMap.get(cajaSku);
    const un = bMap.get(unidSku);
    if (!c || !un) continue;
    const vr = validarCompatibilidadApertura(c, un, u);
    assert.strictEqual(vr.ok, true, `Debía permitir ${cajaSku} -> ${u}x ${unidSku}, obtuvo ${JSON.stringify(vr)}`);
  }
  console.log('✅ Test 7 (Packs y aperturas legítimas reales): OK');

  // 8. ensureTablaAprendizaje: inyectar par inválido temporal -> debe limpiarlo y anclar NMELCHx10->NMELCHx5 canónico
  await pool.query(`
    INSERT INTO public.abrir_caja_aprendizaje (codigo_caja, codigo_unidad, unidades_por_caja, veces_usado, es_canonico, ultima_apertura)
    VALUES ('NCELCH2x6', 'NMELCHx10', 2, 1, false, NOW())
    ON CONFLICT (codigo_caja, codigo_unidad) DO UPDATE SET es_canonico = false
  `);
  // Forzar re-ejecución de ensureTablaAprendizaje sobre el pool real pasando una referencia distinta
  await ensureTablaAprendizaje({ query: (...args) => pool.query(...args) });

  const aprRes = await pool.query(`SELECT codigo_caja, codigo_unidad, unidades_por_caja, es_canonico FROM public.abrir_caja_aprendizaje`);
  assert.ok(!aprRes.rows.some(r => r.codigo_caja === 'NCELCH2x6' && r.codigo_unidad === 'NMELCHx10'), 'No depuró regla inválida NCELCH2x6->NMELCHx10');
  const nmRule = aprRes.rows.find(r => r.codigo_caja === 'NMELCHx10' && r.codigo_unidad === 'NMELCHx5');
  assert.ok(nmRule, 'Falta regla canónica NMELCHx10->NMELCHx5');
  assert.strictEqual(Number(nmRule.unidades_por_caja), 2);
  assert.strictEqual(nmRule.es_canonico, true);

  // Verificar que NMELCHx10 NO quedó con es_pack=true ni pack_hijo_codigo (evita stock fantasma B2B)
  const nmRow = (await pool.query(`SELECT es_pack, pack_unidades, pack_hijo_codigo FROM public.bunker_articulos WHERE BTRIM(articulo_id) = 'NMELCHx10'`)).rows[0];
  assert.strictEqual(nmRow.es_pack, false);
  assert.strictEqual(Number(nmRow.pack_unidades), 2);
  assert.strictEqual(nmRow.pack_hijo_codigo, null);

  // Verificar catálogo devuelve lote_id_corto_uuid='FE27D823' y es_canonico=true
  const catRes = mockRes();
  await obtenerCatalogoAbrirCaja({}, catRes);
  assert.strictEqual(catRes.statusCode, 200);
  const nmCat = (catRes.body.articulos || []).find(a => a.articulo_numero === 'NMELCHx10');
  assert.ok(nmCat, 'No encontró NMELCHx10 en catálogo');
  const loteFe = (nmCat.lotes_padre_activos || []).find(l => l.lote_id_corto_uuid === 'FE27D823');
  assert.ok(loteFe, 'Catálogo no expuso lote_id_corto_uuid = FE27D823 en NMELCHx10');
  assert.strictEqual(loteFe.lote_codigo_corto, 'LCX23AYN');
  const nmAprCat = (catRes.body.aprendizajes || []).find(a => a.codigo_caja === 'NMELCHx10' && a.codigo_unidad === 'NMELCHx5');
  assert.strictEqual(nmAprCat.es_canonico, true);
  console.log('✅ Test 8 (ensureTablaAprendizaje + depuración + anclaje canónico + FE27D823 en catálogo): OK');

  // 9. Probar registrarAperturaCaja real con lote 'FE27D823' y restaurar exactamente etiquetas_pruebas
  const preStock = await pool.query(`SELECT articulo_numero, stock_movimientos, stock_consolidado FROM public.stock_real_consolidado WHERE BTRIM(articulo_numero) IN ('NMELCHx10','NMELCHx5') ORDER BY articulo_numero`);
  const preDest = (await pool.query(`SELECT id, cantidad_abierta FROM public.bunker_lotes_destinos WHERE id = '6f9bf953-85c1-4f79-b0f9-a28eaf2e18cd'`)).rows[0];
  const preApr = (await pool.query(`SELECT veces_usado, ultima_apertura FROM public.abrir_caja_aprendizaje WHERE codigo_caja='NMELCHx10' AND codigo_unidad='NMELCHx5'`)).rows[0];
  const res9 = mockRes();
  let insertedIds = [];
  try {
    await registrarAperturaCaja({
      body: { codigo_caja: 'NMELCHx10', codigo_unidad: 'NMELCHx5', cantidad_cajas: 1, unidades_por_caja: 2, usuario_id: 7, lote: 'FE27D823' }
    }, res9);
    assert.strictEqual(res9.statusCode, 200, `Expected 200, got ${res9.statusCode}: ${JSON.stringify(res9.body)}`);
    insertedIds = [res9.body.movimientos.entrada_id, res9.body.movimientos.salida_id];

    const postDest = (await pool.query(`SELECT cantidad_abierta FROM public.bunker_lotes_destinos WHERE id = '6f9bf953-85c1-4f79-b0f9-a28eaf2e18cd'`)).rows[0];
    assert.strictEqual(Number(postDest.cantidad_abierta), Number(preDest.cantidad_abierta) + 1, 'No imputó apertura al destino FE27D823/LCX23AYN');
    console.log('✅ Test 9 (Apertura real con lote FE27D823 imputa a LCX23AYN): OK');
  } finally {
    if (insertedIds.length > 0) {
      await pool.query(`DELETE FROM public.stock_ventas_movimientos WHERE id = ANY($1::int[])`, [insertedIds]);
    }
    await pool.query(`UPDATE public.bunker_lotes_destinos SET cantidad_abierta = $1 WHERE id = $2`, [preDest.cantidad_abierta, preDest.id]);
    for (const r of preStock.rows) {
      await pool.query(`UPDATE public.stock_real_consolidado SET stock_movimientos = $1, stock_consolidado = $2 WHERE articulo_numero = $3`, [r.stock_movimientos, r.stock_consolidado, r.articulo_numero]);
    }
    await pool.query(`UPDATE public.abrir_caja_aprendizaje SET veces_usado = $1, ultima_apertura = $2 WHERE codigo_caja='NMELCHx10' AND codigo_unidad='NMELCHx5'`, [preApr.veces_usado, preApr.ultima_apertura]);
  }

  console.log('\n🎉 TODAS LAS PRUEBAS DEL BLINDAJE DE ABRECAJAS (BLOQUE B) PASARON EN LABORATORIO.');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Falló la verificación:', err);
    process.exit(1);
  });
