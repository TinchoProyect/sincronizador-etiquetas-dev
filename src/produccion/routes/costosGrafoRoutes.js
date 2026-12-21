'use strict';

const express = require('express');
const router = express.Router();
const db = require('../config/database');
const costosGrafoService = require('../services/costosGrafoService');

function normalizarPayloadCascada(body = {}) {
    const src = (body && typeof body === 'object') ? body : {};
    const disparador = (src.disparador && typeof src.disparador === 'object')
        ? { ...src.disparador }
        : {
            tipo: src.tipo || 'FULL_GRAPH',
            ingrediente_id: src.ingrediente_id,
            nuevo_costo_patron: src.nuevo_costo_patron,
            articulo_id: src.articulo_id,
            nuevo_costo_base: src.nuevo_costo_base,
            ingrediente_calidad_id: src.ingrediente_calidad_id,
            usar_vinculo_primario: src.usar_vinculo_primario,
            adoptar_calibre_secundario: Boolean(src.disparador?.adoptar_calibre_secundario ?? src.adoptar_calibre_secundario),
            relacion_id: src.relacion_id,
            ingrediente_espejo_id: src.ingrediente_espejo_id,
            merma_default_pct: src.merma_default_pct,
            tarifa_maquila_default: src.tarifa_maquila_default,
            unidades_por_tanda_default: src.unidades_por_tanda_default
        };

    const filtrosSrc = (src.filtros && typeof src.filtros === 'object') ? src.filtros : src;
    const opciones = {
        ldns_seleccionadas: Array.isArray(filtrosSrc.ldns_seleccionadas) ? filtrosSrc.ldns_seleccionadas : undefined,
        listas_seleccionadas: Array.isArray(filtrosSrc.listas_seleccionadas) ? filtrosSrc.listas_seleccionadas : undefined,
        ninguna_lista_b2b: Boolean(filtrosSrc.ninguna_lista_b2b),
        articulos_excluidos: Array.isArray(filtrosSrc.articulos_excluidos) ? filtrosSrc.articulos_excluidos : undefined,
        articulos_incluidos: Array.isArray(filtrosSrc.articulos_incluidos) ? filtrosSrc.articulos_incluidos : undefined,
        min_diff_precio: filtrosSrc.min_diff_precio !== undefined && filtrosSrc.min_diff_precio !== null
            ? Number(filtrosSrc.min_diff_precio)
            : undefined,
        incluir_canal_nodos: filtrosSrc.incluir_canal_nodos !== undefined ? Boolean(filtrosSrc.incluir_canal_nodos) : true,
        nodos_seleccionados: Array.isArray(filtrosSrc.nodos_seleccionados)
            ? filtrosSrc.nodos_seleccionados.map(Number).filter(n => Number.isFinite(n) && n > 0)
            : undefined,
        incluir_manuales_ids: Array.isArray(filtrosSrc.incluir_manuales_ids) ? filtrosSrc.incluir_manuales_ids : undefined,
        sobrescribir_manuales: Boolean(filtrosSrc.sobrescribir_manuales),
        solo_listas_activas: Boolean(filtrosSrc.solo_listas_activas),
        piso_ganancia_real: filtrosSrc.piso_ganancia_real !== undefined && filtrosSrc.piso_ganancia_real !== null && filtrosSrc.piso_ganancia_real !== ''
            ? Number(filtrosSrc.piso_ganancia_real)
            : undefined,
        usuario: src.usuario ? String(src.usuario).trim().slice(0, 80) : 'OPERADOR_PIZARRA',
        origen_cambio: src.origen_cambio ? String(src.origen_cambio).trim().slice(0, 60) : 'CASCADA_COSTOS'
    };

    return { disparador, opciones };
}

/**
 * GET /api/produccion/costos-grafo/radar
 * Auditoría 100% solo lectura de desfases aguas arriba vs. precios publicados en LDN 1..8, Listas B2B y Canal Nodos.
 */
router.get('/radar', async (req, res) => {
    try {
        const pisoRaw = req.query?.piso_ganancia_real;
        const pisoNum = pisoRaw !== undefined && pisoRaw !== '' ? Number(pisoRaw) : undefined;
        const data = await costosGrafoService.obtenerRadarCostos(db, {
            incluirCatalogoSelectores: true,
            piso_ganancia_real: Number.isFinite(pisoNum) && pisoNum >= 0 ? pisoNum : undefined
        });
        return res.json(data);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en GET /radar:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

/**
 * POST /api/produccion/costos-grafo/simular
 * Simulación determinista en modo sombra (0 escrituras en DB).
 */
router.post('/simular', async (req, res) => {
    try {
        const { disparador, opciones } = normalizarPayloadCascada(req.body);
        const sim = await costosGrafoService.simularCascada(db, disparador, opciones);
        return res.json(sim);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en POST /simular:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message, detalle: err.detalle || null });
    }
});

/**
 * POST /api/produccion/costos-grafo/aplicar
 * Aplica atómicamente la cascada seleccionada, registra historial/notificaciones B2B y actualiza Canal Nodos.
 */
router.post('/aplicar', async (req, res) => {
    try {
        const { disparador, opciones } = normalizarPayloadCascada(req.body);
        const resApl = await costosGrafoService.aplicarCascada(db, disparador, opciones);
        return res.json(resApl);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en POST /aplicar:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message, detalle: err.detalle || null });
    }
});

/**
 * GET /api/produccion/costos-grafo/criterios-activos
 * Lista los ingredientes multi-calibre o con decisión comercial explícita y evalúa sus 4 despertadores.
 */
router.get('/criterios-activos', async (req, res) => {
    try {
        const data = await costosGrafoService.obtenerCriteriosActivosIngredientes(db);
        return res.json(data);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en GET /criterios-activos:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

/**
 * GET /api/produccion/costos-grafo/ingredientes/:id/contexto-criterio
 * Contexto completo de un ingrediente para el modal de decisión de criterio de costo.
 */
router.get('/ingredientes/:id/contexto-criterio', async (req, res) => {
    try {
        const data = await costosGrafoService.obtenerContextoCriterioIngrediente(db, req.params.id);
        return res.json(data);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en GET /ingredientes/:id/contexto-criterio:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message });
    }
});

/**
 * POST /api/produccion/costos-grafo/ingredientes/:id/decidir-costo
 * Registra o simula una decisión consciente de criterio de costo (0 modificaciones a listas/nodos).
 */
router.post('/ingredientes/:id/decidir-costo', async (req, res) => {
    try {
        const data = await costosGrafoService.decidirCriterioCostoIngrediente(db, req.params.id, req.body || {});
        return res.json(data);
    } catch (err) {
        console.error('❌ [CostosGrafoRoutes] Error en POST /ingredientes/:id/decidir-costo:', err);
        return res.status(err.statusCode || 500).json({ ok: false, error: err.message, detalle: err.detalle || null });
    }
});

module.exports = router;
