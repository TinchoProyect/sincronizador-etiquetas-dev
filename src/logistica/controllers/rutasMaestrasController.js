'use strict';

/**
 * Controlador HTTP de Rutas Maestras LAMDA (`/api/logistica/rutas-maestras`)
 */

const RutasMaestrasModel = require('../models/rutasMaestrasModel');
const GeoPoligonoHelper = require('../../shared/geoPoligonoHelper');

function responderError(res, err, fallbackMsg) {
    const status = err?.statusCode || 500;
    if (status >= 500) {
        console.error(`❌ [RUTAS-MAESTRAS-CTRL] ${fallbackMsg}:`, err);
    }
    return res.status(status).json({
        success: false,
        error: err?.message || fallbackMsg,
        details: err?.details || undefined
    });
}

class RutasMaestrasController {
    static async listar(req, res) {
        try {
            const incluirInactivas = req.query.incluir_inactivas === 'true';
            const incluirZonas = req.query.incluir_zonas === 'true';
            const data = await RutasMaestrasModel.listarRutas({ incluirInactivas, incluirZonas });
            return res.json({ success: true, data, total: data.length });
        } catch (err) {
            return responderError(res, err, 'Error al listar rutas maestras');
        }
    }

    static async obtenerCatalogos(req, res) {
        try {
            const data = await RutasMaestrasModel.obtenerCatalogosAuxiliares();
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al cargar catálogos de rutas maestras');
        }
    }

    static async buscarVecinos(req, res) {
        try {
            const data = await RutasMaestrasModel.buscarVecinosDeNodo({
                nodoId: req.query.nodo_id,
                q: req.query.q,
                limit: req.query.limit
            });
            return res.json({ success: true, data, total: data.length });
        } catch (err) {
            return responderError(res, err, 'Error al buscar vecinos de nodos');
        }
    }

    static async obtenerPorId(req, res) {
        try {
            const data = await RutasMaestrasModel.obtenerRutaPorId(req.params.id);
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al obtener detalle de ruta maestra');
        }
    }

    static async crear(req, res) {
        try {
            const data = await RutasMaestrasModel.crearRuta(req.body || {});
            return res.status(201).json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al crear ruta maestra');
        }
    }

    static async actualizar(req, res) {
        try {
            const data = await RutasMaestrasModel.actualizarRuta(req.params.id, req.body || {});
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al actualizar ruta maestra');
        }
    }

    static async eliminar(req, res) {
        try {
            const hard = req.query.hard === 'true';
            const data = await RutasMaestrasModel.eliminarRuta(req.params.id, { hard });
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al eliminar ruta maestra');
        }
    }

    static async guardarZona(req, res) {
        try {
            const zonaIdForzada = req.params.zonaId || null;
            const data = await RutasMaestrasModel.guardarZona(req.params.id, req.body || {}, zonaIdForzada);
            return res.status(zonaIdForzada ? 200 : 201).json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al guardar zona de ruta maestra');
        }
    }

    static async eliminarZona(req, res) {
        try {
            const data = await RutasMaestrasModel.eliminarZona(req.params.id, req.params.zonaId);
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al eliminar zona de ruta maestra');
        }
    }

    static async listarPorNodo(req, res) {
        try {
            const soloActivas = req.query.solo_activas !== 'false';
            const data = await RutasMaestrasModel.listarRutasDeNodo(req.params.nodoId, { soloActivas });
            return res.json({ success: true, data, total: data.length });
        } catch (err) {
            return responderError(res, err, 'Error al listar rutas maestras del nodo');
        }
    }

    static async vincularNodo(req, res) {
        try {
            const data = await RutasMaestrasModel.vincularNodoARuta(req.params.id, req.body || {});
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al vincular nodo a ruta maestra');
        }
    }

    static async desvincularNodo(req, res) {
        try {
            const data = await RutasMaestrasModel.desvincularNodoDeRuta(req.params.id, req.params.nodoId);
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al desvincular nodo de ruta maestra');
        }
    }

    static async listarAsignaciones(req, res) {
        try {
            const data = await RutasMaestrasModel.listarAsignacionesVecinos(req.params.id);
            return res.json({ success: true, data, total: data.length });
        } catch (err) {
            return responderError(res, err, 'Error al listar asignaciones explícitas');
        }
    }

    static async guardarAsignacion(req, res) {
        try {
            const data = await RutasMaestrasModel.guardarAsignacionVecino(req.params.id, req.body || {});
            return res.status(201).json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al guardar asignación explícita');
        }
    }

    static async eliminarAsignacion(req, res) {
        try {
            const data = await RutasMaestrasModel.eliminarAsignacion(req.params.id, req.params.asignacionId);
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al eliminar asignación explícita');
        }
    }

    static async simularCobertura(req, res) {
        try {
            const b = req.body || {};
            const latitud = b.latitud ?? b.lat;
            const longitud = b.longitud ?? b.lng;
            if (b.nodo_id || b.nodo_slug) {
                const data = await RutasMaestrasModel.resolverCoberturaParaNodo({
                    nodoId: b.nodo_id,
                    nodoSlug: b.nodo_slug,
                    latitud,
                    longitud,
                    codigoPostal: b.codigo_postal,
                    nodoVecinoId: b.nodo_vecino_id,
                    nodoVecinoDomicilioId: b.nodo_vecino_domicilio_id || b.domicilio_vecino_id,
                    subtotalProductos: b.subtotal_productos,
                    fechaReferencia: b.fecha_referencia
                });
                return res.json({ success: true, data });
            }

            const data = await RutasMaestrasModel.resolverCoberturaGlobalPunto({
                latitud,
                longitud,
                codigoPostal: b.codigo_postal,
                fechaReferencia: b.fecha_referencia
            });
            return res.json({ success: true, data, total: data.length });
        } catch (err) {
            return responderError(res, err, 'Error al simular cobertura');
        }
    }

    static async previewBuffer(req, res) {
        try {
            const waypoints = req.body?.waypoints_json || req.body?.waypoints || [];
            const anchoMetros = Number(req.body?.ancho_metros || 500);
            const poligono = GeoPoligonoHelper.generarPoligonoBufferDeCamino(waypoints, anchoMetros);
            if (poligono.length < 3) {
                return res.status(400).json({
                    success: false,
                    error: 'Se requieren al menos 2 waypoints válidos para generar un corredor.'
                });
            }
            const geo = GeoPoligonoHelper.calcularBboxYCentroide(poligono);
            return res.json({ success: true, data: { poligono_json: poligono, ...geo } });
        } catch (err) {
            return responderError(res, err, 'Error al previsualizar corredor geométrico');
        }
    }

    static async asignarRutaAPedidoLocal(req, res) {
        try {
            const data = await RutasMaestrasModel.asignarRutaAPedidoLocal(req.params.pedidoId, req.body || {});
            return res.json({ success: true, data });
        } catch (err) {
            return responderError(res, err, 'Error al asignar ruta maestra al pedido local');
        }
    }
}

module.exports = RutasMaestrasController;
