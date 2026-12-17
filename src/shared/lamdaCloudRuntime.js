/**
 * LAMDA Cloud Runtime & Laboratory/Zebra Guard (Fase 2 / Micro-Etapa 1 — Rama `desarrollo`)
 * ------------------------------------------------------------------------------------------
 * Se monta en los 5 servidores Express (3000, 3002, 3003, 3004 y 3005) para proveer:
 *  1. Resolución dinámica de URLs entre entorno Multi-Puerto Local (`localhost:3000..3005`)
 *     y Dominio Único Cloud (`https://nube.lamdaser.com` / `https://logistica.lamdaser.com`).
 *  2. Detección automática de Presencia Física por Loopback (`http://127.0.0.1:3099/zebra-local-presence`)
 *     e inyección transparente de `X-Lamda-Physical-Station: PCALMACEN_VERIFIED` + `X-Lamda-Physical-Token`
 *     en `fetch` y `XMLHttpRequest`, logrando que los clics desde `PcAlmacen` impriman en ~1s
 *     mientras los disparos desde la calle quedan retenidos en `PENDIENTE_CONFIRMACION_GALPON`.
 *  3. Candado Triple Anti-Doble Arranque (`LAMDA_ROLE=GALPON_BRIDGE_ONLY` -> HTTP 423 / HTTP 302).
 *  4. Franja visual inconfundible de `🛠️ MODO LABORATORIO / PRUEBAS` y Bandeja interactiva de
 *     Confirmación de Etiquetas Zebra Retenidas (`🖨️ Cola Zebra Retenida`).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
    esModoLaboratorio,
    esModoCloudOLinux,
    obtenerSecretoPresenciaZebra,
    middlewareContextoPresenciaZebra,
    registrarHeartbeatAgenteZebra,
    obtenerResumenColaRetenida,
    liberarEtiquetasRetenidas,
    descartarEtiquetasRetenidas,
    obtenerTrabajosLiberadosParaAgente,
    confirmarImpresionAgente
} = require('../services/zebraPrintBridgeService');
const {
    COOKIE_NAME,
    JWT_SECRET,
    parseCookies,
    galponBridgeRoleLockMiddleware,
    emitirCookieSesionCloud,
    verificarTokenOExtraerUsuario
} = require('./lamdaCloudAuthGuard');
const {
    compararInventarioContraDestino,
    guardarReporteAuditoriaHuerfanas,
    obtenerUltimaAlertaHuerfanasPendiente,
    marcarAlertaHuerfanasRevisada
} = require('./orphanAuditService');

const CLIENT_RUNTIME_SCRIPT = `
(function() {
    if (window.__LAMDA_CLOUD_RUNTIME_LOADED__) return;
    window.__LAMDA_CLOUD_RUNTIME_LOADED__ = true;

    window.__LAMDA_PHYSICAL_PRESENCE__ = {
        verified: false,
        station: 'REMOTE_CLIENT',
        token: '',
        ts: 0
    };

    function isCloudSinglePortOrigin() {
        var host = (window.location && window.location.hostname) ? window.location.hostname.toLowerCase() : '';
        if (!host) return false;
        if (window.location.pathname && window.location.pathname.indexOf('/gw/300') === 0) return true;
        var port = (window.location && window.location.port) ? String(window.location.port) : '';
        if (port === '3000' || port === '3002' || port === '3003' || port === '3004') return false;
        if (host !== 'localhost' && host !== '127.0.0.1') return true;
        return false;
    }

    window.LAMDA_RESOLVE_URL = function(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
        if (rawUrl.indexOf('127.0.0.1:3099') !== -1 || rawUrl.indexOf('localhost:3099') !== -1) {
            return rawUrl;
        }

        var resolved = rawUrl;
        if (isCloudSinglePortOrigin()) {
            var origin = window.location.origin;
            if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3005\\/?$/i.test(resolved)) {
                return origin + '/pages/dashboard.html';
            }
            if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3000\\/?$/i.test(resolved)) {
                return origin + '/gw/3000/';
            }
            if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3002\\/?$/i.test(resolved)) {
                return origin + '/gw/3002/pages/produccion.html';
            }
            if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3003\\/?$/i.test(resolved) || /^\\/presupuestos\\/?$/i.test(resolved)) {
                return origin + '/gw/3003/pages/presupuestos.html';
            }
            if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3004\\/?$/i.test(resolved)) {
                return origin + '/gw/3004/pages/facturas.html';
            }
            resolved = resolved
                .replace(/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3005(\\/|$)/i, origin + '$2')
                .replace(/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3000(\\/|$)/i, origin + '/gw/3000/')
                .replace(/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3002(\\/|$)/i, origin + '/gw/3002/')
                .replace(/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3003(\\/|$)/i, origin + '/gw/3003/')
                .replace(/^https?:\\/\\/(localhost|127\\.0\\.0\\.1|(?:\\d{1,3}\\.){3}\\d{1,3}|[^/:]+\\.lamdaser\\.com):3004(\\/|$)/i, origin + '/gw/3004/');
        }

        // Si el navegador está bajo /gw/(300[0234])/ y la URL es relativa a la raíz (/...),
        // anteponer automáticamente /gw/300X salvo rutas globales de 3005/sistema
        var locPath = (window.location && window.location.pathname) ? window.location.pathname : '';
        var gwMatch = /^\\/gw\\/(300[0234])(\\/|$)/i.exec(locPath);
        if (gwMatch && resolved.charAt(0) === '/' && resolved.charAt(1) !== '/') {
            var isLogisticaPage = /^\\/pages\\/(auditoria-rutas|bunker|config-puntos|configuracion-jerarquia-b2b|cuenta-corriente|dashboard|diccionario-bunker|historial-auditorias|ingesta-satelital|listado-bunker|listado-clientes|prospectos|recepcion-efectivo|tratamiento-checkin)\\.html([?#]|$)/i.test(resolved);
            var isRootGatewayRoute =
                isLogisticaPage ||
                resolved.indexOf('/gw/300') === 0 ||
                resolved.indexOf('/api/logistica') === 0 ||
                resolved.indexOf('/api/bunker') === 0 ||
                resolved.indexOf('/api/b2b') === 0 ||
                resolved.indexOf('/api/system') === 0 ||
                resolved.indexOf('/api/presupuestos') === 0 ||
                resolved.indexOf('/api/supabase') === 0 ||
                resolved.indexOf('/api/produccion') === 0 ||
                resolved.indexOf('/api/tiempos') === 0 ||
                resolved.indexOf('/api/facturacion') === 0 ||
                resolved.indexOf('/lamda-cloud-runtime.js') === 0 ||
                resolved.indexOf('/lamda-prueba-') === 0 ||
                resolved.indexOf('/env-config.js') === 0 ||
                resolved.indexOf('/login') === 0 ||
                resolved.indexOf('/logout') === 0 ||
                resolved.indexOf('/mobile') === 0 ||
                resolved.indexOf('/institucional.html') === 0 ||
                resolved.indexOf('/catalogo-publico.json') === 0;
            if (!isRootGatewayRoute) {
                resolved = '/gw/' + gwMatch[1] + resolved;
            }
        }

        return resolved;
    };

    function hasActivePhysicalPresence() {
        if (!isEstacionDepositoEnabled()) return false;
        if (stationBridgeState.status !== 'ready') return false;
        var p = window.__LAMDA_PHYSICAL_PRESENCE__;
        return Boolean(p && p.verified && p.token && (Date.now() - p.ts) < 35000);
    }

    function isLoopbackPresenceUrl(urlStr) {
        if (!urlStr || typeof urlStr !== 'string') return false;
        return urlStr.indexOf('127.0.0.1:3099') !== -1 || urlStr.indexOf('localhost:3099') !== -1;
    }

    var originalFetch = (typeof window.fetch === 'function') ? window.fetch.bind(window) : null;

    // 0. Switch Explícito "Estación Depósito" + Latido Real Loopback (127.0.0.1:3099)
    // Persiste en localStorage ('lamda_estacion_deposito_enabled') y se sincroniza entre pestañas.
    // En OFF (default) jamás intenta tocar 127.0.0.1:3099 ni dispara prompts PNA ni timeouts.
    var ESTACION_DEPOSITO_KEY = 'lamda_estacion_deposito_enabled';
    var LOCAL_BRIDGE_PROBE_URL = 'http://127.0.0.1:3099/zebra-local-presence';
    var HEARTBEAT_INTERVAL_MS = 8000;
    var PROBE_TIMEOUT_MS = 1500;
    var STALLED_LIBERADA_MS = 6000;

    var loopbackProbeInFlight = false;
    var loopbackProbePromise = null;
    var lastLoopbackProbeTs = 0;
    var stationHeartbeatTimer = null;
    var stalledRecheckTimer = null;
    var cancelPrintSuppressUntil = 0;
    var stationDiagModalEl = null;
    var zebraToastEl = null;
    var zebraToastTimer = null;

    var stationBridgeState = {
        status: 'off', // 'off' | 'checking' | 'ready' | 'degraded' | 'offline'
        reason: null,  // null | 'pna_blocked' | 'printer_offline' | 'cloud_poller_error' | 'bridge_unreachable' | 'timeout'
        telemetry: null,
        lastCheckedAt: 0,
        lastError: ''
    };

    function isPublicOrMobileContext() {
        try {
            if (isPrintOrHeadlessContext() || isMobileBrowser()) return true;
            var p = (window.location && window.location.pathname) ? String(window.location.pathname).toLowerCase() : '';
            if (
                p.indexOf('/mobile') === 0 ||
                p.indexOf('/tienda') === 0 ||
                p.indexOf('/gestor') === 0 ||
                p.indexOf('/seguimiento') === 0 ||
                p.indexOf('/mi-domicilio') === 0 ||
                p.indexOf('/checkin-retiro') === 0 ||
                p === '/institucional.html' ||
                p === '/login' ||
                p === '/login.html'
            ) {
                return true;
            }
        } catch (e) {}
        return false;
    }

    function isEstacionDepositoEnabled() {
        if (isPublicOrMobileContext()) return false;
        try {
            return localStorage.getItem(ESTACION_DEPOSITO_KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    function clearPhysicalPresence() {
        window.__LAMDA_PHYSICAL_PRESENCE__ = {
            verified: false,
            station: 'REMOTE_CLIENT',
            token: '',
            ts: 0
        };
    }

    function showZebraToast(message, tone) {
        if (isPrintOrHeadlessContext() || !document.body) return;
        try {
            if (!zebraToastEl) {
                zebraToastEl = document.createElement('div');
                zebraToastEl.id = 'lamda-zebra-toast';
                document.body.appendChild(zebraToastEl);
            }
            var bg = '#0f172a';
            var border = '#38bdf8';
            var color = '#f8fafc';
            if (tone === 'success') {
                bg = '#064e3b';
                border = '#10b981';
                color = '#ecfdf5';
            } else if (tone === 'warn') {
                bg = '#78350f';
                border = '#f59e0b';
                color = '#fffbeb';
            } else if (tone === 'error') {
                bg = '#7f1d1d';
                border = '#ef4444';
                color = '#fef2f2';
            }
            zebraToastEl.style.cssText = [
                'position: fixed;',
                'bottom: 34px;',
                'right: 14px;',
                'z-index: 2147483645;',
                'max-width: 380px;',
                'padding: 10px 14px;',
                'border-radius: 9px;',
                'font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;',
                'font-size: 12.5px;',
                'font-weight: 700;',
                'box-shadow: 0 10px 26px rgba(15, 23, 42, 0.38);',
                'background: ' + bg + ';',
                'border: 1.5px solid ' + border + ';',
                'color: ' + color + ';',
                'pointer-events: auto;',
                'transition: opacity 0.2s ease;'
            ].join('');
            zebraToastEl.textContent = message;
            zebraToastEl.style.opacity = '1';
            if (zebraToastTimer) clearTimeout(zebraToastTimer);
            zebraToastTimer = setTimeout(function() {
                if (zebraToastEl) {
                    zebraToastEl.style.opacity = '0';
                    setTimeout(function() {
                        if (zebraToastEl) {
                            zebraToastEl.remove();
                            zebraToastEl = null;
                        }
                    }, 220);
                }
            }, 4200);
        } catch (e) {}
    }

    function isAlreadyDesktopAppWindow() {
        try {
            if (window.location.search.indexOf('desktop_app=1') !== -1) {
                sessionStorage.setItem('lamda_is_desktop_app', '1');
                return true;
            }
            if (sessionStorage.getItem('lamda_is_desktop_app') === '1') return true;
            if (window.__lamdaZebraPhysicalToken) return true;
            if (window.matchMedia && (window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: minimal-ui)').matches)) return true;
            if (!isMobileBrowser() && (window.outerHeight - window.innerHeight < 65)) return true;
        } catch (e) {}
        return false;
    }

    function isMobileBrowser() {
        try {
            return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
        } catch (e) {
            return false;
        }
    }

    function checkPnaPermissionDenied() {
        try {
            if (typeof navigator !== 'undefined' && navigator.permissions && typeof navigator.permissions.query === 'function') {
                return navigator.permissions.query({ name: 'local-network-access' })
                    .then(function(res) { return Boolean(res && res.state === 'denied'); })
                    .catch(function() { return false; });
            }
        } catch (e) {}
        return Promise.resolve(false);
    }

    function stopStationHeartbeat() {
        if (stationHeartbeatTimer) {
            clearInterval(stationHeartbeatTimer);
            stationHeartbeatTimer = null;
        }
    }

    function startStationHeartbeat() {
        stopStationHeartbeat();
        if (!isEstacionDepositoEnabled()) return;
        stationHeartbeatTimer = setInterval(function() {
            if (!isEstacionDepositoEnabled()) {
                stopStationHeartbeat();
                return;
            }
            probeLocalZebraPresence(false);
        }, HEARTBEAT_INTERVAL_MS);
    }

    function probeLocalZebraPresence(forceProbe) {
        if (!isEstacionDepositoEnabled()) {
            stationBridgeState = {
                status: 'off',
                reason: null,
                telemetry: null,
                lastCheckedAt: Date.now(),
                lastError: ''
            };
            clearPhysicalPresence();
            renderEstacionDepositoWidget();
            return Promise.resolve(stationBridgeState);
        }

        if (!originalFetch) {
            stationBridgeState = {
                status: 'offline',
                reason: 'bridge_unreachable',
                telemetry: null,
                lastCheckedAt: Date.now(),
                lastError: 'Fetch no disponible en este navegador'
            };
            clearPhysicalPresence();
            renderEstacionDepositoWidget();
            return Promise.resolve(stationBridgeState);
        }

        if (loopbackProbeInFlight && loopbackProbePromise) {
            return loopbackProbePromise;
        }

        if (!forceProbe && (Date.now() - lastLoopbackProbeTs) < 5500) {
            return Promise.resolve(stationBridgeState);
        }

        loopbackProbeInFlight = true;
        lastLoopbackProbeTs = Date.now();
        if (stationBridgeState.status === 'off') {
            stationBridgeState.status = 'checking';
            renderEstacionDepositoWidget();
        }

        var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timeoutId = controller ? setTimeout(function() {
            try { controller.abort(); } catch (e) {}
        }, PROBE_TIMEOUT_MS) : null;

        var fetchOpts = {
            method: 'GET',
            mode: 'cors',
            cache: 'no-store'
        };
        if (controller) fetchOpts.signal = controller.signal;

        loopbackProbePromise = originalFetch(LOCAL_BRIDGE_PROBE_URL, fetchOpts)
            .then(function(r) {
                if (timeoutId) clearTimeout(timeoutId);
                return r && r.ok ? r.json() : null;
            })
            .then(function(data) {
                loopbackProbeInFlight = false;
                loopbackProbePromise = null;

                if (data && data.ok && data.station === 'PCALMACEN_VERIFIED' && data.token) {
                    if (data.printerShareOk === false) {
                        clearPhysicalPresence();
                        stationBridgeState = {
                            status: 'degraded',
                            reason: 'printer_offline',
                            telemetry: data,
                            lastCheckedAt: Date.now(),
                            lastError: 'Impresora "' + (data.printerName || data.printer || 'Zebra') + '" en estado ' + (data.printerStatusText || 'OFFLINE')
                        };
                    } else if (data.cloudPollerOk === false) {
                        clearPhysicalPresence();
                        stationBridgeState = {
                            status: 'degraded',
                            reason: 'cloud_poller_error',
                            telemetry: data,
                            lastCheckedAt: Date.now(),
                            lastError: data.lastCloudError || 'El puente local no puede autenticar o conectar contra Cloud'
                        };
                    } else {
                        window.__LAMDA_PHYSICAL_PRESENCE__ = {
                            verified: true,
                            station: 'PCALMACEN_VERIFIED',
                            token: String(data.token),
                            ts: Date.now()
                        };
                        stationBridgeState = {
                            status: 'ready',
                            reason: null,
                            telemetry: data,
                            lastCheckedAt: Date.now(),
                            lastError: ''
                        };
                    }
                } else {
                    clearPhysicalPresence();
                    stationBridgeState = {
                        status: 'offline',
                        reason: 'bridge_unreachable',
                        telemetry: data || null,
                        lastCheckedAt: Date.now(),
                        lastError: 'Respuesta inválida del puente local :3099'
                    };
                }
                renderEstacionDepositoWidget();
                renderZebraBanner((window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue) || null);
                return stationBridgeState;
            })
            .catch(function(err) {
                if (timeoutId) clearTimeout(timeoutId);
                loopbackProbeInFlight = false;
                loopbackProbePromise = null;
                clearPhysicalPresence();

                var isAbort = Boolean(err && err.name === 'AbortError');
                return checkPnaPermissionDenied().then(function(pnaDenied) {
                    var bridgeSt = window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue && window.__LAMDA_ENV_STATUS__.zebraQueue.bridgeStatus;
                    var hbMs = (bridgeSt && bridgeSt.last_heartbeat_at) ? new Date(bridgeSt.last_heartbeat_at).getTime() : 0;
                    var cloudHasRecentBridge = hbMs > 0 && (Date.now() - hbMs) < 25000;

                    if (pnaDenied || (!isAbort && cloudHasRecentBridge)) {
                        stationBridgeState = {
                            status: 'degraded',
                            reason: 'pna_blocked',
                            telemetry: null,
                            lastCheckedAt: Date.now(),
                            lastError: pnaDenied
                                ? 'Chrome bloqueó "Acceso a la red local" (PNA) para 127.0.0.1:3099'
                                : 'Puente vivo en PcAlmacen según Cloud, pero bloqueado desde este navegador (PNA o PC distinta)'
                        };
                    } else if (isAbort) {
                        stationBridgeState = {
                            status: 'offline',
                            reason: 'timeout',
                            telemetry: null,
                            lastCheckedAt: Date.now(),
                            lastError: 'Timeout (>1.5s) intentando conectar con 127.0.0.1:3099'
                        };
                    } else {
                        stationBridgeState = {
                            status: 'offline',
                            reason: 'bridge_unreachable',
                            telemetry: null,
                            lastCheckedAt: Date.now(),
                            lastError: (err && err.message) ? err.message : 'No hay servicio escuchando en 127.0.0.1:3099'
                        };
                    }
                    renderEstacionDepositoWidget();
                    renderZebraBanner((window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue) || null);
                    return stationBridgeState;
                });
            });

        return loopbackProbePromise;
    }

    function setEstacionDepositoEnabled(enabled) {
        var nextVal = Boolean(enabled);
        try {
            localStorage.setItem(ESTACION_DEPOSITO_KEY, nextVal ? '1' : '0');
        } catch (e) {}

        if (!nextVal) {
            stopStationHeartbeat();
            clearPhysicalPresence();
            stationBridgeState = {
                status: 'off',
                reason: null,
                telemetry: null,
                lastCheckedAt: Date.now(),
                lastError: ''
            };
            renderEstacionDepositoWidget();
            renderZebraBanner((window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue) || null);
            showZebraToast('📤 Estación Depósito OFF: las etiquetas se enviarán a Cola Diferida.', 'info');
            return Promise.resolve(stationBridgeState);
        }

        stationBridgeState.status = 'checking';
        renderEstacionDepositoWidget();
        startStationHeartbeat();
        return probeLocalZebraPresence(true).then(function(st) {
            if (st.status === 'ready') {
                showZebraToast('🟢 Estación Depósito ON: Zebra Local Lista.', 'success');
            } else {
                openEstacionDepositoDiagnosticModal({ forPendingPrint: false });
            }
            return st;
        });
    }

    function isZebraPrintEndpoint(urlStr, method) {
        var m = String(method || 'GET').toUpperCase();
        if (m !== 'POST') return false;
        if (!urlStr || typeof urlStr !== 'string') return false;
        var clean = urlStr.split('?')[0].toLowerCase();
        return (
            clean.indexOf('/api/produccion/articulos/imprimir-etiqueta') !== -1 ||
            clean.indexOf('/api/produccion/ingredientes/imprimir-etiqueta') !== -1 ||
            clean.indexOf('/api/imprimir-personalizada') !== -1 ||
            /\\/api\\/imprimir\\/?$/.test(clean) ||
            /\\/api\\/etiquetas\\/(ingrediente|lote|tratamiento|sector|texto)/.test(clean)
        );
    }

    function cloneInitWithPhysicalHeaders(init) {
        var nextInit = init ? Object.assign({}, init) : {};
        var p = window.__LAMDA_PHYSICAL_PRESENCE__;
        if (typeof Headers !== 'undefined' && nextInit.headers instanceof Headers) {
            var clonedHeaders = new Headers(nextInit.headers);
            clonedHeaders.set('X-Lamda-Physical-Station', p.station);
            clonedHeaders.set('X-Lamda-Physical-Token', p.token);
            nextInit.headers = clonedHeaders;
        } else {
            var hdrs = Object.assign({}, nextInit.headers || {});
            hdrs['X-Lamda-Physical-Station'] = p.station;
            hdrs['X-Lamda-Physical-Token'] = p.token;
            nextInit.headers = hdrs;
        }
        return nextInit;
    }

    function stripPhysicalHeaders(init) {
        var nextInit = init ? Object.assign({}, init) : {};
        if (typeof Headers !== 'undefined' && nextInit.headers instanceof Headers) {
            var clonedHeaders = new Headers(nextInit.headers);
            clonedHeaders.delete('X-Lamda-Physical-Station');
            clonedHeaders.delete('X-Lamda-Physical-Token');
            nextInit.headers = clonedHeaders;
        } else if (nextInit.headers) {
            var hdrs = Object.assign({}, nextInit.headers);
            delete hdrs['X-Lamda-Physical-Station'];
            delete hdrs['X-Lamda-Physical-Token'];
            nextInit.headers = hdrs;
        }
        return nextInit;
    }

    // 1. Interceptar window.fetch (Resolución Cloud + Switch Determinista Estación Depósito)
    if (originalFetch) {
        window.fetch = function(input, init) {
            var targetUrl = '';
            var reqMethod = (init && init.method) ? init.method : ((input && typeof Request !== 'undefined' && input instanceof Request && input.method) ? input.method : 'GET');
            if (typeof input === 'string') {
                input = window.LAMDA_RESOLVE_URL(input);
                targetUrl = input;
            } else if (input && typeof Request !== 'undefined' && input instanceof Request && input.url) {
                var resolved = window.LAMDA_RESOLVE_URL(input.url);
                targetUrl = resolved;
                if (resolved !== input.url) {
                    input = new Request(resolved, input);
                }
            }

            if (isLoopbackPresenceUrl(targetUrl)) {
                return originalFetch(input, init);
            }

            if (isZebraPrintEndpoint(targetUrl, reqMethod)) {
                if (Date.now() < cancelPrintSuppressUntil) {
                    return Promise.reject(new Error('Impresión cancelada por el operador (Puente local no disponible).'));
                }

                // Modo Laboratorio: dejar pasar sin exigir hardware local ni abrir modales
                if (isStrictLaboratorioMode()) {
                    return originalFetch(input, stripPhysicalHeaders(init));
                }

                // Modo OFF: jamás inyectar presencia, enviar directo a cola diferida
                if (!isEstacionDepositoEnabled()) {
                    return originalFetch(input, stripPhysicalHeaders(init)).then(function(resp) {
                        if (resp && resp.ok && isCloudSinglePortOrigin()) {
                            showZebraToast('📤 Enviada a Cola de Impresión del Depósito (Estación Local OFF)', 'info');
                            setTimeout(pollSystemStatus, 650);
                        }
                        return resp;
                    });
                }

                // Modo ON: garantizar latido fresco y decidir de forma determinista
                var tokenFresh = hasActivePhysicalPresence() && window.__LAMDA_PHYSICAL_PRESENCE__ && (Date.now() - window.__LAMDA_PHYSICAL_PRESENCE__.ts) < 20000;
                var ensureProbe = tokenFresh ? Promise.resolve(stationBridgeState) : probeLocalZebraPresence(true);

                return ensureProbe.then(function(st) {
                    if (st && st.status === 'ready' && hasActivePhysicalPresence()) {
                        return originalFetch(input, cloneInitWithPhysicalHeaders(init)).then(function(resp) {
                            if (resp && resp.ok) {
                                showZebraToast('⚡ Etiqueta enviada directo a Zebra Local', 'success');
                                setTimeout(pollSystemStatus, 1800);
                                setTimeout(pollSystemStatus, 6500);
                            }
                            return resp;
                        });
                    }

                    // Puente caído / PNA bloqueado / impresora offline: alertar al operador
                    return openEstacionDepositoDiagnosticModal({ forPendingPrint: true }).then(function(choice) {
                        if (choice === 'retry_ready' && hasActivePhysicalPresence()) {
                            return originalFetch(input, cloneInitWithPhysicalHeaders(init)).then(function(resp) {
                                if (resp && resp.ok) {
                                    showZebraToast('⚡ Etiqueta enviada directo a Zebra Local', 'success');
                                    setTimeout(pollSystemStatus, 1800);
                                    setTimeout(pollSystemStatus, 6500);
                                }
                                return resp;
                            });
                        }
                        if (choice === 'queue_deferred') {
                            return originalFetch(input, stripPhysicalHeaders(init)).then(function(resp) {
                                if (resp && resp.ok) {
                                    showZebraToast('📤 Etiqueta enviada a Cola Diferida del Depósito.', 'warn');
                                    setTimeout(pollSystemStatus, 650);
                                }
                                return resp;
                            });
                        }
                        cancelPrintSuppressUntil = Date.now() + 2000;
                        return Promise.reject(new Error('Impresión cancelada: revisá el Puente Local Zebra antes de imprimir.'));
                    });
                });
            }

            if (hasActivePhysicalPresence()) {
                init = cloneInitWithPhysicalHeaders(init);
            }

            return originalFetch(input, init);
        };
    }

    // 2. Interceptar XMLHttpRequest (usado por Axios y llamadas legacy)
    if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
        var originalXhrOpen = XMLHttpRequest.prototype.open;
        var originalXhrSend = XMLHttpRequest.prototype.send;
        XMLHttpRequest.prototype.open = function(method, url) {
            var args = Array.prototype.slice.call(arguments);
            if (typeof url === 'string') {
                args[1] = window.LAMDA_RESOLVE_URL(url);
                this.__lamdaTargetUrl = args[1];
            }
            return originalXhrOpen.apply(this, args);
        };
        XMLHttpRequest.prototype.send = function() {
            try {
                if (!isLoopbackPresenceUrl(this.__lamdaTargetUrl || '') && hasActivePhysicalPresence()) {
                    var p = window.__LAMDA_PHYSICAL_PRESENCE__;
                    this.setRequestHeader('X-Lamda-Physical-Station', p.station);
                    this.setRequestHeader('X-Lamda-Physical-Token', p.token);
                }
            } catch (e) {}
            return originalXhrSend.apply(this, arguments);
        };
    }

    // 3. Interceptar window.open
    if (typeof window.open === 'function') {
        var originalWindowOpen = window.open.bind(window);
        window.open = function(url, target, features) {
            if (typeof url === 'string') {
                url = window.LAMDA_RESOLVE_URL(url);
            }
            return originalWindowOpen(url, target, features);
        };
    }

    // 4. Reescritura proactiva de enlaces DOM + Intercepción de clics/touch en <a href="...">
    function shouldRewriteHref(href) {
        if (!href || typeof href !== 'string') return false;
        if (href.indexOf('javascript:') === 0 || href.charAt(0) === '#' || href.indexOf('mailto:') === 0 || href.indexOf('tel:') === 0) {
            return false;
        }
        return (
            /^https?:\\/\\/(localhost|127\\.0\\.0\\.1|[^/:]+\\.lamdaser\\.com):300[0-5]/i.test(href) ||
            /^\\/presupuestos(\\/|$)/i.test(href) ||
            /^\\/(pages|documentos)\\//i.test(href)
        );
    }

    function rewriteAllDomLinks(rootNode) {
        if (!isCloudSinglePortOrigin()) return;
        try {
            var scope = (rootNode && rootNode.querySelectorAll) ? rootNode : document;
            var anchors = scope.querySelectorAll('a[href]');
            for (var i = 0; i < anchors.length; i++) {
                var a = anchors[i];
                var href = a.getAttribute('href');
                if (shouldRewriteHref(href)) {
                    var resolved = window.LAMDA_RESOLVE_URL(href);
                    if (resolved && resolved !== href) {
                        a.setAttribute('href', resolved);
                    }
                }
            }
            var clickEls = scope.querySelectorAll('[onclick*="localhost:300"], [onclick*="127.0.0.1:300"]');
            for (var j = 0; j < clickEls.length; j++) {
                var el = clickEls[j];
                var rawOnclick = el.getAttribute('onclick') || '';
                var updatedOnclick = rawOnclick.replace(/https?:\\/\\/(localhost|127\\.0\\.0\\.1|[^/:]+\\.lamdaser\\.com):300[0-5][^'"\\s)]*/gi, function(m) {
                    return window.LAMDA_RESOLVE_URL(m);
                });
                if (updatedOnclick !== rawOnclick) {
                    el.setAttribute('onclick', updatedOnclick);
                }
            }
        } catch (e) {}
    }

    function handleAnchorInteraction(e) {
        var anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!anchor) return;
        var href = anchor.getAttribute('href');
        if (shouldRewriteHref(href)) {
            var resolved = window.LAMDA_RESOLVE_URL(href);
            if (resolved && resolved !== href) {
                anchor.setAttribute('href', resolved);
            }
        }
    }

    document.addEventListener('click', handleAnchorInteraction, true);
    document.addEventListener('auxclick', handleAnchorInteraction, true);
    document.addEventListener('touchstart', handleAnchorInteraction, { capture: true, passive: true });

    // 4B. Sincronizar token localStorage -> Cookie HttpOnly (lamda_cloud_jwt)
    function syncAuthCookieIfPresent() {
        try {
            var tok = localStorage.getItem('token') || '';
            var tokSource = tok ? 'token' : '';
            if (!tok) {
                var rawChofer = localStorage.getItem('sesion_chofer') || sessionStorage.getItem('sesion_chofer');
                if (rawChofer) {
                    var parsed = JSON.parse(rawChofer);
                    if (parsed && parsed.token) {
                        tok = parsed.token;
                        tokSource = 'sesion_chofer';
                    }
                }
            }
            if (!tok || sessionStorage.getItem('__lamda_cookie_synced__') === tok) return;
            if (originalFetch) {
                originalFetch('/api/system/auth/sync-cookie', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
                    body: JSON.stringify({ token: tok })
                }).then(function(r) {
                    if (!r) return;
                    if (r.status === 401) {
                        if (tokSource === 'token') localStorage.removeItem('token');
                        sessionStorage.removeItem('__lamda_cookie_synced__');
                        return;
                    }
                    if (r.ok) {
                        return r.json().then(function(data) {
                            if (data && data.clear_stale_local_token) {
                                if (tokSource === 'token') localStorage.removeItem('token');
                                sessionStorage.removeItem('__lamda_cookie_synced__');
                            } else {
                                sessionStorage.setItem('__lamda_cookie_synced__', tok);
                            }
                        }).catch(function() {
                            sessionStorage.setItem('__lamda_cookie_synced__', tok);
                        });
                    }
                }).catch(function() {});
            }
        } catch (e) {}
    }
    syncAuthCookieIfPresent();

    // 5. Franja de MODO LABORATORIO + Alerta Base Local Emergencia + Alerta Huérfanas + Bandeja Zebra Retenida
    var labBannerEl = null;
    var labBannerShownOnce = false;
    var labBannerDismissTimer = null;
    var zebraBannerEl = null;
    var zebraModalEl = null;
    var lastZebraItems = [];
    var localEmergencyBannerEl = null;
    var localCloudReachableState = null;
    var localReachCheckRunning = false;
    var orphanBannerEl = null;
    var orphanModalEl = null;
    var lastOrphanAlert = null;

    function isPrintOrHeadlessContext() {
        try {
            var search = (window.location && window.location.search) ? String(window.location.search).toLowerCase() : '';
            if (search.indexOf('headless_pdf=1') !== -1) return true;
            var pathLow = (window.location && window.location.pathname) ? String(window.location.pathname).toLowerCase() : '';
            if (
                pathLow.endsWith('/imprimir-presupuesto.html') ||
                pathLow.endsWith('/ver-factura.html') ||
                pathLow.endsWith('/imprimir-historial.html')
            ) {
                return true;
            }
            if (typeof navigator !== 'undefined') {
                if (navigator.webdriver === true) return true;
                if (/HeadlessChrome/i.test(navigator.userAgent || '')) return true;
            }
            if (typeof window.matchMedia === 'function' && window.matchMedia('print').matches) {
                return true;
            }
        } catch (e) {}
        return false;
    }

    function ensureRuntimePrintGuardStyle() {
        try {
            if (!document.head || document.getElementById('lamda-runtime-print-guard')) return;
            var styleEl = document.createElement('style');
            styleEl.id = 'lamda-runtime-print-guard';
            styleEl.textContent =
                '@media print { ' +
                '#lamda-system-top-banners, ' +
                '#lamda-local-emergency-banner, ' +
                '#lamda-subtle-env-watermark, ' +
                '#lamda-zebra-queue-banner, ' +
                '#lamda-orphan-audit-banner, ' +
                '#lamda-estacion-deposito-widget, ' +
                '#lamda-zebra-toast, ' +
                '#lamda-estacion-diag-modal, ' +
                '#lamda-lab-mode-banner { display: none !important; visibility: hidden !important; } ' +
                'body { padding-top: 0 !important; } ' +
                '}';
            document.head.appendChild(styleEl);
        } catch (e) {}
    }

    function removeAllRuntimeOverlays() {
        var ids = [
            'lamda-system-top-banners',
            'lamda-local-emergency-banner',
            'lamda-subtle-env-watermark',
            'lamda-zebra-queue-banner',
            'lamda-orphan-audit-banner',
            'lamda-estacion-deposito-widget',
            'lamda-zebra-toast',
            'lamda-estacion-diag-modal',
            'lamda-lab-mode-banner'
        ];
        for (var i = 0; i < ids.length; i++) {
            var el = document.getElementById(ids[i]);
            if (el) el.remove();
        }
        try {
            if (document.body) document.body.style.paddingTop = '';
        } catch (e) {}
    }

    function ensureTopContainer() {
        if (isPrintOrHeadlessContext()) return null;
        var container = document.getElementById('lamda-system-top-banners');
        if (!container && document.body) {
            container = document.createElement('div');
            container.id = 'lamda-system-top-banners';
            container.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483640;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;pointer-events:none;';
            document.body.insertBefore(container, document.body.firstChild);
        }
        return container;
    }

    function dismissLabBanner() {
        if (labBannerDismissTimer) {
            clearTimeout(labBannerDismissTimer);
            labBannerDismissTimer = null;
        }
        if (!labBannerEl) return;
        labBannerEl.style.opacity = '0';
        labBannerEl.style.transform = 'translateY(-100%)';
        setTimeout(function() {
            if (labBannerEl) {
                labBannerEl.remove();
                labBannerEl = null;
            }
        }, 350);
    }

    function renderLabBanner(status) {
        if (isPrintOrHeadlessContext() || !status || !status.isLaboratorio) {
            if (labBannerEl) {
                labBannerEl.remove();
                labBannerEl = null;
            }
            return;
        }
        if (document.title && document.title.indexOf('[PRUEBAS]') === -1) {
            document.title = '[PRUEBAS] ' + document.title;
        }
        if (labBannerShownOnce) return;
        labBannerShownOnce = true;
        var container = ensureTopContainer();
        if (!container) return;
        if (!labBannerEl) {
            labBannerEl = document.createElement('div');
            labBannerEl.id = 'lamda-lab-mode-banner';
            labBannerEl.style.cssText = [
                'background: repeating-linear-gradient(135deg, #b45309, #b45309 18px, #92400e 18px, #92400e 36px);',
                'color: #fffbeb;',
                'padding: 6px 14px;',
                'font-size: 12px;',
                'font-weight: 800;',
                'letter-spacing: 0.2px;',
                'text-align: center;',
                'border-bottom: 2px solid #fde68a;',
                'box-shadow: 0 3px 10px rgba(0,0,0,0.35);',
                'display: flex;',
                'align-items: center;',
                'justify-content: center;',
                'gap: 10px;',
                'flex-wrap: wrap;',
                'pointer-events: auto;',
                'transition: opacity 0.35s ease, transform 0.35s ease;'
            ].join('');
            container.appendChild(labBannerEl);
        }
        labBannerEl.innerHTML =
            '<span style="background:#fef3c7;color:#78350f;padding:2px 8px;border-radius:4px;font-weight:900;">🛠️ MODO LABORATORIO / PRUEBAS</span>' +
            '<span>BASE DE DATOS: <strong style="color:#fde68a;text-decoration:underline;">' + (status.dbName || 'etiquetas_pruebas') + '</strong> — NO USAR PARA OPERACIÓN REAL</span>' +
            '<span style="font-size:11px;background:rgba(0,0,0,0.35);padding:2px 8px;border-radius:4px;">🔒 Supabase B2B Desconectado · WhatsApp Saliente Bloqueado · ARCA Homologación · Zebra Física Simulada</span>' +
            '<button id="lamda-lab-banner-close" title="Ocultar aviso" style="background:rgba(255,255,255,0.15);border:1px solid rgba(255,255,255,0.3);color:#fffbeb;border-radius:4px;padding:1px 7px;cursor:pointer;font-size:11px;font-weight:800;">✕</button>';
        var btnCloseLab = document.getElementById('lamda-lab-banner-close');
        if (btnCloseLab) btnCloseLab.onclick = dismissLabBanner;
        labBannerDismissTimer = setTimeout(dismissLabBanner, 4500);
    }

    function escapeHtmlSafe(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function classifyZebraQueueForBanner(zebraQueue, nowMs) {
        var now = typeof nowMs === 'number' ? nowMs : Date.now();
        var items = (zebraQueue && Array.isArray(zebraQueue.items)) ? zebraQueue.items : [];
        var pendingConfirmation = [];
        var releasedFresh = [];
        var releasedStalled = [];

        for (var i = 0; i < items.length; i++) {
            var it = items[i];
            if (!it) continue;
            if (it.estado === 'LIBERADA_PARA_IMPRIMIR') {
                var rawRef = it.updated_at || it.created_at;
                var refMs = rawRef ? new Date(rawRef).getTime() : 0;
                var ageMs = refMs > 0 ? Math.max(0, now - refMs) : STALLED_LIBERADA_MS + 1;
                if (ageMs < STALLED_LIBERADA_MS) {
                    releasedFresh.push(it);
                } else {
                    releasedStalled.push(it);
                }
            } else if (it.estado === 'PENDIENTE_CONFIRMACION_GALPON') {
                pendingConfirmation.push(it);
            }
        }

        return {
            pendingConfirmation: pendingConfirmation,
            releasedFresh: releasedFresh,
            releasedStalled: releasedStalled,
            visibleItems: pendingConfirmation.concat(releasedStalled)
        };
    }

    function openZebraModal() {
        if (zebraModalEl) zebraModalEl.remove();
        zebraModalEl = document.createElement('div');
        zebraModalEl.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.75);z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;';
        var rowsHtml = '';
        if (!lastZebraItems || lastZebraItems.length === 0) {
            rowsHtml = '<tr><td colspan="5" style="padding:16px;text-align:center;color:#94a3b8;">No hay etiquetas retenidas o estancadas en la cola.</td></tr>';
        } else {
            for (var i = 0; i < lastZebraItems.length; i++) {
                var it = lastZebraItems[i];
                var fecha = it.created_at ? new Date(it.created_at).toLocaleString('es-AR') : '-';
                var estLabel = it.estado === 'LIBERADA_PARA_IMPRIMIR'
                    ? '<span style="background:#78350f;color:#fde68a;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;">⏳ Liberada sin retirar</span>'
                    : '<span style="background:#1e3a8a;color:#bfdbfe;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:700;">⏸️ Pendiente Galpón</span>';
                rowsHtml += '<tr style="border-bottom:1px solid #334155;">' +
                    '<td style="padding:8px 10px;font-weight:700;color:#e2e8f0;">#' + escapeHtmlSafe(it.id) + '</td>' +
                    '<td style="padding:8px 10px;color:#cbd5e1;">' + escapeHtmlSafe(it.tipo_etiqueta || 'ZPL') + '</td>' +
                    '<td style="padding:8px 10px;color:#f8fafc;">' + escapeHtmlSafe(it.descripcion || '-') + '</td>' +
                    '<td style="padding:8px 10px;">' + estLabel + '</td>' +
                    '<td style="padding:8px 10px;color:#94a3b8;font-size:12px;">' + escapeHtmlSafe(fecha) + '</td>' +
                    '</tr>';
            }
        }
        var btnReleaseLabel = isEstacionDepositoEnabled() ? '🖨️ Vaciar cola en Zebra' : '▶️ Imprimir Todas Ahora';
        zebraModalEl.innerHTML =
            '<div style="background:#0f172a;color:#f8fafc;border:1px solid #38bdf8;border-radius:10px;max-width:820px;width:100%;max-height:82vh;display:flex;flex-direction:column;box-shadow:0 20px 45px rgba(0,0,0,0.6);">' +
                '<div style="padding:14px 18px;border-bottom:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;">' +
                    '<div style="font-weight:800;font-size:16px;">🖨️ Bandeja de Etiquetas Zebra (' + (lastZebraItems ? lastZebraItems.length : 0) + ')</div>' +
                    '<button id="lamda-zebra-modal-close" style="background:transparent;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">✕</button>' +
                '</div>' +
                '<div style="padding:12px 18px;overflow-y:auto;flex:1;">' +
                    '<table style="width:100%;border-collapse:collapse;font-size:13px;text-align:left;">' +
                        '<thead><tr style="border-bottom:2px solid #334155;color:#38bdf8;">' +
                            '<th style="padding:8px 10px;">ID</th>' +
                            '<th style="padding:8px 10px;">Tipo</th>' +
                            '<th style="padding:8px 10px;">Descripción</th>' +
                            '<th style="padding:8px 10px;">Estado</th>' +
                            '<th style="padding:8px 10px;">Encolada</th>' +
                        '</tr></thead>' +
                        '<tbody>' + rowsHtml + '</tbody>' +
                    '</table>' +
                '</div>' +
                '<div style="padding:12px 18px;border-top:1px solid #1e293b;display:flex;justify-content:flex-end;gap:10px;">' +
                    '<button id="lamda-zebra-modal-discard" style="background:#7f1d1d;color:#fecaca;border:1px solid #ef4444;padding:7px 14px;border-radius:6px;font-weight:700;cursor:pointer;">🗑️ Descartar Todas</button>' +
                    '<button id="lamda-zebra-modal-release" style="background:#0284c7;color:#fff;border:1px solid #38bdf8;padding:7px 16px;border-radius:6px;font-weight:800;cursor:pointer;">' + btnReleaseLabel + '</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(zebraModalEl);
        document.getElementById('lamda-zebra-modal-close').onclick = function() { zebraModalEl.remove(); zebraModalEl = null; };
        document.getElementById('lamda-zebra-modal-release').onclick = function() { triggerZebraReleaseAll(); if (zebraModalEl) { zebraModalEl.remove(); zebraModalEl = null; } };
        document.getElementById('lamda-zebra-modal-discard').onclick = function() { triggerZebraDiscardAll(); if (zebraModalEl) { zebraModalEl.remove(); zebraModalEl = null; } };
    }

    function executeReleaseAllRequest() {
        return fetch('/api/system/print-queue/release-all', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
            .then(function(r) { return r.json(); })
            .then(function(res) {
                showZebraToast('🖨️ Cola liberada hacia el Agente Zebra del Depósito.', 'success');
                pollSystemStatus();
                setTimeout(pollSystemStatus, 1800);
                setTimeout(pollSystemStatus, 6500);
                return res;
            })
            .catch(function(err) {
                console.error('[ZEBRA-BRIDGE] Error liberando cola:', err);
                showZebraToast('❌ Error liberando cola Zebra: ' + err.message, 'error');
            });
    }

    function triggerZebraReleaseAll() {
        if (isEstacionDepositoEnabled() && stationBridgeState.status !== 'ready') {
            return probeLocalZebraPresence(true).then(function(st) {
                if (st.status === 'ready') {
                    return executeReleaseAllRequest();
                }
                return openEstacionDepositoDiagnosticModal({ forPendingPrint: true, releaseQueueMode: true }).then(function(choice) {
                    if (choice === 'retry_ready' || choice === 'queue_deferred') {
                        return executeReleaseAllRequest();
                    }
                });
            });
        }
        return executeReleaseAllRequest();
    }

    function triggerZebraDiscardAll() {
        if (!window.confirm('¿Descartar todas las etiquetas retenidas en la cola Zebra? Esta acción no las imprimirá.')) return;
        fetch('/api/system/print-queue/discard-all', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
            .then(function(r) { return r.json(); })
            .then(function() { pollSystemStatus(); })
            .catch(function(err) { console.error('[ZEBRA-BRIDGE] Error descartando cola:', err); });
    }

    function renderZebraBanner(zebraQueue) {
        if (stalledRecheckTimer) {
            clearTimeout(stalledRecheckTimer);
            stalledRecheckTimer = null;
        }
        if (isPrintOrHeadlessContext()) {
            if (zebraBannerEl) {
                zebraBannerEl.remove();
                zebraBannerEl = null;
            }
            return;
        }

        var classified = classifyZebraQueueForBanner(zebraQueue, Date.now());
        lastZebraItems = classified.visibleItems;

        if (classified.releasedFresh.length > 0) {
            stalledRecheckTimer = setTimeout(function() {
                if (window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue) {
                    renderZebraBanner(window.__LAMDA_ENV_STATUS__.zebraQueue);
                }
            }, STALLED_LIBERADA_MS + 300);
        }

        var pendingCount = classified.pendingConfirmation.length;
        var stalledCount = classified.releasedStalled.length;

        if (pendingCount <= 0 && stalledCount <= 0) {
            if (zebraBannerEl) {
                zebraBannerEl.remove();
                zebraBannerEl = null;
            }
            return;
        }

        var container = ensureTopContainer();
        if (!container) return;
        if (!zebraBannerEl) {
            zebraBannerEl = document.createElement('div');
            zebraBannerEl.id = 'lamda-zebra-queue-banner';
            container.appendChild(zebraBannerEl);
        }

        var isStalled = stalledCount > 0;
        zebraBannerEl.style.cssText = [
            isStalled
                ? 'background: linear-gradient(90deg, #7c2d12, #991b1b); border-bottom: 2px solid #fbbf24;'
                : 'background: linear-gradient(90deg, #0f172a, #1e3a8a); border-bottom: 2px solid #38bdf8;',
            'color: #f8fafc;',
            'padding: 7px 16px;',
            'font-size: 13px;',
            'font-weight: 700;',
            'display: flex;',
            'align-items: center;',
            'justify-content: center;',
            'gap: 10px;',
            'flex-wrap: wrap;',
            'pointer-events: auto;'
        ].join('');

        var releaseText = isEstacionDepositoEnabled()
            ? '🖨️ Vaciar cola en Zebra (' + pendingCount + ')'
            : '▶️ Imprimir Todas Ahora';

        var messageHtml = '';
        if (isStalled) {
            messageHtml = '<span>⚠️ <strong>Agente Zebra sin retirar:</strong> Hay <span style="background:#fbbf24;color:#450a0a;padding:1px 7px;border-radius:999px;font-weight:900;">' + stalledCount + '</span> etiqueta(s) liberada(s) hace &gt; 6 s esperando al Agente Zebra de PcAlmacen' +
                (pendingCount > 0 ? ' (+ ' + pendingCount + ' retenida/s)' : '') + '</span>';
        } else {
            messageHtml = '<span>🖨️ <strong>Cola Zebra Retenida:</strong> Tenés <span style="background:#38bdf8;color:#0f172a;padding:1px 7px;border-radius:999px;font-weight:900;">' + pendingCount + '</span> etiqueta(s) pendiente(s) de confirmación en el galpón</span>';
        }

        zebraBannerEl.innerHTML =
            messageHtml +
            (pendingCount > 0 ? '<button id="lamda-btn-zebra-release" style="background:#0284c7;color:#fff;border:1px solid #7dd3fc;padding:3px 10px;border-radius:5px;font-weight:800;cursor:pointer;font-size:12px;">' + releaseText + '</button>' : '') +
            (isStalled ? '<button id="lamda-btn-zebra-diag" style="background:#f59e0b;color:#111827;border:1px solid #fde68a;padding:3px 10px;border-radius:5px;font-weight:800;cursor:pointer;font-size:12px;">🛠️ Diagnóstico Puente</button>' : '') +
            '<button id="lamda-btn-zebra-view" style="background:#1e293b;color:#e2e8f0;border:1px solid #475569;padding:3px 10px;border-radius:5px;font-weight:700;cursor:pointer;font-size:12px;">👁️ Ver Lista</button>' +
            '<button id="lamda-btn-zebra-discard" style="background:#7f1d1d;color:#fecaca;border:1px solid #f87171;padding:3px 10px;border-radius:5px;font-weight:700;cursor:pointer;font-size:12px;">🗑️ Descartar</button>';

        var btnRel = document.getElementById('lamda-btn-zebra-release');
        var btnDiag = document.getElementById('lamda-btn-zebra-diag');
        var btnView = document.getElementById('lamda-btn-zebra-view');
        var btnDisc = document.getElementById('lamda-btn-zebra-discard');
        if (btnRel) btnRel.onclick = triggerZebraReleaseAll;
        if (btnDiag) btnDiag.onclick = function() { openEstacionDepositoDiagnosticModal({ forPendingPrint: false }); };
        if (btnView) btnView.onclick = openZebraModal;
        if (btnDisc) btnDisc.onclick = triggerZebraDiscardAll;
    }

    function ensureEstacionDepositoStyles() {
        try {
            if (!document.head || document.getElementById('lamda-estacion-deposito-styles')) return;
            var st = document.createElement('style');
            st.id = 'lamda-estacion-deposito-styles';
            st.textContent =
                '.lamda-estacion-widget { display:inline-flex; align-items:center; gap:6px; padding:4px 8px; border-radius:999px; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; font-size:11.5px; font-weight:700; border:1px solid #cbd5e1; background:#f8fafc; color:#334155; box-shadow:0 1px 2px rgba(15,23,42,0.06); white-space:nowrap; vertical-align:middle; }' +
                '.lamda-estacion-widget.is-dark-header { background:rgba(15,23,42,0.45); border-color:rgba(255,255,255,0.38); color:#f8fafc; backdrop-filter:blur(6px); }' +
                '.lamda-estacion-widget.is-floating { position:fixed; bottom:8px; left:10px; z-index:2147483610; box-shadow:0 4px 14px rgba(15,23,42,0.2); }' +
                '.lamda-estacion-toggle { display:inline-flex; align-items:center; gap:5px; border:none; background:transparent; color:inherit; font:inherit; cursor:pointer; padding:2px 4px; border-radius:999px; }' +
                '.lamda-estacion-toggle:hover { background:rgba(148,163,184,0.16); }' +
                '.lamda-estacion-pill { padding:2px 7px; border-radius:999px; font-size:10.5px; font-weight:800; letter-spacing:0.3px; }' +
                '.lamda-estacion-pill.off { background:#e2e8f0; color:#475569; }' +
                '.lamda-estacion-widget.is-dark-header .lamda-estacion-pill.off { background:rgba(255,255,255,0.18); color:#e2e8f0; }' +
                '.lamda-estacion-pill.on { background:#10b981; color:#022c22; }' +
                '.lamda-estacion-status { display:inline-flex; align-items:center; gap:4px; border:1px solid transparent; border-radius:999px; padding:2px 8px; font-size:11px; font-weight:800; cursor:pointer; }' +
                '.lamda-estacion-status.ready { background:#dcfce7; color:#166534; border-color:#86efac; }' +
                '.lamda-estacion-status.degraded { background:#fef3c7; color:#92400e; border-color:#fcd34d; }' +
                '.lamda-estacion-status.offline { background:#fee2e2; color:#991b1b; border-color:#fca5a5; }' +
                '.lamda-estacion-status.checking { background:#e0f2fe; color:#075985; border-color:#7dd3fc; }' +
                '.lamda-estacion-flush { background:#0284c7; color:#fff; border:1px solid #38bdf8; border-radius:999px; padding:2px 9px; font-size:11px; font-weight:800; cursor:pointer; }' +
                '.lamda-estacion-flush:hover { background:#0369a1; }';
            document.head.appendChild(st);
        } catch (e) {}
    }

    function findHeaderMountTarget() {
        if (!document.body) return null;
        var el = null;

        // 1. Producción Personal (:3002/pages/produccion_personal.html)
        el = document.querySelector('.topbar-produccion .topbar-right');
        if (el) return { container: el, mode: 'prepend', dark: false };

        // 2. Producción Menú (:3002/pages/produccion.html)
        el = document.querySelector('.prod-topbar .prod-topbar-actions');
        if (el) return { container: el, mode: 'prepend', dark: false };

        // 3. Pizarra / Gestiones (:3000)
        el = document.querySelector('.main-header .header-nav-bar');
        if (el) return { container: el, mode: 'append', dark: false };

        // 4. Logística (:3005/pages/dashboard.html)
        el = document.querySelector('header.header .header-right');
        if (el) return { container: el, mode: 'prepend', dark: false };

        // 5. Presupuestos (:3003/pages/presupuestos.html)
        el = document.querySelector('header .header-main-bar');
        if (el) return { container: el, mode: 'before', refSelector: '.back-button', dark: false };

        // 6. Facturación (:3004/pages/facturas.html)
        el = document.querySelector('body > .header > div > div:last-child');
        if (el) return { container: el, mode: 'prepend', dark: true };

        return { container: document.body, mode: 'floating', dark: false };
    }

    function mountEstacionDepositoWidget() {
        if (isPublicOrMobileContext() || !document.body) return null;
        ensureEstacionDepositoStyles();
        var target = findHeaderMountTarget();
        if (!target || !target.container) return null;

        var widget = document.getElementById('lamda-estacion-deposito-widget');
        if (!widget) {
            widget = document.createElement('div');
            widget.id = 'lamda-estacion-deposito-widget';
        }

        var classes = ['lamda-estacion-widget'];
        if (target.dark) classes.push('is-dark-header');
        if (target.mode === 'floating') classes.push('is-floating');
        widget.className = classes.join(' ');

        if (widget.parentElement !== target.container) {
            if (target.mode === 'prepend' && target.container.firstChild) {
                target.container.insertBefore(widget, target.container.firstChild);
            } else if (target.mode === 'before' && target.refSelector) {
                var refEl = target.container.querySelector(target.refSelector);
                if (refEl) {
                    target.container.insertBefore(widget, refEl);
                } else {
                    target.container.appendChild(widget);
                }
            } else {
                target.container.appendChild(widget);
            }
        }
        return widget;
    }

    function getPendingConfirmationCount() {
        var zq = window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue;
        if (!zq) return 0;
        var classified = classifyZebraQueueForBanner(zq, Date.now());
        return classified.pendingConfirmation.length;
    }

    function renderEstacionDepositoWidget() {
        if (isPublicOrMobileContext()) {
            var oldW = document.getElementById('lamda-estacion-deposito-widget');
            if (oldW) oldW.remove();
            return;
        }
        var widget = mountEstacionDepositoWidget();
        if (!widget) return;

        var enabled = isEstacionDepositoEnabled();
        var pendingConf = getPendingConfirmationCount();
        var statusHtml = '';

        if (enabled) {
            var stClass = 'checking';
            var stText = '⏳ Verificando :3099...';
            if (stationBridgeState.status === 'ready') {
                stClass = 'ready';
                stText = '🟢 Zebra Local Lista';
            } else if (stationBridgeState.status === 'degraded') {
                stClass = 'degraded';
                if (stationBridgeState.reason === 'pna_blocked') stText = '🟠 PNA Bloqueado';
                else if (stationBridgeState.reason === 'cloud_poller_error') stText = '🟠 Error Cloud/Token';
                else stText = '🟠 Zebra Offline';
            } else if (stationBridgeState.status === 'offline') {
                stClass = 'offline';
                stText = '🔴 Puente Local Apagado';
            }
            statusHtml = '<button type="button" id="lamda-estacion-status-btn" class="lamda-estacion-status ' + stClass + '" title="Ver diagnóstico del Puente Zebra Local">' + stText + '</button>';
        }

        var flushHtml = (enabled && pendingConf > 0)
            ? '<button type="button" id="lamda-estacion-flush-btn" class="lamda-estacion-flush" title="Enviar etiquetas retenidas ahora a la Zebra física">🖨️ Vaciar cola en Zebra (' + pendingConf + ')</button>'
            : '';

        widget.innerHTML =
            '<button type="button" id="lamda-estacion-toggle-btn" class="lamda-estacion-toggle" title="Activar solo en la PC física del depósito en La Plata con la Zebra conectada">' +
                '<span>🏭 Estación Depósito</span>' +
                '<span class="lamda-estacion-pill ' + (enabled ? 'on' : 'off') + '">' + (enabled ? 'ON' : 'OFF') + '</span>' +
            '</button>' +
            statusHtml +
            flushHtml;

        var toggleBtn = document.getElementById('lamda-estacion-toggle-btn');
        var statusBtn = document.getElementById('lamda-estacion-status-btn');
        var flushBtn = document.getElementById('lamda-estacion-flush-btn');

        if (toggleBtn) {
            toggleBtn.onclick = function() {
                setEstacionDepositoEnabled(!isEstacionDepositoEnabled());
            };
        }
        if (statusBtn) {
            statusBtn.onclick = function() {
                openEstacionDepositoDiagnosticModal({ forPendingPrint: false });
            };
        }
        if (flushBtn) {
            flushBtn.onclick = function() {
                triggerZebraReleaseAll();
            };
        }
    }

    function openEstacionDepositoDiagnosticModal(opts) {
        var options = opts || {};
        var forPendingPrint = Boolean(options.forPendingPrint);
        var releaseQueueMode = Boolean(options.releaseQueueMode);

        return new Promise(function(resolve) {
            if (stationDiagModalEl) stationDiagModalEl.remove();
            if (!document.body) return resolve('cancel');

            var reason = stationBridgeState.reason || 'bridge_unreachable';
            var tel = stationBridgeState.telemetry || {};
            var isBridgeDown = stationBridgeState.status === 'offline' || reason === 'bridge_unreachable' || reason === 'timeout';
            var isPna = reason === 'pna_blocked';
            var isPrinterOrCloud = reason === 'printer_offline' || reason === 'cloud_poller_error';

            var headerTitle = '🔴 Puente Local Zebra No Responde';
            if (stationBridgeState.status === 'ready') headerTitle = '🟢 Estación Depósito Conectada';
            else if (isPna) headerTitle = '🟠 Permiso de Chrome / Red Local Bloqueado (PNA)';
            else if (reason === 'printer_offline') headerTitle = '🟠 Impresora Zebra Offline o Sin Compartir';
            else if (reason === 'cloud_poller_error') headerTitle = '🟠 Puente Sin Conexión o Token Inválido con Cloud';

            var boxStyle = function(active) {
                return 'padding:11px 13px;border-radius:8px;margin-bottom:10px;border:1.5px solid ' + (active ? '#f59e0b' : '#334155') + ';background:' + (active ? 'rgba(245,158,11,0.12)' : '#0f172a') + ';';
            };

            var actionButtonsHtml = forPendingPrint
                ? '<button type="button" id="lamda-diag-cancel" style="background:#334155;color:#e2e8f0;border:none;padding:8px 14px;border-radius:6px;font-weight:700;cursor:pointer;">Cancelar</button>' +
                  '<button type="button" id="lamda-diag-defer" style="background:#b45309;color:#fffbeb;border:1px solid #f59e0b;padding:8px 14px;border-radius:6px;font-weight:800;cursor:pointer;">' + (releaseQueueMode ? '▶️ Liberar igual en Nube' : '📤 Enviar igual a Cola Diferida') + '</button>' +
                  '<button type="button" id="lamda-diag-retry" style="background:#0284c7;color:#fff;border:1px solid #38bdf8;padding:8px 16px;border-radius:6px;font-weight:800;cursor:pointer;">🔄 Reintentar conexión</button>'
                : '<button type="button" id="lamda-diag-off" style="background:#334155;color:#e2e8f0;border:none;padding:8px 14px;border-radius:6px;font-weight:700;cursor:pointer;">Pasar a OFF (Modo Remoto)</button>' +
                  '<button type="button" id="lamda-diag-retry" style="background:#0284c7;color:#fff;border:1px solid #38bdf8;padding:8px 16px;border-radius:6px;font-weight:800;cursor:pointer;">🔄 Probar Conexión Ahora</button>' +
                  '<button type="button" id="lamda-diag-cancel" style="background:#1e293b;color:#cbd5e1;border:1px solid #475569;padding:8px 14px;border-radius:6px;font-weight:700;cursor:pointer;">Cerrar</button>';

            stationDiagModalEl = document.createElement('div');
            stationDiagModalEl.id = 'lamda-estacion-diag-modal';
            stationDiagModalEl.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.78);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;';
            stationDiagModalEl.innerHTML =
                '<div style="background:#1e293b;color:#f8fafc;border:1.5px solid #38bdf8;border-radius:12px;max-width:650px;width:100%;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 24px 55px rgba(0,0,0,0.65);">' +
                    '<div style="padding:14px 18px;border-bottom:1px solid #334155;display:flex;justify-content:space-between;align-items:center;">' +
                        '<div style="font-weight:900;font-size:15.5px;">' + headerTitle + '</div>' +
                        '<button type="button" id="lamda-diag-close-x" style="background:transparent;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">✕</button>' +
                    '</div>' +
                    '<div style="padding:14px 18px;overflow-y:auto;font-size:12.5px;line-height:1.45;">' +
                        (stationBridgeState.lastError ? '<div style="background:#7f1d1d;border:1px solid #ef4444;color:#fecaca;padding:8px 11px;border-radius:7px;margin-bottom:12px;font-weight:700;">Detalle detectado: ' + escapeHtmlSafe(stationBridgeState.lastError) + '</div>' : '') +
                        '<div style="' + boxStyle(isBridgeDown) + '">' +
                            '<div style="font-weight:800;color:#fde68a;margin-bottom:4px;">1. Servicio local en Windows (127.0.0.1:3099) ' + (isBridgeDown ? '— CAUSA PROBABLE' : '') + '</div>' +
                            '<div>En <strong>PcAlmacen</strong> (La Plata), verificá que corra el puente liviano (sin bases ni puertos 3000..3005):</div>' +
                            '<pre style="margin:6px 0 4px 0;padding:7px 9px;background:#020617;border-radius:6px;color:#38bdf8;overflow-x:auto;font-size:11.5px;">cd "C:&#92;Users&#92;Martin&#92;Documents&#92;sincronizador-etiquetas - copia"<br>node scripts&#92;lamdaPrintBridgeAgent.js</pre>' +
                            '<div style="color:#94a3b8;font-size:11.5px;">Para inicio automático con Windows: <code>powershell -ExecutionPolicy Bypass -File scripts&#92;instalarPuenteZebraInicioWindows.ps1</code></div>' +
                        '</div>' +
                        '<div style="' + boxStyle(isPna) + '">' +
                            '<div style="font-weight:800;color:#fde68a;margin-bottom:4px;">2. Permiso de Chrome "Acceso a la red local" (PNA) ' + (isPna ? '— CAUSA PROBABLE' : '') + '</div>' +
                            '<div>Si no estás en PcAlmacen, pasá el switch a <strong>OFF</strong>. Si estás en PcAlmacen y Chrome bloqueó <code>127.0.0.1:3099</code>:</div>' +
                            '<div style="margin-top:4px;color:#cbd5e1;">Clic en el ícono a la izquierda de la barra de direcciones → <strong>Configuración del sitio</strong> → <strong>Acceso a la red local</strong> → <strong>Permitir</strong>.</div>' +
                        '</div>' +
                        '<div style="' + boxStyle(isPrinterOrCloud) + '">' +
                            '<div style="font-weight:800;color:#fde68a;margin-bottom:4px;">3. Spooler Zebra en Windows / Token Cloud ' + (isPrinterOrCloud ? '— CAUSA PROBABLE' : '') + '</div>' +
                            '<div>Impresora: <strong>' + escapeHtmlSafe(tel.printerName || 'Zebra') + '</strong> (' + escapeHtmlSafe(tel.printerStatusText || 'SIN_DATO') + ') · Poller Cloud: <strong>' + (tel.cloudPollerOk === true ? 'OK' : (tel.cloudPollerOk === false ? 'ERROR' : 'SIN_DATO')) + '</strong></div>' +
                            (tel.lastCloudError ? '<div style="margin-top:3px;color:#fca5a5;">Último error Cloud: ' + escapeHtmlSafe(tel.lastCloudError) + '</div>' : '') +
                            '<div style="margin-top:3px;color:#94a3b8;font-size:11.5px;">Revisá que el recurso compartido <code>&#92;&#92;localhost&#92;Zebra</code> esté online y sin trabajos trabados, o revisá <code>logs/zebra-bridge.log</code>.</div>' +
                        '</div>' +
                    '</div>' +
                    '<div id="lamda-diag-footer" style="padding:12px 18px;border-top:1px solid #334155;display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;">' +
                        actionButtonsHtml +
                    '</div>' +
                '</div>';

            document.body.appendChild(stationDiagModalEl);

            function closeModal(result) {
                if (stationDiagModalEl) {
                    stationDiagModalEl.remove();
                    stationDiagModalEl = null;
                }
                resolve(result);
            }

            var btnCloseX = document.getElementById('lamda-diag-close-x');
            var btnCancel = document.getElementById('lamda-diag-cancel');
            var btnDefer = document.getElementById('lamda-diag-defer');
            var btnOff = document.getElementById('lamda-diag-off');
            var btnRetry = document.getElementById('lamda-diag-retry');

            if (btnCloseX) btnCloseX.onclick = function() { closeModal('cancel'); };
            if (btnCancel) btnCancel.onclick = function() { closeModal('cancel'); };
            if (btnDefer) btnDefer.onclick = function() { closeModal('queue_deferred'); };
            if (btnOff) btnOff.onclick = function() { setEstacionDepositoEnabled(false); closeModal('cancel'); };
            if (btnRetry) {
                btnRetry.onclick = function() {
                    btnRetry.disabled = true;
                    btnRetry.textContent = '⏳ Probando :3099...';
                    probeLocalZebraPresence(true).then(function(st) {
                        if (st && st.status === 'ready') {
                            showZebraToast('🟢 Puente Zebra Local conectado y listo.', 'success');
                            closeModal('retry_ready');
                        } else {
                            openEstacionDepositoDiagnosticModal(options).then(resolve);
                        }
                    });
                };
            }
        });
    }

    window.__LAMDA_ESTACION_DEPOSITO__ = {
        storageKey: ESTACION_DEPOSITO_KEY,
        isEnabled: isEstacionDepositoEnabled,
        setEnabled: setEstacionDepositoEnabled,
        getState: function() { return Object.assign({}, stationBridgeState); },
        probe: probeLocalZebraPresence,
        classifyQueue: classifyZebraQueueForBanner,
        mount: mountEstacionDepositoWidget,
        render: renderEstacionDepositoWidget,
        openDiagnosticModal: openEstacionDepositoDiagnosticModal,
        releaseAll: triggerZebraReleaseAll,
        discardAll: triggerZebraDiscardAll,
        isPrintEndpoint: isZebraPrintEndpoint
    };

    // 5B. Sello de agua sutil de entorno (L · Local vs N · Nube) — Cero intrusivo (pointer-events: none)
    function renderSubtleEnvironmentWatermark(status) {
        if (!document.body || isPrintOrHeadlessContext()) return;
        var host = (window.location && window.location.hostname) ? window.location.hostname.toLowerCase() : '';
        var isLab = Boolean((status && status.isLaboratorio) || window.__LAMDA_IS_LABORATORIO__);
        var isCloud = Boolean((status && status.isCloudMode) || (host && host !== 'localhost' && host !== '127.0.0.1'));

        var label = 'L · Local';
        var bg = 'rgba(15, 23, 42, 0.08)';
        var fg = '#475569';
        var border = 'rgba(100, 116, 139, 0.22)';

        if (isLab) {
            label = 'L · Lab';
            bg = 'rgba(39, 39, 42, 0.14)';
            fg = '#71717a';
            border = 'rgba(161, 161, 170, 0.32)';
        } else if (isCloud) {
            label = 'N · Nube';
            bg = 'rgba(15, 23, 42, 0.10)';
            fg = '#64748b';
            border = 'rgba(100, 116, 139, 0.25)';
        }

        var wm = document.getElementById('lamda-subtle-env-watermark');
        if (!wm) {
            wm = document.createElement('div');
            wm.id = 'lamda-subtle-env-watermark';
            document.body.appendChild(wm);
        }
        wm.style.cssText = [
            'position: fixed;',
            'bottom: 6px;',
            'right: 10px;',
            'z-index: 2147483600;',
            'pointer-events: none;',
            'user-select: none;',
            'font-family: system-ui, -apple-system, Segoe UI, Roboto, monospace;',
            'font-size: 10px;',
            'font-weight: 700;',
            'letter-spacing: 0.5px;',
            'padding: 2px 7px;',
            'border-radius: 999px;',
            'background: ' + bg + ';',
            'color: ' + fg + ';',
            'border: 1px solid ' + border + ';',
            'opacity: 0.52;',
            'backdrop-filter: blur(2px);'
        ].join('');
        wm.textContent = label;
    }

    function renderLocalEmergencyBanner(status) {
        if (!document.body) return;
        var isLab = isStrictLaboratorioMode();
        if (isPrintOrHeadlessContext() || !status || status.isCloudMode !== false || isLab) {
            if (localEmergencyBannerEl) {
                localEmergencyBannerEl.remove();
                localEmergencyBannerEl = null;
            }
            try { document.body.style.paddingTop = ''; } catch (_) {}
            return;
        }
        var host = (window.location && window.location.hostname) ? window.location.hostname.toLowerCase() : '';
        var isLanOrLocal = Boolean(
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host.indexOf('192.168.') === 0 ||
            host.indexOf('10.') === 0 ||
            /^172\\.(1[6-9]|2\\d|3[01])\\./.test(host) ||
            (host && host.indexOf('lamdaser.com') === -1 && status.isCloudMode === false)
        );

        if (!isLanOrLocal) {
            if (localEmergencyBannerEl) {
                localEmergencyBannerEl.remove();
                localEmergencyBannerEl = null;
                try { document.body.style.paddingTop = ''; } catch (_) {}
            }
            return;
        }

        if (document.title && document.title.indexOf('[BASE LOCAL]') === -1) {
            document.title = '⚠️ [BASE LOCAL] ' + document.title;
        }

        var container = ensureTopContainer();
        if (!container) return;
        if (!localEmergencyBannerEl) {
            localEmergencyBannerEl = document.createElement('div');
            localEmergencyBannerEl.id = 'lamda-local-emergency-banner';
            localEmergencyBannerEl.style.cssText = [
                'background: repeating-linear-gradient(135deg, #991b1b, #991b1b 20px, #b91c1c 20px, #b91c1c 40px);',
                'color: #fef2f2;',
                'padding: 8px 16px;',
                'font-size: 13px;',
                'font-weight: 800;',
                'border-bottom: 3px solid #fbbf24;',
                'box-shadow: 0 4px 14px rgba(0,0,0,0.45);',
                'display: flex;',
                'align-items: center;',
                'justify-content: center;',
                'gap: 12px;',
                'flex-wrap: wrap;',
                'pointer-events: auto;'
            ].join('');
            container.insertBefore(localEmergencyBannerEl, container.firstChild);
        }

        var netHtml = '<span style="background:rgba(0,0,0,0.35);color:#fde68a;padding:3px 9px;border-radius:6px;font-size:12px;">⏳ Verificando regreso de Internet...</span>';
        if (localCloudReachableState === true) {
            netHtml = '<a href="https://logistica.lamdaser.com/?desktop_app=1" style="background:#10b981;color:#022c22;padding:4px 12px;border-radius:6px;font-weight:900;text-decoration:none;border:2px solid #a7f3d0;box-shadow:0 0 12px rgba(16,185,129,0.7);">🌐 ¡Volvió Internet! Pasá a la Nube →</a>' +
                '<span style="font-size:11px;color:#fef08a;">(Recordá sincronizar en LAMDA Switch antes de operar en Nube)</span>';
        } else if (localCloudReachableState === false) {
            netHtml = '<span style="background:rgba(0,0,0,0.4);color:#fecaca;padding:3px 9px;border-radius:6px;font-size:12px;">📡 Nube sin conexión</span>';
        }

        localEmergencyBannerEl.innerHTML =
            '<span style="background:#fbbf24;color:#450a0a;padding:2px 8px;border-radius:4px;font-weight:900;">⚠️ MODO EMERGENCIA SIN INTERNET (BASE LOCAL)</span>' +
            '<span>Los cambios <u>NO están subiendo a la Nube</u></span>' +
            netHtml;

        try {
            var h = localEmergencyBannerEl.offsetHeight || 42;
            document.body.style.paddingTop = h + 'px';
        } catch (_) {}
    }

    function checkCloudReachabilityIfLocal(status) {
        if (!status || status.isCloudMode !== false || isStrictLaboratorioMode() || isPrintOrHeadlessContext() || localReachCheckRunning) return;
        var host = (window.location && window.location.hostname) ? window.location.hostname.toLowerCase() : '';
        var isLocal = (host === 'localhost' || host === '127.0.0.1' || host.indexOf('192.168.') === 0 || host.indexOf('10.') === 0);
        if (!isLocal) return;
        localReachCheckRunning = true;
        var fetcher = originalFetch || fetch;
        fetcher('/api/system/cloud-reachability', { headers: { 'Accept': 'application/json' } })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(res) {
                if (res && typeof res.cloudReachable === 'boolean') {
                    localCloudReachableState = res.cloudReachable;
                    renderLocalEmergencyBanner(status);
                }
            })
            .catch(function() {})
            .finally(function() { localReachCheckRunning = false; });
    }

    function openOrphanDetailModal() {
        if (orphanModalEl) orphanModalEl.remove();
        var al = lastOrphanAlert;
        if (!al) return;
        var tables = Array.isArray(al.resumen_json) ? al.resumen_json : [];
        var sectionsHtml = '';
        for (var i = 0; i < tables.length; i++) {
            var t = tables[i];
            var rows = Array.isArray(t.registros) ? t.registros : [];
            var itemsHtml = '';
            for (var j = 0; j < rows.length; j++) {
                var r = rows[j];
                var dt = r.fecha ? new Date(r.fecha).toLocaleString('es-AR') : '-';
                itemsHtml += '<tr style="border-bottom:1px solid #334155;">' +
                    '<td style="padding:6px 8px;font-family:monospace;color:#fbbf24;">' + (r.pk || '-') + '</td>' +
                    '<td style="padding:6px 8px;color:#cbd5e1;font-size:12px;">' + dt + '</td>' +
                    '<td style="padding:6px 8px;color:#fca5a5;font-size:11px;">' + (r.motivo || 'NO_EXISTE_EN_NUBE') + '</td>' +
                    '<td style="padding:6px 8px;color:#f8fafc;font-size:11px;word-break:break-word;">' + JSON.stringify(r.resumen || {}) + '</td>' +
                    '</tr>';
            }
            sectionsHtml +=
                '<div style="margin-bottom:14px;border:1px solid #334155;border-radius:8px;overflow:hidden;">' +
                    '<div style="background:#1e293b;padding:8px 12px;font-weight:800;color:#fde68a;font-size:13px;">' +
                        (t.etiqueta || t.tabla) + ' (<code>' + t.tabla + '</code>) — ' + (t.cantidadHuerfanos || rows.length) + ' huérfano(s)' +
                    '</div>' +
                    '<table style="width:100%;border-collapse:collapse;font-size:12px;text-align:left;">' +
                        '<thead><tr style="border-bottom:1px solid #475569;color:#94a3b8;">' +
                            '<th style="padding:6px 8px;">ID/Clave</th><th style="padding:6px 8px;">Fecha</th><th style="padding:6px 8px;">Tipo</th><th style="padding:6px 8px;">Detalle</th>' +
                        '</tr></thead>' +
                        '<tbody>' + itemsHtml + '</tbody>' +
                    '</table>' +
                '</div>';
        }
        orphanModalEl = document.createElement('div');
        orphanModalEl.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.8);z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,sans-serif;';
        orphanModalEl.innerHTML =
            '<div style="background:#0f172a;color:#f8fafc;border:2px solid #f59e0b;border-radius:12px;max-width:860px;width:100%;max-height:84vh;display:flex;flex-direction:column;box-shadow:0 24px 50px rgba(0,0,0,0.7);">' +
                '<div style="padding:14px 18px;border-bottom:1px solid #334155;display:flex;justify-content:space-between;align-items:center;">' +
                    '<div style="font-weight:900;font-size:15px;color:#fde68a;">🚨 Operaciones Locales Huérfanas en ' + (al.estacion_id || 'PcAlmacen') + ' (' + (al.total_registros_huerfanos || 0) + ')</div>' +
                    '<button id="lamda-orphan-modal-close" style="background:transparent;border:none;color:#94a3b8;font-size:20px;cursor:pointer;">✕</button>' +
                '</div>' +
                '<div style="padding:14px 18px;overflow-y:auto;flex:1;">' + sectionsHtml + '</div>' +
                '<div style="padding:12px 18px;border-top:1px solid #334155;display:flex;justify-content:flex-end;gap:10px;">' +
                    '<button id="lamda-orphan-modal-ack" style="background:#059669;color:#fff;border:none;padding:8px 16px;border-radius:6px;font-weight:800;cursor:pointer;">✅ Marcar Revisado</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(orphanModalEl);
        document.getElementById('lamda-orphan-modal-close').onclick = function() { orphanModalEl.remove(); orphanModalEl = null; };
        document.getElementById('lamda-orphan-modal-ack').onclick = function() {
            fetch('/api/system/orphan-audit/ack/' + al.id, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
                .then(function() { if (orphanModalEl) { orphanModalEl.remove(); orphanModalEl = null; } pollSystemStatus(); })
                .catch(function() {});
        };
    }

    function renderOrphanAuditBanner(orphanAlert) {
        if (isPrintOrHeadlessContext() || isStrictLaboratorioMode() || !orphanAlert || !orphanAlert.total_registros_huerfanos) {
            if (orphanBannerEl) {
                orphanBannerEl.remove();
                orphanBannerEl = null;
            }
            lastOrphanAlert = null;
            return;
        }
        lastOrphanAlert = orphanAlert;
        var container = ensureTopContainer();
        if (!container) return;
        if (!orphanBannerEl) {
            orphanBannerEl = document.createElement('div');
            orphanBannerEl.id = 'lamda-orphan-audit-banner';
            orphanBannerEl.style.cssText = [
                'background: linear-gradient(90deg, #7c2d12, #b45309);',
                'color: #fffbeb;',
                'padding: 7px 16px;',
                'font-size: 12.5px;',
                'font-weight: 800;',
                'border-bottom: 2px solid #fbbf24;',
                'display: flex;',
                'align-items: center;',
                'justify-content: center;',
                'gap: 10px;',
                'flex-wrap: wrap;',
                'pointer-events: auto;'
            ].join('');
            container.appendChild(orphanBannerEl);
        }
        orphanBannerEl.innerHTML =
            '<span>🚨 <strong>' + (orphanAlert.estacion_id || 'PcAlmacen') + '</strong> registró <span style="background:#fef3c7;color:#78350f;padding:1px 7px;border-radius:999px;font-weight:900;">' + orphanAlert.total_registros_huerfanos + '</span> operación(es) local(es) huérfana(s) sin subir a la Nube (' + orphanAlert.total_tablas_con_diferencias + ' tabla/s)</span>' +
            '<button id="lamda-btn-orphan-view" style="background:#1e293b;color:#fde68a;border:1px solid #fbbf24;padding:3px 10px;border-radius:5px;font-weight:800;cursor:pointer;font-size:12px;">👁️ Ver Detalle</button>' +
            '<button id="lamda-btn-orphan-ack" style="background:#065f46;color:#ecfdf5;border:1px solid #34d399;padding:3px 10px;border-radius:5px;font-weight:800;cursor:pointer;font-size:12px;">✅ Marcar Revisado</button>';

        var btnViewOrp = document.getElementById('lamda-btn-orphan-view');
        var btnAckOrp = document.getElementById('lamda-btn-orphan-ack');
        if (btnViewOrp) btnViewOrp.onclick = openOrphanDetailModal;
        if (btnAckOrp) btnAckOrp.onclick = function() {
            fetch('/api/system/orphan-audit/ack/' + orphanAlert.id, { method: 'POST', headers: { 'Content-Type': 'application/json' } })
                .then(function() { pollSystemStatus(); })
                .catch(function() {});
        };
    }

    function pollSystemStatus() {
        fetch('/api/system/env-status', { headers: { 'Accept': 'application/json' } })
            .then(function(r) { return r.ok ? r.json() : null; })
            .then(function(data) {
                if (!data) return;
                window.__LAMDA_ENV_STATUS__ = data;
                renderLabBanner(data);
                renderLocalEmergencyBanner(data);
                renderOrphanAuditBanner(data.orphanAuditAlert || null);
                renderSubtleEnvironmentWatermark(data);
                renderZebraBanner(data.zebraQueue);
                renderEstacionDepositoWidget();
                checkCloudReachabilityIfLocal(data);
            })
            .catch(function() {});
    }

    // 6. Instalador de Acceso Directo de Producción ("LAMDA" a color) y Modo Laboratorio ("LAMDA Lab" en escala de grises)
    window.__LAMDA_DEFERRED_PWA_PROMPT__ = null;
    window.addEventListener('beforeinstallprompt', function(e) {
        e.preventDefault();
        window.__LAMDA_DEFERRED_PWA_PROMPT__ = e;
    });

    try {
        var curPath = (window.location && window.location.pathname) ? window.location.pathname : '';
        var curSearch = (window.location && window.location.search) ? window.location.search : '';
        if (
            isMobileBrowser() &&
            (curPath === '/' || curPath === '/gw/3000' || curPath === '/gw/3000/' || curPath === '/gw/3000/index.html') &&
            curSearch.indexOf('desktop=1') === -1 &&
            localStorage.getItem('lamda_prefer_mobile_home') === '1'
        ) {
            window.location.replace('/mobile/home.html');
        }
    } catch (eRedir) {}

    function isStrictLaboratorioMode() {
        if (window.__LAMDA_IS_LABORATORIO__) return true;
        if (window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.isLaboratorio) return true;
        return false;
    }

    function applyLaboratoryGrayscaleBranding() {
        if (!isStrictLaboratorioMode()) return;
        try {
            if (document.head) {
                var existingIcons = document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]');
                if (existingIcons && existingIcons.length > 0) {
                    for (var k = 0; k < existingIcons.length; k++) {
                        existingIcons[k].href = '/mobile/favicon-lab.ico';
                    }
                } else {
                    var fav = document.createElement('link');
                    fav.rel = 'icon';
                    fav.type = 'image/x-icon';
                    fav.href = '/mobile/favicon-lab.ico';
                    document.head.appendChild(fav);
                }
                var appleIcons = document.querySelectorAll('link[rel="apple-touch-icon"]');
                if (appleIcons && appleIcons.length > 0) {
                    for (var m = 0; m < appleIcons.length; m++) {
                        appleIcons[m].href = '/mobile/apple-touch-icon-lab.png';
                    }
                }
            }
            var pathLower = (window.location && window.location.pathname) ? window.location.pathname.toLowerCase() : '';
            if (pathLower.indexOf('/mobile') === 0) {
                var mobLogos = document.querySelectorAll('.header-logo-mark, .login-logo-mark, .home-brand-logo');
                for (var n = 0; n < mobLogos.length; n++) {
                    mobLogos[n].src = '/mobile/isotipo-lab.png';
                    mobLogos[n].style.boxShadow = '0 4px 14px rgba(82, 82, 91, 0.45)';
                }
                var homeBadge = document.querySelector('.home-brand-badge');
                if (homeBadge) {
                    homeBadge.textContent = 'Móvil Lab';
                    homeBadge.style.background = 'rgba(82, 82, 91, 0.65)';
                    homeBadge.style.color = '#e4e4e7';
                    homeBadge.style.borderColor = '#a1a1aa';
                }
            }
        } catch (e) {}
    }

    function setupPwaManifestAndButtons() {
        applyLaboratoryGrayscaleBranding();
        if (!isCloudSinglePortOrigin() && !isStrictLaboratorioMode()) return;
        try {
            var isLab = isStrictLaboratorioMode();
            var appTitle = isLab ? 'LAMDA Lab' : 'LAMDA';
            var iconPath = isLab ? '/mobile/icon-lab-192.png' : '/mobile/icon-192.png';
            var appleIconPath = isLab ? '/mobile/apple-touch-icon-lab.png' : '/mobile/apple-touch-icon.png';

            var pathLower = (window.location && window.location.pathname) ? window.location.pathname.toLowerCase() : '';
            if (pathLower.indexOf('/mobile/') !== 0 && document.head) {
                if (!document.querySelector('link[rel="manifest"]')) {
                    var linkManifest = document.createElement('link');
                    linkManifest.rel = 'manifest';
                    linkManifest.href = '/lamda-manifest.json';
                    document.head.appendChild(linkManifest);
                }
                if (!document.querySelector('link[rel="apple-touch-icon"]')) {
                    var linkApple = document.createElement('link');
                    linkApple.rel = 'apple-touch-icon';
                    linkApple.href = appleIconPath;
                    document.head.appendChild(linkApple);
                }
                if (!document.querySelector('meta[name="apple-mobile-web-app-title"]')) {
                    var metaTitle = document.createElement('meta');
                    metaTitle.name = 'apple-mobile-web-app-title';
                    metaTitle.content = appTitle;
                    document.head.appendChild(metaTitle);
                }
            }
            if ('serviceWorker' in navigator && pathLower.indexOf('/mobile/') !== 0) {
                navigator.serviceWorker.register('/lamda-prueba-sw.js', { scope: '/' }).catch(function() {});
            }

            // Los botones accesorios (Instalar LAMDA, WhatsApp, Mamus) viven concentrados
            // dentro del acordeón desplegable de la Pizarra y en el menú lateral (.nav-tree),
            // manteniendo el zócalo superior (.header-nav-bar) totalmente despejado.
            var oldBtnInstall = document.getElementById('btn-header-install-lamda-prueba');
            if (oldBtnInstall) oldBtnInstall.remove();
            var oldBtnMovil = document.getElementById('btn-header-go-lamda-movil');
            if (oldBtnMovil) oldBtnMovil.remove();

            var navTree = document.querySelector('.nav-tree');
            if (navTree) {
                if (isMobileBrowser() && !document.getElementById('tree-item-go-lamda-movil')) {
                    var liMovil = document.createElement('li');
                    liMovil.id = 'tree-item-go-lamda-movil';
                    liMovil.className = 'tree-item';
                    liMovil.innerHTML = '<a href="/mobile/home.html" class="tree-link" style="background:#eef2ff;border-left:4px solid #6d28d9;color:#4c1d95;font-weight:800;display:flex;align-items:center;gap:8px;"><img src="' + iconPath + '" alt="LAMDA Móvil" style="width:18px;height:18px;border-radius:4px;"><span>📱 Abrir "LAMDA Móvil"</span></a>';
                    navTree.insertBefore(liMovil, navTree.firstChild);
                }
                if (!isAlreadyDesktopAppWindow() && !document.getElementById('tree-item-install-lamda-prueba')) {
                    var liInstall = document.createElement('li');
                    liInstall.id = 'tree-item-install-lamda-prueba';
                    liInstall.className = 'tree-item';
                    liInstall.innerHTML = '<a href="javascript:void(0)" class="tree-link" style="' + (isLab ? 'background:#f4f4f5;border-left:4px solid #52525b;color:#27272a;' : 'background:#f5f3ff;border-left:4px solid #7c3aed;color:#5b21b6;') + 'font-weight:800;display:flex;align-items:center;gap:8px;"><img src="' + iconPath + '" alt="' + appTitle + '" style="width:18px;height:18px;border-radius:4px;"><span>📲 Instalar Acceso "' + appTitle + '"</span></a>';
                    liInstall.onclick = function() {
                        if (typeof window.closeSidebar === 'function') window.closeSidebar();
                        window.instalarAccesoDirectoLamdaPrueba();
                    };
                    navTree.insertBefore(liInstall, navTree.firstChild);
                }
            }
        } catch (e) {}
    }

    window.instalarAccesoDirectoLamdaPrueba = function() {
        if (window.__LAMDA_DEFERRED_PWA_PROMPT__) {
            var promptEvent = window.__LAMDA_DEFERRED_PWA_PROMPT__;
            window.__LAMDA_DEFERRED_PWA_PROMPT__ = null;
            promptEvent.prompt();
            return;
        }
        var existing = document.getElementById('lamda-pwa-install-modal');
        if (existing) existing.remove();

        var isLab = isStrictLaboratorioMode();
        var appTitle = isLab ? 'LAMDA Lab' : 'LAMDA';
        var iconPath = isLab ? '/mobile/icon-lab-192.png' : '/mobile/icon-192.png';
        var accentColor = isLab ? '#a1a1aa' : '#8b5cf6';
        var isMob = isMobileBrowser();
        var preferMob = false;
        try { preferMob = localStorage.getItem('lamda_prefer_mobile_home') === '1'; } catch (e) {}

        var overlay = document.createElement('div');
        overlay.id = 'lamda-pwa-install-modal';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,0.78);z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;';
        overlay.innerHTML =
            '<div style="background:#1e293b;color:#f8fafc;border:1px solid ' + accentColor + ';border-top:4px solid ' + accentColor + ';border-radius:14px;max-width:480px;width:100%;padding:22px;box-shadow:0 20px 50px rgba(0,0,0,0.65);">' +
                '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;">' +
                    '<div style="display:flex;align-items:center;gap:10px;">' +
                        '<img src="' + iconPath + '" alt="' + appTitle + '" style="width:44px;height:44px;border-radius:10px;border:1px solid ' + accentColor + ';">' +
                        '<div>' +
                            '<div style="font-size:1.05rem;font-weight:800;color:#f8fafc;">Acceso Directo ' + appTitle + '</div>' +
                            '<div style="font-size:0.78rem;color:#cbd5e1;">' + (isLab ? 'Ícono en escala de grises (Entorno Laboratorio)' : 'Ícono oficial a color (Producción Nube ↔ Local)') + '</div>' +
                        '</div>' +
                    '</div>' +
                    '<button id="lamda-pwa-modal-close" style="background:transparent;border:none;color:#94a3b8;font-size:22px;cursor:pointer;line-height:1;">&times;</button>' +
                '</div>' +
                (isMob
                    ? '<div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:14px;font-size:0.88rem;line-height:1.5;color:#e2e8f0;margin-bottom:14px;">' +
                        '<div style="font-weight:800;color:#f8fafc;margin-bottom:8px;">📱 Acceso directo a LAMDA Móvil en este celular:</div>' +
                        '<a href="/mobile/home.html" style="display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:11px 14px;background:linear-gradient(135deg,#6d28d9,#4f46e5);color:#ffffff;font-weight:800;text-decoration:none;border-radius:9px;margin-bottom:10px;font-size:0.9rem;">📱 Abrir ahora "LAMDA Móvil"</a>' +
                        '<button type="button" id="btn-toggle-prefer-mobile" style="display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:10px 14px;background:' + (preferMob ? '#065f46' : '#1e293b') + ';border:1px solid ' + (preferMob ? '#10b981' : '#64748b') + ';color:#f8fafc;font-weight:700;border-radius:9px;cursor:pointer;font-size:0.84rem;">' +
                            (preferMob ? '✅ Este celular ya abre directo en LAMDA Móvil (Tocar para cambiar)' : '📌 Hacer que el ícono en este celular abra siempre LAMDA Móvil') +
                        '</button>' +
                      '</div>'
                    : '<div style="background:#0f172a;border:1px solid #334155;border-radius:10px;padding:14px;font-size:0.88rem;line-height:1.55;color:#e2e8f0;margin-bottom:14px;">' +
                        '<div style="font-weight:800;color:#f8fafc;margin-bottom:8px;">💻 Instalar ícono de "' + appTitle + '" en el Escritorio de Windows:</div>' +
                        '<ol style="padding-left:18px;margin:0;">' +
                            '<li style="margin-bottom:8px;">Mirá el extremo derecho de la <strong>barra de direcciones de Chrome o Edge</strong> (arriba a la derecha, junto a la estrella de favoritos).</li>' +
                            '<li style="margin-bottom:8px;">Hacé clic en el ícono de monitor con flecha <strong>«🖥️⬇️ Instalar ' + appTitle + '»</strong> (o en el menú <strong>⋮ → Guardar y compartir → Instalar página como aplicación</strong>).</li>' +
                            '<li>Confirmá en <strong>«Instalar»</strong>: Windows creará automáticamente el acceso directo con el <strong>logo oficial de ' + appTitle + '</strong> en tu Escritorio y Barra de tareas.</li>' +
                        '</ol>' +
                      '</div>'
                ) +
                '<div style="text-align:right;">' +
                    '<button id="lamda-pwa-modal-ok" style="background:#334155;color:#f8fafc;border:none;padding:8px 16px;border-radius:7px;font-weight:700;cursor:pointer;font-size:0.85rem;">Entendido</button>' +
                '</div>' +
            '</div>';
        document.body.appendChild(overlay);
        var btnPref = document.getElementById('btn-toggle-prefer-mobile');
        if (btnPref) {
            btnPref.onclick = function() {
                try {
                    var current = localStorage.getItem('lamda_prefer_mobile_home') === '1';
                    if (current) {
                        localStorage.removeItem('lamda_prefer_mobile_home');
                        btnPref.style.background = '#1e293b';
                        btnPref.style.borderColor = '#64748b';
                        btnPref.textContent = '📌 Hacer que el ícono en este celular abra siempre LAMDA Móvil';
                    } else {
                        localStorage.setItem('lamda_prefer_mobile_home', '1');
                        window.location.href = '/mobile/home.html';
                    }
                } catch (e) {}
            };
        }
        document.getElementById('lamda-pwa-modal-close').onclick = function() { overlay.remove(); };
        document.getElementById('lamda-pwa-modal-ok').onclick = function() { overlay.remove(); };
        overlay.onclick = function(ev) { if (ev.target === overlay) overlay.remove(); };
    };

    function initCloudDomEnhancements() {
        ensureRuntimePrintGuardStyle();
        rewriteAllDomLinks(document);
        if (isPrintOrHeadlessContext()) {
            removeAllRuntimeOverlays();
            return;
        }
        setupPwaManifestAndButtons();
        renderSubtleEnvironmentWatermark(window.__LAMDA_ENV_STATUS__ || null);
        renderEstacionDepositoWidget();
        if (isEstacionDepositoEnabled()) {
            startStationHeartbeat();
            probeLocalZebraPresence(true);
        }
        pollSystemStatus();
        setInterval(pollSystemStatus, 12000);

        if (typeof window.addEventListener === 'function') {
            window.addEventListener('storage', function(ev) {
                if (!ev || ev.key === ESTACION_DEPOSITO_KEY || ev.key === null) {
                    if (isEstacionDepositoEnabled()) {
                        startStationHeartbeat();
                        probeLocalZebraPresence(true);
                    } else {
                        stopStationHeartbeat();
                        clearPhysicalPresence();
                        stationBridgeState = {
                            status: 'off',
                            reason: null,
                            telemetry: null,
                            lastCheckedAt: Date.now(),
                            lastError: ''
                        };
                        renderEstacionDepositoWidget();
                        renderZebraBanner((window.__LAMDA_ENV_STATUS__ && window.__LAMDA_ENV_STATUS__.zebraQueue) || null);
                    }
                }
            });
        }

        if (typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', function() {
                if (!document.hidden && isEstacionDepositoEnabled()) {
                    probeLocalZebraPresence(true);
                }
            });
        }

        if (isCloudSinglePortOrigin() && document.body && typeof MutationObserver !== 'undefined') {
            var rewriteTimer = null;
            var obs = new MutationObserver(function() {
                if (rewriteTimer) return;
                rewriteTimer = setTimeout(function() {
                    rewriteTimer = null;
                    rewriteAllDomLinks(document);
                }, 120);
            });
            obs.observe(document.body, { childList: true, subtree: true });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initCloudDomEnhancements);
    } else {
        initCloudDomEnhancements();
    }
})();
`;

const RUNTIME_ASSET_VERSION = '20261217_sync_cookie_v2';

function injectScriptTagInHtml(htmlContent, servicePort = 3005, options = {}) {
    if (typeof htmlContent !== 'string') return htmlContent;
    let outHtml = htmlContent;
    const portNum = Number(servicePort);
    if ([3000, 3002, 3003, 3004].includes(portNum)) {
        outHtml = outHtml.replace(
            /\b(src|href)=(["'])\/(js|css)\//gi,
            `$1=$2/gw/${portNum}/$3/`
        );
    }
    if (options && options.stripRuntimeScript) {
        outHtml = outHtml.replace(/<script\b[^>]*\bsrc=["'][^"']*\/lamda-cloud-runtime\.js(?:\?[^"']*)?["'][^>]*>\s*<\/script>/gi, '');
        return outHtml;
    }
    if (options && options.skipRuntimeInjection) {
        return outHtml;
    }
    if (outHtml.includes('/lamda-cloud-runtime.js')) {
        return outHtml.replace(
            /(<script\b[^>]*\bsrc=["'])([^"']*\/lamda-cloud-runtime\.js)(?:\?[^"']*)?(["'][^>]*>)/gi,
            `$1$2?v=${RUNTIME_ASSET_VERSION}$3`
        );
    }
    const hasManifest = /rel=["']manifest["']/i.test(outHtml);
    const manifestTag = hasManifest ? '' : '\n    <link rel="manifest" href="/lamda-manifest.json">';
    const scriptTag = `<script src="/lamda-cloud-runtime.js?v=${RUNTIME_ASSET_VERSION}"></script>` + manifestTag;
    if (/<head[^>]*>/i.test(outHtml)) {
        return outHtml.replace(/<head[^>]*>/i, (match) => `${match}\n    ${scriptTag}`);
    }
    if (/<body[^>]*>/i.test(outHtml)) {
        return outHtml.replace(/<body[^>]*>/i, (match) => `${match}\n    ${scriptTag}`);
    }
    return `${scriptTag}\n${outHtml}`;
}

function attachLamdaCloudRuntime(app, servicePort = 3000) {
    // 0. Compatibilidad de rutas /gw/300X en acceso directo local (localhost:300X)
    const portNum = Number(servicePort);
    if ([3000, 3002, 3003, 3004].includes(portNum)) {
        const gwPrefix = `/gw/${portNum}`;
        app.use((req, res, next) => {
            if (req.url === gwPrefix || req.url.startsWith(gwPrefix + '/')) {
                req.url = req.url.slice(gwPrefix.length) || '/';
            }
            next();
        });
    }

    // 0A. Candado Triple Anti-Doble Arranque (LAMDA_ROLE=GALPON_BRIDGE_ONLY -> HTTP 423 / HTTP 302)
    app.use(galponBridgeRoleLockMiddleware);

    // 0B. Contexto de Presencia Física por Loopback (X-Lamda-Physical-Station: PCALMACEN_VERIFIED + HMAC Token)
    app.use(middlewareContextoPresenciaZebra);

    // 0C. Manifest y Service Worker para Acceso Directo Oficial "LAMDA" (Color en Producción Nube/Local; Escala de Grises solo en Modo Laboratorio)
    const serveRootManifest = (req, res) => {
        const isLab = esModoLaboratorio();
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        if (isLab) {
            return res.json({
                id: '/?app=lamda-lab',
                name: 'LAMDA Laboratorio',
                short_name: 'LAMDA Lab',
                description: 'Sistema LAMDA — Entorno de Desarrollo y Laboratorio (etiquetas_pruebas)',
                start_url: '/gw/3000/',
                scope: '/',
                display: 'standalone',
                background_color: '#e4e4e7',
                theme_color: '#52525b',
                icons: [
                    { src: '/mobile/icon-lab-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                    { src: '/mobile/icon-lab-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                    { src: '/mobile/apple-touch-icon-lab.png', sizes: '180x180', type: 'image/png', purpose: 'any' }
                ]
            });
        }
        return res.json({
            id: '/?app=lamda-produccion',
            name: 'LAMDA',
            short_name: 'LAMDA',
            description: 'Sistema Integral de Gestión LAMDA',
            start_url: '/gw/3000/',
            scope: '/',
            display: 'standalone',
            background_color: '#0f172a',
            theme_color: '#6d28d9',
            icons: [
                { src: '/mobile/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: '/mobile/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                { src: '/mobile/apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' }
            ]
        });
    };
    app.get('/lamda-manifest.json', serveRootManifest);
    app.get('/lamda-prueba-manifest.json', serveRootManifest);

    app.get('/lamda-prueba-sw.js', (req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Service-Worker-Allowed', '/');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.send(
            "self.addEventListener('install', function() { self.skipWaiting(); });\n" +
            "self.addEventListener('activate', function(e) { e.waitUntil(self.clients.claim()); });\n" +
            "self.addEventListener('fetch', function() {});\n"
        );
    });

    // 0D. Solo en Modo Laboratorio (etiquetas_pruebas), personalizar el manifest PWA de /mobile con íconos en escala de grises
    app.get('/mobile/manifest.json', (req, res, next) => {
        if (!esModoLaboratorio()) return next();
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        return res.json({
            id: '/mobile/?app=lamda-movil-lab',
            name: 'LAMDA Móvil Lab',
            short_name: 'LAMDA Móvil Lab',
            description: 'Entorno de Desarrollo y Laboratorio — LAMDA Móvil (Escala de Grises)',
            start_url: './home.html',
            scope: './',
            display: 'standalone',
            background_color: '#e4e4e7',
            theme_color: '#52525b',
            orientation: 'portrait',
            icons: [
                { src: 'icon-lab-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
                { src: 'icon-lab-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
                { src: 'apple-touch-icon-lab.png', sizes: '180x180', type: 'image/png', purpose: 'any' }
            ]
        });
    });

    // 1. Servir el script de cliente unificado
    app.get('/lamda-cloud-runtime.js', (req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        const isLab = esModoLaboratorio();
        let preamble = '';
        if (isLab) {
            let adminJwt = '';
            try {
                const jwt = require('jsonwebtoken');
                adminJwt = jwt.sign({ id: 2, usuario: 'Tincho', rol_id: 1 }, JWT_SECRET, { expiresIn: '365d' });
            } catch (_) {}
            const mobileToken = Buffer.from(`2:${Date.now()}`).toString('base64');
            preamble = `(function(){
    window.__LAMDA_IS_LABORATORIO__ = true;
    try {
        var rawSes = localStorage.getItem('sesion_chofer') || sessionStorage.getItem('sesion_chofer');
        var sesObj = rawSes ? JSON.parse(rawSes) : null;
        if (!sesObj || !sesObj.token || !sesObj.id) {
            var defaultSes = JSON.stringify({ id: 2, usuario: 'Tincho', nombre: 'Martin Ignacio Serrano', rol_id: 1, token: '${mobileToken}' });
            localStorage.setItem('sesion_chofer', defaultSes);
            sessionStorage.setItem('sesion_chofer', defaultSes);
        }
        var p = (window.location && window.location.pathname) ? window.location.pathname.toLowerCase() : '';
        if (p === '/mobile' || p === '/mobile/' || p === '/mobile/index.html' || p === '/public/mobile/index.html') {
            window.location.replace('/mobile/home.html');
            return;
        }
        if ('${adminJwt}') {
            localStorage.setItem('token', '${adminJwt}');
        }
        if (!localStorage.getItem('colaboradorActivo')) {
            localStorage.setItem('colaboradorActivo', JSON.stringify({ id: 2, nombre: 'Martin Ignacio Serrano', usuario: 'Tincho', rol_id: 1, timestamp: new Date().toISOString() }));
        }
        if (!sessionStorage.getItem('usuarioInventario')) {
            sessionStorage.setItem('usuarioInventario', JSON.stringify({ id: 2, nombre: 'Martin Ignacio Serrano', usuario: 'Tincho' }));
            sessionStorage.setItem('inventario_usuario_id', '2');
        }
    } catch (e) {}
})();\n`;
        }
        res.send(preamble + CLIENT_RUNTIME_SCRIPT);
    });

    // 1B. Sincronización de Cookie HttpOnly lamda_cloud_jwt desde sesión activa
    app.post('/api/system/auth/sync-cookie', (req, res) => {
        const hdrs = req.headers || {};
        const tokenEnviado = String(
            hdrs.authorization ||
            hdrs['x-access-token'] ||
            hdrs['x-chofer-token'] ||
            (req.body && req.body.token) ||
            ''
        ).trim().replace(/^Bearer\s+/i, '').trim();

        const userFromToken = tokenEnviado ? verificarTokenOExtraerUsuario(tokenEnviado) : null;
        if (userFromToken) {
            emitirCookieSesionCloud(req, res, userFromToken);
            return res.json({ ok: true, usuario: userFromToken.usuario || userFromToken.id });
        }

        const cookies = parseCookies(hdrs.cookie || '');
        const cookieTok = cookies[COOKIE_NAME] || '';
        const userFromCookie = cookieTok ? verificarTokenOExtraerUsuario(cookieTok) : null;
        if (userFromCookie) {
            return res.json({
                ok: true,
                usuario: userFromCookie.usuario || userFromCookie.id,
                already_authenticated: true,
                clear_stale_local_token: Boolean(tokenEnviado)
            });
        }

        return res.status(401).json({ ok: false, error: 'Token no válido para sincronizar cookie' });
    });

    // 2. Endpoint de estado de entorno (Modo Laboratorio + Cola Zebra Retenida + Presencia Física)
    app.get('/api/system/env-status', async (req, res) => {
        const isLaboratorio = esModoLaboratorio();
        const flagNube = String(process.env.LAMDA_MODO_PRUEBA_NUBE || '').trim().toLowerCase();
        const flagRedirect = String(process.env.SAFE_DELIVERY_REDIRECT || '').trim().toLowerCase();
        const isPruebaNube = flagNube === 'true' || flagNube === '1' || flagRedirect === 'true' || flagRedirect === '1';
        const zebraQueue = await obtenerResumenColaRetenida();
        const clientIp = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
        const bridgeSt = (zebraQueue && zebraQueue.bridgeStatus) ? zebraQueue.bridgeStatus : null;
        const bridgeHbMs = (bridgeSt && bridgeSt.last_heartbeat_at) ? new Date(bridgeSt.last_heartbeat_at).getTime() : 0;
        const bridgeActiveRecently = bridgeHbMs > 0 && (Date.now() - bridgeHbMs) < 25000;
        const bridgeIp = (bridgeSt && bridgeSt.ip_origen) ? String(bridgeSt.ip_origen).split(',')[0].trim() : '';
        const canProbeLocalBridge = Boolean(
            bridgeActiveRecently &&
            (!bridgeIp || !clientIp || bridgeIp === clientIp || clientIp === '127.0.0.1' || clientIp === '::1')
        );
        let orphanAuditAlert = null;
        if (esModoCloudOLinux() && !isLaboratorio) {
            try {
                orphanAuditAlert = await obtenerUltimaAlertaHuerfanasPendiente();
            } catch (_) {}
        }
        res.json({
            ok: true,
            servicePort,
            isLaboratorio,
            isPruebaNube,
            lamdaRole: process.env.LAMDA_ROLE || 'PRIMARY',
            physicalPresence: req.zebraPhysicalPresence || { estacionFisicaVerificada: false },
            canProbeLocalBridge,
            safeRedirectWhatsapp: process.env.SAFE_REDIRECT_WHATSAPP_TO || '5492216615746',
            safeRedirectEmail: process.env.SAFE_REDIRECT_EMAIL_TO || 'miserrano75@gmail.com',
            isCloudMode: esModoCloudOLinux(),
            dbName: process.env.DB_NAME || 'etiquetas',
            afipEnv: (isLaboratorio || isPruebaNube) ? 'HOMO' : (process.env.AFIP_ENV || 'PROD'),
            whatsappModoEspejo: String(process.env.WHATSAPP_MODO_ESPEJO || '').toLowerCase() === 'true',
            zebraQueue,
            orphanAuditAlert
        });
    });

    // 2B. Diagnóstico Integral de ARCA en la Nube (Facturación + Padrón CUIT Clientes + Criptografía OpenSSL)
    // Garantiza 0% de interferencia con el Ticket de Acceso (TA) de Facturación (wsfe) activo en PcAlmacen.
    app.get('/api/system/arca-diagnostico', async (req, res) => {
        const os = require('os');
        const https = require('https');
        const { execFile } = require('child_process');
        const { promisify } = require('util');
        const execFileAsync = promisify(execFile);

        const rawOpenSsl = process.env.OPENSSL_EXE || process.env.OPENSSL_BIN || '';
        const opensslBin = (process.platform !== 'win32' && (!rawOpenSsl || rawOpenSsl.includes(':\\')))
            ? 'openssl'
            : (rawOpenSsl || 'C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe');

        const certsDir = path.resolve(__dirname, '../facturacion/certs');
        const cuitPrueba = String(req.query.cuit || '23248921749').replace(/[^0-9]/g, '');

        async function inspectCertAndTestSign(label, certName, keyName, servicioAsociado) {
            const certPath = path.join(certsDir, certName);
            const keyPath = path.join(certsDir, keyName);
            const info = {
                label,
                servicioAsociado,
                certExists: fs.existsSync(certPath),
                keyExists: fs.existsSync(keyPath),
                subject: null,
                issuer: null,
                notBefore: null,
                notAfter: null,
                cmsSignatureTestOk: false,
                cmsBytes: 0,
                error: null
            };
            if (!info.certExists || !info.keyExists) {
                info.error = 'Archivo de certificado o clave privada no encontrado en ' + certsDir;
                return info;
            }
            try {
                const { stdout } = await execFileAsync(opensslBin, [
                    'x509', '-in', certPath, '-noout', '-subject', '-issuer', '-dates'
                ]);
                const lines = String(stdout || '').split(/\r?\n/);
                for (const ln of lines) {
                    if (ln.startsWith('subject=')) info.subject = ln.replace(/^subject=/, '').trim();
                    if (ln.startsWith('issuer=')) info.issuer = ln.replace(/^issuer=/, '').trim();
                    if (ln.startsWith('notBefore=')) info.notBefore = ln.replace(/^notBefore=/, '').trim();
                    if (ln.startsWith('notAfter=')) info.notAfter = ln.replace(/^notAfter=/, '').trim();
                }
                const tmpTra = path.join(os.tmpdir(), `diag_tra_${Date.now()}_${Math.random().toString(36).slice(2)}.xml`);
                const tmpCms = path.join(os.tmpdir(), `diag_cms_${Date.now()}_${Math.random().toString(36).slice(2)}.cms`);
                try {
                    fs.writeFileSync(tmpTra, '<loginTicketRequest version="1.0"><service>' + servicioAsociado + '</service></loginTicketRequest>', 'utf8');
                    await execFileAsync(opensslBin, [
                        'smime', '-sign', '-in', tmpTra, '-out', tmpCms, '-outform', 'DER',
                        '-signer', certPath, '-inkey', keyPath, '-nodetach', '-binary'
                    ]);
                    if (fs.existsSync(tmpCms)) {
                        const stat = fs.statSync(tmpCms);
                        info.cmsBytes = stat.size;
                        info.cmsSignatureTestOk = stat.size > 500;
                    }
                } finally {
                    try { if (fs.existsSync(tmpTra)) fs.unlinkSync(tmpTra); } catch (_) {}
                    try { if (fs.existsSync(tmpCms)) fs.unlinkSync(tmpCms); } catch (_) {}
                }
            } catch (err) {
                info.error = err.message;
            }
            return info;
        }

        function callWsfeProdDummy() {
            return new Promise((resolve) => {
                const t0 = Date.now();
                const soapBody =
                    '<?xml version="1.0" encoding="utf-8"?>' +
                    '<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">' +
                    '<soap:Body><FEDummy xmlns="http://ar.gov.afip.dif.FEV1/" /></soap:Body></soap:Envelope>';
                const reqHttps = https.request('https://servicios1.afip.gov.ar/wsfev1/service.asmx', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'text/xml; charset=utf-8',
                        'SOAPAction': '"http://ar.gov.afip.dif.FEV1/FEDummy"',
                        'Content-Length': Buffer.byteLength(soapBody)
                    },
                    timeout: 12000
                }, (resp) => {
                    let data = '';
                    resp.on('data', (chunk) => { data += chunk; });
                    resp.on('end', () => {
                        const appServer = (/<AppServer>([^<]+)<\/AppServer>/i.exec(data) || [])[1] || null;
                        const dbServer = (/<DbServer>([^<]+)<\/DbServer>/i.exec(data) || [])[1] || null;
                        const authServer = (/<AuthServer>([^<]+)<\/AuthServer>/i.exec(data) || [])[1] || null;
                        resolve({
                            ok: appServer === 'OK' && dbServer === 'OK' && authServer === 'OK',
                            statusCode: resp.statusCode,
                            latencyMs: Date.now() - t0,
                            endpoint: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx',
                            appServer,
                            dbServer,
                            authServer,
                            notaSeguridad: 'Verificación 100% pasiva (FEDummy): NO consume ni invalida el Ticket de Acceso (TA) de Facturación (wsfe) activo en PcAlmacen.'
                        });
                    });
                });
                reqHttps.on('error', (err) => {
                    resolve({ ok: false, error: err.message, latencyMs: Date.now() - t0 });
                });
                reqHttps.on('timeout', () => {
                    reqHttps.destroy();
                    resolve({ ok: false, error: 'Timeout conectando a servicios1.afip.gov.ar', latencyMs: Date.now() - t0 });
                });
                reqHttps.write(soapBody);
                reqHttps.end();
            });
        }

        try {
            let opensslVersion = null;
            try {
                const { stdout } = await execFileAsync(opensslBin, ['version']);
                opensslVersion = String(stdout || '').trim();
            } catch (e) {
                opensslVersion = 'Error: ' + e.message;
            }

            const [certFactProd, certPadronProd, certHomo, wsfeDummy] = await Promise.all([
                inspectCertAndTestSign('Facturación Electrónica Producción (CN=LAMDA_FACTURACION)', 'prod-cert.pem', 'prod-key.pem', 'wsfe'),
                inspectCertAndTestSign('Padrón A5 Clientes Búnker Producción (CN=lamda_clientes)', 'lamda_clientes.crt', 'lamda_clientes.key', 'ws_sr_constancia_inscripcion'),
                inspectCertAndTestSign('Facturación Homologación (CN=LAMDAHOMO2025M)', 'homo_cert.pem', 'homo_key.pem', 'wsfe'),
                callWsfeProdDummy()
            ]);

            let padronTest = { ok: false, cuitConsultado: cuitPrueba };
            const tPadron0 = Date.now();
            try {
                const { consultarPadron } = require('../logistica/services/arcaService');
                const datosCuit = await consultarPadron(cuitPrueba);
                padronTest = {
                    ok: true,
                    cuitConsultado: cuitPrueba,
                    latencyMs: Date.now() - tPadron0,
                    endpoint: 'https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5',
                    servicio: 'ws_sr_constancia_inscripcion',
                    datos: datosCuit
                };
            } catch (errPadron) {
                padronTest = {
                    ok: false,
                    cuitConsultado: cuitPrueba,
                    latencyMs: Date.now() - tPadron0,
                    error: errPadron.message
                };
            }

            let taTableRows = [];
            try {
                const { pool } = require('../logistica/config/database');
                const rTa = await pool.query(`
                    SELECT entorno, servicio, expira_en, creado_en, cuit, origen_host,
                           (expira_en > NOW()) AS vigente,
                           ROUND(EXTRACT(EPOCH FROM (expira_en - NOW())) / 60) AS minutos_restantes
                    FROM public.factura_afip_ta
                    ORDER BY entorno, servicio
                `);
                taTableRows = rTa.rows || [];
            } catch (_) {}

            const flagNube = String(process.env.LAMDA_MODO_PRUEBA_NUBE || '').trim().toLowerCase();
            const isPruebaNube = flagNube === 'true' || flagNube === '1';

            return res.json({
                ok: Boolean(
                    certFactProd.cmsSignatureTestOk &&
                    certPadronProd.cmsSignatureTestOk &&
                    wsfeDummy.ok &&
                    padronTest.ok
                ),
                timestamp: new Date().toISOString(),
                host: os.hostname(),
                platform: `${process.platform} (${os.release()})`,
                openssl: {
                    binary: opensslBin,
                    version: opensslVersion
                },
                resguardoPcAlmacen: {
                    modoPruebaNubeActivo: isPruebaNube,
                    emisionRealWsfeBloqueadaEnNubePrueba: isPruebaNube,
                    explicacion: 'Mientras PcAlmacen es titular en el depósito, nube-prueba mantiene bloqueado el pedido de TA PROD/wsfe para jamás competir con la facturación local. La aptitud de PROD/wsfe se verifica mediante firma CMS local + FEDummy pasivo.'
                },
                certificados: {
                    facturacionProd: certFactProd,
                    padronClientesProd: certPadronProd,
                    facturacionHomo: certHomo
                },
                wsfeProduccionDummy: wsfeDummy,
                padronClientesA5: padronTest,
                ticketsAccesoEnBD: taTableRows
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    });

    // 2C. Diagnóstico Integral de Servicios de IA ("Chofer" / Gemini) en la Nube y Resguardo de Switch Local <-> Nube
    app.get('/api/system/ia-diagnostico', async (req, res) => {
        try {
            const flagNube = String(process.env.LAMDA_MODO_PRUEBA_NUBE || '').trim().toLowerCase();
            const flagRedirect = String(process.env.SAFE_DELIVERY_REDIRECT || '').trim().toLowerCase();
            const isPruebaNube = flagNube === 'true' || flagNube === '1' || flagRedirect === 'true' || flagRedirect === '1';
            const isEspejoWa = String(process.env.WHATSAPP_MODO_ESPEJO || '').trim().toLowerCase() === 'true';
            const isStandbyWa = String(process.env.LAMDA_ROLE || '').trim().toUpperCase() === 'GALPON_BRIDGE_ONLY' || String(process.env.WHATSAPP_STANDBY_PASIVO || '').trim().toLowerCase() === 'true';

            const keyPrimary = String(process.env.GEMINI_API_KEY || '').trim();
            const keyBackup = String(process.env.GEMINI_API_KEY_BACKUP || '').trim();

            let modoCredLlm = null;
            try {
                const agenteHibridoLlm = require('../services/whatsappAgenteHibridoLlmService');
                modoCredLlm = agenteHibridoLlm.obtenerModoCredencialGemini();
            } catch (errSalud) {
                modoCredLlm = { error: errSalud.message };
            }

            let saludLlm = { ok: false };
            if (keyPrimary.length > 10) {
                const https = require('https');
                const tPing0 = Date.now();
                saludLlm = await new Promise((resolve) => {
                    const reqG = https.get(
                        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash?key=' + encodeURIComponent(keyPrimary),
                        { timeout: 10000 },
                        (resp) => {
                            let body = '';
                            resp.on('data', (c) => { body += c; });
                            resp.on('end', () => {
                                try {
                                    const parsed = JSON.parse(body);
                                    resolve({
                                        ok: resp.statusCode === 200 && Boolean(parsed && parsed.name),
                                        statusCode: resp.statusCode,
                                        latencyMs: Date.now() - tPing0,
                                        modelVerified: parsed.name || 'models/gemini-2.5-flash',
                                        displayName: parsed.displayName || 'Gemini 2.5 Flash',
                                        modoCredencialAgente: modoCredLlm ? modoCredLlm.modo : null
                                    });
                                } catch (e) {
                                    resolve({ ok: false, statusCode: resp.statusCode, error: e.message });
                                }
                            });
                        }
                    );
                    reqG.on('error', (err) => resolve({ ok: false, error: err.message, latencyMs: Date.now() - tPing0 }));
                    reqG.on('timeout', () => { reqG.destroy(); resolve({ ok: false, error: 'Timeout Gemini API', latencyMs: Date.now() - tPing0 }); });
                });
            }

            let estadoCredito = null;
            try {
                const iaCreditoMonitor = require('../services/iaCreditoMonitorService');
                estadoCredito = iaCreditoMonitor.leerLedgerDisco();
            } catch (errCred) {
                estadoCredito = { error: errCred.message };
            }

            return res.json({
                ok: Boolean(saludLlm && saludLlm.ok && keyPrimary.length > 10),
                timestamp: new Date().toISOString(),
                credenciales: {
                    geminiApiKeyPrincipalConfigurada: keyPrimary.length > 10,
                    geminiApiKeyPrincipalPrefijo: keyPrimary ? keyPrimary.slice(0, 8) + '...' : null,
                    geminiApiKeyBackupConfigurada: keyBackup.length > 10,
                    geminiApiKeyBackupPrefijo: keyBackup ? keyBackup.slice(0, 8) + '...' : null
                },
                pingEnVivoGemini: saludLlm,
                presupuestoYTokensLedger: estadoCredito,
                modulosIaRelevados: [
                    {
                        modulo: '1. Asistente Híbrido CRM WhatsApp ("Chofer" / Mesa de Agentes)',
                        archivo: 'src/services/whatsappAgenteHibridoLlmService.js',
                        modelo: process.env.GEMINI_MODEL || 'gemini-3.8-flash / gemini-flash-latest',
                        modoDisparo: 'Bajo demanda (al hacer clic en Generar Propuesta IA en Mesa de Agentes)',
                        estadoEnNube: saludLlm.ok ? 'ACTIVO_Y_VERIFICADO' : 'ERROR'
                    },
                    {
                        modulo: '2. Transcriptor Automático de Audios de Clientes WhatsApp (Ogg Opus -> Texto)',
                        archivo: 'src/services/whatsappAudioTranscriberService.js',
                        modelo: 'gemini-2.5-flash (multimodal nativo) + fallback Whisper local',
                        modoDisparo: 'Automático al ingresar audio PTT de Cliente Búnker en el servidor Activo; o bajo demanda desde el CRM',
                        proteccionSwitch: (isPruebaNube || isEspejoWa || isStandbyWa)
                            ? 'BLOQUEADO_EN_STANDBY_PRUEBA (No transcribe en duplicado mientras PcAlmacen es titular)'
                            : 'ACTIVO_TITULAR'
                    },
                    {
                        modulo: '3. Conciliador Inteligente de Extractos Bancarios (Home Banking / Cuentas Bancarias)',
                        archivo: 'src/facturacion/services/geminiService.js + cuentasBancariasService.js',
                        modelo: 'gemini-2.5-flash',
                        modoDisparo: 'Bajo demanda al importar movimientos bancarios en Facturación (3004)',
                        estadoEnNube: keyPrimary.length > 10 ? 'ACTIVO_Y_VERIFICADO' : 'FALTA_API_KEY'
                    },
                    {
                        modulo: '4. Monitor de Presupuesto y Tokens IA (Ledger USD)',
                        archivo: 'src/services/iaCreditoMonitorService.js',
                        modelo: 'Auditoría contable de tokens (data/ia_credito_ledger.json)',
                        estadoEnNube: (estadoCredito && !estadoCredito.error) ? 'ACTIVO_Y_VERIFICADO' : 'ERROR'
                    }
                ],
                resguardoSwitchLocalNube: {
                    modoPruebaNubeActivo: isPruebaNube,
                    modoEspejoWaActivo: isEspejoWa,
                    modoStandbyPasivoActivo: isStandbyWa,
                    garantiaNoDuplicacion: 'Ningún servicio de IA envía mensajes autónomos sin acción humana. El único proceso automático en segundo plano (transcripción de audios entrantes de clientes por WhatsApp) está bloqueado por candado en el servidor en Standby/Prueba, garantizando 0% de duplicación entre Local y Nube.'
                }
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    });

    // 3. Endpoints de gestión de Bandeja Zebra (Liberar / Descartar / Agente Local)
    app.get('/api/system/print-queue/status', async (req, res) => {
        const resumen = await obtenerResumenColaRetenida();
        res.json({ ok: true, ...resumen });
    });

    app.post('/api/system/print-queue/release/:id', async (req, res) => {
        try {
            const jobId = parseInt(req.params.id, 10);
            if (!Number.isFinite(jobId) || jobId <= 0) {
                return res.status(400).json({ ok: false, error: 'ID de trabajo inválido.' });
            }
            const result = await liberarEtiquetasRetenidas([jobId]);
            res.json({ ok: true, id: jobId, ...result });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/system/print-queue/release-all', async (req, res) => {
        try {
            const ids = (req.body && Array.isArray(req.body.ids)) ? req.body.ids : null;
            const result = await liberarEtiquetasRetenidas(ids);
            res.json({ ok: true, ...result });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/system/print-queue/discard-all', async (req, res) => {
        try {
            const ids = (req.body && Array.isArray(req.body.ids)) ? req.body.ids : null;
            const result = await descartarEtiquetasRetenidas(ids);
            res.json({ ok: true, ...result });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.get('/api/system/print-queue/agent-pull', async (req, res) => {
        try {
            const tokenHeader = String(req.headers['x-lamda-print-token'] || req.query.token || '').trim();
            const expectedToken = String(process.env.LAMDA_PRINT_BRIDGE_TOKEN || obtenerSecretoPresenciaZebra()).trim();
            if (!tokenHeader || tokenHeader !== expectedToken) {
                return res.status(401).json({ ok: false, error: 'Token de Print Bridge inválido.' });
            }
            await registrarHeartbeatAgenteZebra({
                estacionId: 'PCALMACEN',
                ipOrigen: String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || '127.0.0.1'),
                estadoImpresora: 'ONLINE'
            });
            const jobs = await obtenerTrabajosLiberadosParaAgente(20);
            res.json({ ok: true, jobs });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });


    // 3C. Endpoint Administrativo Protegido para Clonar Base Productiva hacia etiquetas_pruebas (Notebook / PC)
    app.get('/api/admin/db-snapshot-pruebas', async (req, res) => {
        try {
            const crypto = require('crypto');
            const zlib = require('zlib');
            const { spawn } = require('child_process');
            const providedKey = String(req.headers['x-lamda-snapshot-key'] || '').trim();
            const expectedKey = String(process.env.LAMDA_DB_SNAPSHOT_SECRET || 'lamda-snapshot-sec-9f8e7d6c5b4a3210-b2b-prod-2026').trim();
            const bufA = Buffer.from(providedKey, 'utf8');
            const bufB = Buffer.from(expectedKey, 'utf8');
            if (!providedKey || bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
                return res.status(401).json({ ok: false, error: 'No autorizado: clave de snapshot inválida.' });
            }

            const dbHost = process.env.DB_HOST || 'localhost';
            const dbPort = String(process.env.DB_PORT || '5432');
            const dbUser = process.env.DB_USER || 'postgres';
            const dbPass = process.env.DB_PASSWORD || 'postgres';
            const dbName = 'etiquetas';

            let pgDumpBin = 'pg_dump';
            if (process.platform === 'win32') {
                for (const v of [18, 17, 16, 15, 14, 13, 12]) {
                    const c = `C:\\Program Files\\PostgreSQL\\${v}\\bin\\pg_dump.exe`;
                    if (fs.existsSync(c)) { pgDumpBin = c; break; }
                }
            }

            res.setHeader('Content-Type', 'application/gzip');
            res.setHeader('Content-Disposition', 'attachment; filename="etiquetas_produccion_sanitizado.sql.gz"');

            const dumpArgs = [
                '-h', dbHost,
                '-p', dbPort,
                '-U', dbUser,
                '-d', dbName,
                '--no-owner',
                '--no-privileges',
                '--exclude-table-data=public.factura_afip_ta'
            ];

            const dumpProc = spawn(pgDumpBin, dumpArgs, {
                env: { ...process.env, PGPASSWORD: dbPass },
                stdio: ['ignore', 'pipe', 'pipe']
            });

            const gzipStream = zlib.createGzip({ level: 1 });
            dumpProc.stdout.pipe(gzipStream).pipe(res);
            dumpProc.stderr.on('data', () => {});
            dumpProc.on('error', (err) => {
                if (!res.headersSent) res.status(500).json({ ok: false, error: err.message });
            });
        } catch (err) {
            if (!res.headersSent) res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/system/print-queue/agent-ack/:id', async (req, res) => {
        try {
            const tokenHeader = String(req.headers['x-lamda-print-token'] || req.query.token || '').trim();
            const expectedToken = String(process.env.LAMDA_PRINT_BRIDGE_TOKEN || obtenerSecretoPresenciaZebra()).trim();
            if (!tokenHeader || tokenHeader !== expectedToken) {
                return res.status(401).json({ ok: false, error: 'Token de Print Bridge inválido.' });
            }
            const jobId = parseInt(req.params.id, 10);
            const exito = req.body ? Boolean(req.body.exito) : true;
            const errorDetalle = req.body ? req.body.errorDetalle : null;
            await confirmarImpresionAgente(jobId, exito, errorDetalle);
            res.json({ ok: true });
        } catch (err) {
            res.status(500).json({ ok: false, error: err.message });
        }
    });

    // 3D. Auditoría de Operaciones Locales Huérfanas (PcAlmacen -> Cloud) y Detector de Conectividad Cloud
    app.post('/api/system/orphan-audit/compare', async (req, res) => {
        try {
            const tokenHeader = String(req.headers['x-lamda-print-token'] || '').trim();
            const expectedToken = String(process.env.LAMDA_PRINT_BRIDGE_TOKEN || obtenerSecretoPresenciaZebra()).trim();
            let authorized = false;
            if (tokenHeader && expectedToken) {
                const bufA = Buffer.from(tokenHeader, 'utf8');
                const bufB = Buffer.from(expectedToken, 'utf8');
                if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
                    authorized = true;
                }
            }
            if (!authorized && verificarTokenOExtraerUsuario(req)) {
                authorized = true;
            }
            if (!authorized) {
                return res.status(401).json({ ok: false, error: 'No autorizado para comparar auditoría de huérfanas.' });
            }

            const payload = req.body || {};
            const resultado = await compararInventarioContraDestino(null, payload);
            let saved = null;
            if (payload.persist !== false) {
                saved = await guardarReporteAuditoriaHuerfanas(null, resultado);
            }
            return res.json({
                ...resultado,
                reportId: saved ? saved.id : null
            });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.get('/api/system/orphan-audit/latest', async (req, res) => {
        try {
            const alert = await obtenerUltimaAlertaHuerfanasPendiente();
            return res.json({ ok: true, alert: alert || null });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.post('/api/system/orphan-audit/ack/:id', async (req, res) => {
        try {
            const user = verificarTokenOExtraerUsuario(req);
            const updated = await marcarAlertaHuerfanasRevisada(null, req.params.id, (user && (user.usuario || user.id)) || 'OPERADOR');
            if (!updated) {
                return res.status(404).json({ ok: false, error: 'Reporte de auditoría no encontrado.' });
            }
            return res.json({ ok: true, updated });
        } catch (err) {
            return res.status(500).json({ ok: false, error: err.message });
        }
    });

    app.get('/api/system/cloud-reachability', async (req, res) => {
        const https = require('https');
        const targetUrl = String(process.env.LAMDA_CLOUD_PRINT_URL || 'https://logistica.lamdaser.com').replace(/\/+$/, '') + '/health';
        const checkedAt = new Date().toISOString();
        const probe = await new Promise((resolve) => {
            try {
                const reqH = https.get(targetUrl, { timeout: 3500 }, (resp) => {
                    resp.resume();
                    resolve({ cloudReachable: resp.statusCode >= 200 && resp.statusCode < 500, statusCode: resp.statusCode });
                });
                reqH.on('error', () => resolve({ cloudReachable: false, statusCode: 0 }));
                reqH.on('timeout', () => { reqH.destroy(); resolve({ cloudReachable: false, statusCode: 0 }); });
            } catch (_) {
                resolve({ cloudReachable: false, statusCode: 0 });
            }
        });
        return res.json({ ok: true, checkedAt, ...probe });
    });

    // 4. Inyección transparente de <script src="/lamda-cloud-runtime.js"></script> y reescritura /gw/300X/(js|css)/ en respuestas HTML (incluyendo express.static)
    app.use((req, res, next) => {
        const reqPathClean = String(req.path || req.url || '').split('?')[0].toLowerCase();
        const isHeadlessPdfReq = String((req.query && req.query.headless_pdf) || '').trim() === '1'
            || String(req.headers['x-lamda-pdf-render'] || '').trim() === '1';
        const isPrintableViewPath = reqPathClean.endsWith('/imprimir-presupuesto.html')
            || reqPathClean.endsWith('/ver-factura.html')
            || reqPathClean.endsWith('/imprimir-historial.html');
        const htmlInjectOpts = {
            stripRuntimeScript: isHeadlessPdfReq,
            skipRuntimeInjection: isHeadlessPdfReq || isPrintableViewPath
        };
        const rawHostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
        const publicNodosHost = String(process.env.NODOS_PUBLIC_HOST || 'tienda.lamdaser.com').trim().toLowerCase().replace(/:\d+$/, '');
        if (
            reqPathClean.startsWith('/tienda') ||
            reqPathClean.startsWith('/gestor') ||
            reqPathClean.startsWith('/seguimiento') ||
            reqPathClean.startsWith('/checkin-retiro') ||
            reqPathClean.startsWith('/img/nodos') ||
            (rawHostHeader && (rawHostHeader === publicNodosHost || rawHostHeader === 'tienda.lamdaser.com' || rawHostHeader.startsWith('tienda.') || rawHostHeader.includes('.trycloudflare.com')))
        ) {
            return next();
        }
        const isPotentialHtmlGet = req.method === 'GET' && (reqPathClean === '/' || reqPathClean.endsWith('.html'));
        if (isPotentialHtmlGet) {
            delete req.headers['if-none-match'];
            delete req.headers['if-modified-since'];
            delete req.headers['accept-encoding'];
        }

        const originalSend = res.send.bind(res);
        const originalSendFile = res.sendFile.bind(res);
        const originalWrite = res.write.bind(res);
        const originalEnd = res.end.bind(res);
        let htmlChunks = [];
        let bufferingHtmlStream = false;

        res.send = function(body) {
            try {
                const contentType = String(res.getHeader('Content-Type') || '');
                if (typeof body === 'string' && (contentType.includes('text/html') || /^\s*<!DOCTYPE html/i.test(body) || /^\s*<html/i.test(body))) {
                    body = injectScriptTagInHtml(body, servicePort, htmlInjectOpts);
                }
            } catch (_) {}
            return originalSend(body);
        };

        res.sendFile = function(filePath, options, fn) {
            if (typeof filePath === 'string' && filePath.toLowerCase().endsWith('.html') && fs.existsSync(filePath)) {
                try {
                    const rawHtml = fs.readFileSync(filePath, 'utf8');
                    res.setHeader('Content-Type', 'text/html; charset=utf-8');
                    return originalSend(injectScriptTagInHtml(rawHtml, servicePort, htmlInjectOpts));
                } catch (_) {}
            }
            return originalSendFile(filePath, options, fn);
        };

        if (isPotentialHtmlGet) {
            res.write = function(chunk, encoding, cb) {
                const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
                if (ct.includes('text/html') && chunk) {
                    bufferingHtmlStream = true;
                    htmlChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8'));
                    if (typeof cb === 'function') cb();
                    return true;
                }
                return originalWrite(chunk, encoding, cb);
            };

            res.end = function(chunk, encoding, cb) {
                const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
                if ((bufferingHtmlStream || ct.includes('text/html')) && (htmlChunks.length > 0 || chunk)) {
                    try {
                        if (chunk && typeof chunk !== 'function') {
                            htmlChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8'));
                        }
                        const rawStr = Buffer.concat(htmlChunks).toString('utf8');
                        const modifiedStr = injectScriptTagInHtml(rawStr, servicePort, htmlInjectOpts);
                        const outBuf = Buffer.from(modifiedStr, 'utf8');
                        if (!res.headersSent) {
                            res.setHeader('Content-Length', outBuf.length);
                            res.removeHeader('ETag');
                        }
                        return originalEnd(outBuf, typeof encoding === 'function' ? encoding : cb);
                    } catch (_) {}
                }
                return originalEnd(chunk, encoding, cb);
            };
        }

        next();
    });
}

module.exports = {
    attachLamdaCloudRuntime,
    injectScriptTagInHtml
};
