#!/usr/bin/env node
'use strict';

/**
 * Script CLI auditable — Saneamiento Fiscal Ola B (LAMDA)
 * ---------------------------------------------------------------------------
 * Modos de ejecución:
 *   - Sin flags (default — 100% SOLO LECTURA):
 *       node scripts/ejecutarSaneamientoOlaB.js
 *       Ejecuta `simularSaneamientoOlaB` e imprime el Dry-Run completo.
 *
 *   - --aplicar-lab (EXCLUSIVO base `etiquetas_pruebas`):
 *       node scripts/ejecutarSaneamientoOlaB.js --aplicar-lab
 *       Fuerza `LAMDA_MODO_LABORATORIO=true`, valida que DB_NAME sea
 *       estrictamente `etiquetas_pruebas` y aplica la Ola B en una transacción.
 *
 *   - --confirmar-produccion (SOLO cuando Dirección lo ordene expresamente):
 *       node scripts/ejecutarSaneamientoOlaB.js --confirmar-produccion
 *       Ejecuta la Ola B sobre la base configurada en el entorno.
 */

require('dotenv').config();
const { Pool } = require('pg');

const args = new Set(process.argv.slice(2));
const aplicarLab = args.has('--aplicar-lab');
const confirmarProduccion = args.has('--confirmar-produccion');

if (aplicarLab && confirmarProduccion) {
    console.error('❌ No se pueden combinar --aplicar-lab y --confirmar-produccion en la misma corrida.');
    process.exit(1);
}

if (aplicarLab) {
    process.env.LAMDA_MODO_LABORATORIO = 'true';
    process.env.DB_NAME = 'etiquetas_pruebas';
    if (!process.env.DB_PASSWORD) process.env.DB_PASSWORD = 'taKionga';
}

const dbName = String(process.env.DB_NAME || '').trim();
if (aplicarLab && dbName !== 'etiquetas_pruebas') {
    console.error(`❌ BLOQUEO DE SEGURIDAD: --aplicar-lab solo puede operar sobre 'etiquetas_pruebas' (actual: '${dbName}').`);
    process.exit(1);
}

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 5432),
    user: process.env.DB_USER || 'postgres',
    password: process.env.DB_PASSWORD || 'taKionga',
    database: dbName || 'etiquetas_pruebas'
});

const gobernanzaIvaService = require('../src/produccion/services/gobernanzaIvaService');

function fmt$(n) {
    return '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function imprimirEscaleraMieles(escalera, titulo) {
    console.log(`\n${titulo}`);
    for (const m of (escalera || [])) {
        const cKg = m.costo_kg_despues ?? m.costo_kg;
        const pL5 = m.l5_precio_despues ?? m.precio_final_l5;
        const pKg = m.l5_precio_kg_despues ?? m.precio_kg_l5;
        console.log(`  - ${m.sku.padEnd(11)} | ${String(m.kilos_unidad).padStart(4)} kg | costo_base=${fmt$(m.costo_base_despues ?? m.costo_base).padStart(11)} (${fmt$(cKg)}/kg) | L5 Final=${fmt$(pL5).padStart(11)} (${fmt$(pKg)}/kg)`);
    }
}

