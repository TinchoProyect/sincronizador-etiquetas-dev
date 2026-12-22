'use strict';

const path = require('path');

/**
 * Prefijos de vistas y recursos de Nodos Barriales alojados en Produccion (:3002).
 * Consumido como fuente unica por :3005 (Gateway unificado) y :3000 (Panel Principal en Laboratorio)
 * para garantizar paridad total entre ambos puntos de entrada.
 */
const NODOS_PROXY_PREFIXES = Object.freeze([
  '/tienda',
  '/gestor',
  '/gestor-nodo',
  '/seguimiento',
  '/sw-nodo-pwa.js',
  '/vendor/jsQR.js',
  '/img/nodos',
  '/media/nodos',
  '/deposito-nodos',
  '/liquidacion-nodos',
  '/centro-nodos',
  '/clientes-nodos'
]);

const NODOS_READ_ONLY_PREFIXES = Object.freeze([
  '/img/nodos',
  '/media/nodos',
  '/vendor/jsQR.js'
]);

/**
 * Scripts compartidos servidos bajo /shared/*.js para los distintos modulos frontend.
 */
const SHARED_FRONTEND_ASSETS = Object.freeze([
  { route: '/shared/busqueda-articulo-helper.js', file: 'busquedaArticuloHelper.js' },
  { route: '/shared/politica-comercial-texto-helper.js', file: 'politicaComercialTextoHelper.js', noStore: true },
  { route: '/shared/presupuesto-estado-cuenta-helper.js', file: 'presupuestoEstadoCuentaHelper.js', noStore: true },
  { route: '/shared/api-safe-parser.js', file: 'apiSafeParser.js' },
  { route: '/shared/geo-poligono-helper.js', file: 'geoPoligonoHelper.js' },
  { route: '/shared/rutas-maestras-calendario-helper.js', file: 'rutasMaestrasCalendarioHelper.js' },
  { route: '/shared/franja-horaria-helper.js', file: 'franjaHorariaHelper.js' },
  { route: '/shared/retiros-evidencias-lightbox.js', file: 'retirosEvidenciasLightbox.js' },
  { route: '/shared/apariencia-tienda-schema.js', file: 'aparienciaTiendaSchema.js' },
  { route: '/shared/cobertura-barrial-helper.js', file: 'coberturaBarrialHelper.js' },
  { route: '/shared/cobertura-barrial-editor.js', file: 'coberturaBarrialEditor.js' },
  { route: '/shared/retiro-deposito-modal.js', file: 'retiroDepositoModal.js', noStore: true },
  { route: '/shared/nodos-retiro-mapa-helper.js', file: 'nodosRetiroMapaHelper.js' }
]);

/**
 * Registra en una app Express todos los helpers compartidos bajo /shared/*.js.
 * @param {import('express').Express} app
 * @param {{ noCacheAll?: boolean }} [options]
 */
function registerSharedFrontendAssets(app, { noCacheAll = false } = {}) {
  for (const asset of SHARED_FRONTEND_ASSETS) {
    const filePath = path.join(__dirname, asset.file);
    app.get(asset.route, (_req, res) => {
      if (noCacheAll || asset.noStore) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      }
      res.sendFile(filePath);
    });
  }
}

module.exports = {
  NODOS_PROXY_PREFIXES,
  NODOS_READ_ONLY_PREFIXES,
  SHARED_FRONTEND_ASSETS,
  registerSharedFrontendAssets
};
