'use strict';

/**
 * Política Declarativa de Seguridad para el Dominio Público de Tiendas (`tienda.lamdaser.com` / `*.trycloudflare.com`)
 * ---------------------------------------------------------------------------------------------------------------------
 * Define de forma explícita qué pares (Verbo HTTP + Ruta) están habilitados en el host público.
 * Todo lo que no figure explícitamente en esta tabla queda denegado por defecto (HTTP 403 fail-closed).
 */

const PUBLIC_NODOS_API_ALLOWLIST = [
    // Salud y PWA
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/ping-movil\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET', 'HEAD', 'OPTIONS'], pattern: /^\/api\/produccion\/nodos\/publico\/directorio-activo\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET', 'HEAD'], pattern: /^\/api\/produccion\/nodos\/pwa\/[^/]+\/(?:(?:tienda|gestor)\.webmanifest|icon-(?:tienda|gestor)-(?:180|192|512)\.png)\/?$/i, scope: 'PUBLIC_TIENDA' },

    // Portal Tienda / Gestor y Seguimiento Público
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/portal\/[^/]+\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/seguimiento\/[^/]+\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/comprobante-pago\/\d+\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/pedidos\/\d+\/(?:etiqueta|recibo-marca-blanca\.png)\/?$/i, scope: 'PUBLIC_TIENDA' },

    // Tienda Vecino (Compras, Auth Multicanal WABA/Email/Link Mágico, Webhook Meta, Cotización CP, Seguimiento, Mi Cuenta)
    { methods: ['GET', 'POST'], pattern: /^\/api\/produccion\/nodos\/webhooks\/whatsapp-auth\/?$/i, scope: 'WEBHOOK_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/auth\/(?:solicitar-codigo|verificar-codigo|solicitar-cambio-telefono|waba\/iniciar|waba\/verificar-respaldo|email\/solicitar-codigo|email\/verificar-codigo|magic-link\/consumir)\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/auth\/waba\/estado\/[^/]+\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/telemetria\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/pedido\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/cotizar-envio\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/(?:cotizar-cp|geocodificar(?:-inverso)?|seguimiento\/[^/]+|mi-cuenta(?:\/[^/]+)?)\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/seguimiento\/[^/]+\/postventa\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/seguimiento\/[^/]+\/postventa\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/webhooks\/paqueteria\/[a-z0-9_-]+\/?$/i, scope: 'WEBHOOK_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/(?:seguimiento-whatsapp|buscar-seguimiento|consultar-stock)\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/pedidos\/[^/]+\/estado-pago\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/pedidos\/[^/]+\/(?:aviso-pago|cancelar|cambiar-medio-pago)\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/pedidos\/[^/]+\/editar\/?$/i, scope: 'PUBLIC_TIENDA' },

    // Login público del Panel del Gestor y libreta multi-domicilio del comprador
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/[^/]+\/login\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/mi-cuenta\/(?:[^/]+\/)?domicilios\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['GET', 'POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/mi-libreta\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['PUT', 'DELETE'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/mi-libreta\/\d+\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/mi-libreta\/\d+\/predeterminado\/?$/i, scope: 'PUBLIC_TIENDA' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/tienda\/[^/]+\/pedidos\/[^/]+\/entrega\/?$/i, scope: 'PUBLIC_TIENDA' },

    // Panel del Gestor: Ofertas, Álbum de Fotos/Videos y Grupos
    // NOTA DE SEGURIDAD: `PATCH /ofertas-gestor/:id` permanece estrictamente BLOQUEADO (uso exclusivo de Pizarra LAMDA).
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/fotos(?:\/preview|\/importar-sugerida)?\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT', 'DELETE'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/fotos\/[a-z0-9_-]+\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['DELETE'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/fotos\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/fotos-orden\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/portada\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/videos\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['DELETE'], pattern: /^\/api\/produccion\/nodos\/ofertas-gestor\/\d+\/videos\/[a-z0-9_-]+\/?$/i, scope: 'GESTOR_TOKEN' },

    // Grupos de producto del Gestor (PATCH autorizado únicamente para publicación y config de grupo)
    { methods: ['PATCH'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/grupos\/(?:publicacion|config)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/grupos\/foto\/?$/i, scope: 'GESTOR_TOKEN' },

    // Propuestas de Fracciones y Combos del Gestor
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/propuestas(?:-combos)?\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/propuestas(?:-combos)?\/\d+\/anular\/?$/i, scope: 'GESTOR_TOKEN' },

    // Configuración, Catálogo, Compradores y Logística del Gestor
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/(?:config-logistica|perfil-contacto|config-empaque|apariencia-tienda|cobertura-barrial)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/apariencia-tienda\/revertir\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/video-bienvenida\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/video-bienvenida\/estado\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/video-bienvenida\/preferencias\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/sumar-catalogo\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/(?:compartir-kit|compradores|geocodificar|actividad-diaria)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/vecinos\/link-magico\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/vecinos\/\d+\/ubicacion\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/lotes\/\d+\/confirmar-recepcion\/?$/i, scope: 'GESTOR_TOKEN' },

    // Gestión de Pedidos, Mostrador QR y Reparto del Gestor
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/mostrador\/validar-qr\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/pedidos\/asistido\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/pedidos\/\d+\/(?:estado-entrega|reenviar-recibo-whatsapp|aviso-transferencia-puerta|suspender|reanudar|cancelar|cambiar-medio-pago|validar-pago-manual)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/postventa\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PATCH'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/postventa\/\d+\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/pedidos\/\d+\/editar\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/reparto\/(?:sugerir-orden|iniciar|radar|simular-acercamiento)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['PUT'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/reparto\/(?:orden|seleccion|pedidos\/\d+\/coordenadas)\/?$/i, scope: 'GESTOR_TOKEN' },

    // Liquidación del Gestor (autenticado por token en backend; conciliación Galicia interna sigue bloqueada)
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/liquidacion\/tablero\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/liquidacion\/pedidos\/\d+\/conciliar-pago\/?$/i, scope: 'GESTOR_TOKEN' },

    // Centro de Ayuda exclusivo de Nodo (ej. Paraíso)
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/ayuda\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/ayuda\/manual\.pdf\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/ayuda\/capturas\/[a-z0-9_-]+\.png\/?$/i, scope: 'GESTOR_TOKEN' },

    // Auto-Simulación en MODO_PRUEBA del Gestor (servicio valida estrictamente modo_prueba === true -> 403 si ACTIVO)
    { methods: ['POST'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/simulacion\/(?:pedidos\/\d+\/accion|canastos\/\d+\/accion|liquidar|reiniciar|propuestas(?:-combos)?\/\d+\/resolver)\/?$/i, scope: 'GESTOR_TOKEN' },
    { methods: ['GET'], pattern: /^\/api\/produccion\/nodos\/gestor\/\d+\/simulacion\/ganancias\/?$/i, scope: 'GESTOR_TOKEN' }
];

function esApiPublicaNodoPermitida(method = 'GET', pathStr = '') {
    const verbo = String(method || 'GET').toUpperCase();
    const cleanPath = String(pathStr || '').split('?')[0];
    if (!cleanPath) return false;
    return PUBLIC_NODOS_API_ALLOWLIST.some(
        (rule) => rule.methods.includes(verbo) && rule.pattern.test(cleanPath)
    );
}

module.exports = {
    PUBLIC_NODOS_API_ALLOWLIST,
    esApiPublicaNodoPermitida
};
