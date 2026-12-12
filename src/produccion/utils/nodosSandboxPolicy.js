'use strict';

/**
 * Política Centralizada de Comunicaciones y Despachos en MODO PRUEBA (Sandbox)
 * ----------------------------------------------------------------------------
 * - Intercepta todos los canales operativos (recibos, avisos de pago, alertas
 *   postventa e impresiones térmicas Zebra) cuando el pedido/canasto o el nodo
 *   pertenece a MODO_PRUEBA (`es_simulacion = true`).
 * - Mantiene la excepción explícita del canal `AUTH_OTP` (Fase 2) para que los
 *   "amigos cómplices" puedan recibir su código de validación por WhatsApp real
 *   en Producción cuando el nodo está en MODO_PRUEBA (en Laboratorio sigue
 *   blindado por `esModoLaboratorioWa()`).
 */

const CANALES_COMUNICACION_NODOS = Object.freeze({
    AUTH_OTP: 'AUTH_OTP',
    OPERATIVO_RECIBO: 'OPERATIVO_RECIBO',
    OPERATIVO_POSTVENTA: 'OPERATIVO_POSTVENTA',
    OPERATIVO_AVISO_PAGO: 'OPERATIVO_AVISO_PAGO',
    OPERATIVO_ZEBRA: 'OPERATIVO_ZEBRA',
    OPERATIVO_GENERAL: 'OPERATIVO_GENERAL'
});

function debeInterceptarComunicacionSandbox({
    esSimulacion = false,
    modoPruebaNodo = false,
    canal = CANALES_COMUNICACION_NODOS.OPERATIVO_GENERAL
} = {}) {
    const canalNorm = String(canal || CANALES_COMUNICACION_NODOS.OPERATIVO_GENERAL).trim().toUpperCase();
    if (canalNorm === CANALES_COMUNICACION_NODOS.AUTH_OTP) {
        return false;
    }
    return Boolean(esSimulacion || modoPruebaNodo);
}

function construirResultadoSandboxInterceptado(canal = CANALES_COMUNICACION_NODOS.OPERATIVO_GENERAL, extra = {}) {
    return {
        ok: true,
        simulated: true,
        simulated_sandbox: true,
        canal: String(canal || CANALES_COMUNICACION_NODOS.OPERATIVO_GENERAL).trim().toUpperCase(),
        mensaje: 'Despacho interceptado por Modo Prueba (Sandbox) del Nodo.',
        ...extra
    };
}

module.exports = {
    CANALES_COMUNICACION_NODOS,
    debeInterceptarComunicacionSandbox,
    construirResultadoSandboxInterceptado
};