(async () => {
    try {
        const dbCheck = await pool.query('SELECT current_database() AS db');
        const currentDb = dbCheck.rows[0]?.db;

        if (aplicarLab && currentDb !== 'etiquetas_pruebas') {
            throw new Error(`BLOQUEO DE SEGURIDAD: conexión real a '${currentDb}', se esperaba 'etiquetas_pruebas'.`);
        }

        if (!aplicarLab && !confirmarProduccion) {
            console.log(`=== DRY-RUN SOLO LECTURA — OLA B (DB: ${currentDb}) ===`);
            const sim = await gobernanzaIvaService.simularSaneamientoOlaB(pool, { forzarRefresco: false });
            console.log(`Entorno: ${sim.entorno} | SKUs alcanzados: ${sim.skus_alcanzados} | Pérdidas activas proyectadas: ${sim.filas_activas_a_perdida_despues}`);
            for (const s of sim.por_sku) {
                if (s.faltante_en_db) {
                    console.log(`  [${s.bloque}] ${s.sku}: FALTANTE EN DB`);
                    continue;
                }
                const lRef = s.listas.find(l => l.lista_id === 5 && l.disponible)
                    || s.listas.find(l => l.lista_id === 8 && l.disponible)
                    || s.listas.find(l => l.disponible)
                    || s.listas[0];
                if (!lRef) continue;
                console.log(
                    `  [${s.bloque.padEnd(20)}] ${s.sku.padEnd(11)} | IVA ${String(s.iva_antes).padStart(4)}%->${String(s.iva_despues).padStart(4)}% | ` +
                    `CF ${s.cf_antes ? 'T' : 'F'}->${s.cf_despues ? 'T' : 'F'} | Cob ${s.cob_antes ? 'T' : 'F'}->${s.cob_despues ? 'T' : 'F'} | ` +
                    `L${lRef.lista_id}: ${fmt$(lRef.precio_antes)} -> ${fmt$(lRef.precio_despues)} (${lRef.var_pct >= 0 ? '+' : ''}${lRef.var_pct}%) | ` +
                    `GanReal: ${fmt$(lRef.gan_real_despues)} (${lRef.gan_pct_despues}%)`
                );
            }
            imprimirEscaleraMieles(sim.escalera_mieles_l5, '--- Escalera proyectada Mieles (Lista 5 Dietética) ---');
            console.log('\n--- Canal Nodos proyectado ---');
            for (const n of sim.nodos_proyectado) {
                console.log(`  - ${n.sku.padEnd(10)} | IVA ${n.iva_antes}% -> ${n.iva_despues}% | Base ${fmt$(n.base_final_antes)} -> ${fmt$(n.base_final_despues)} | Ofertas: ${n.ofertas.length}`);
            }
            if (sim.filas_activas_a_perdida_despues > 0) {
                console.log('\n⚠️ DETALLE FILAS A PÉRDIDA:', JSON.stringify(sim.filas_perdida_detalle));
            }
            console.log('\n✅ Dry-Run finalizado (0 modificaciones realizadas).');
            return;
        }

        const usuario = aplicarLab ? 'CLI_OLA_B_LAB' : 'CLI_OLA_B_PROD';
        console.log(`=== EJECUCIÓN OLA B (${aplicarLab ? 'LABORATORIO' : 'PRODUCCIÓN'} — DB: ${currentDb}) ===`);
        const res = await gobernanzaIvaService.ejecutarSaneamientoOlaB(pool, {
            confirmacionExplicita: true,
            usuario
        });
        console.log(`SKUs procesados: ${res.skus_procesados}`);
        console.log(`Cambios de precio/IVA registrados en historial: ${res.cambios_precio_o_iva_registrados}`);
        console.log(`Vínculos ingrediente creados (PCx25->#105): ${res.vinculos_ingrediente_creados}`);
        console.log(`Filas legacy precios_articulos actualizadas: ${res.legacy_actualizados}`);
        console.log(`Nodos sincronizados: ${res.nodos_sincronizados.length}`);
        imprimirEscaleraMieles(res.escalera_mieles_l5, '--- Escalera resultante Mieles (Lista 5 Dietética) ---');
        console.log(`\nMonitor Salud Fiscal post-Ola B (saludable=${res.saludable_despues}):`, JSON.stringify(res.monitor_despues));
        console.log(`Hooks post-commit:`, JSON.stringify(res.hooks));
    } finally {
        await pool.end();
    }
    process.exit(0);
})().catch(err => {
    console.error('❌ Error en ejecutarSaneamientoOlaB:', err.message);
    process.exit(1);
});
