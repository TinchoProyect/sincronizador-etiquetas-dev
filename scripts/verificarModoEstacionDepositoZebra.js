#!/usr/bin/env node
/**
 * Verificación integral en Laboratorio:
 * Switch Determinista "Estación Depósito" + Agente Puente Zebra (:3099) + Instalador Windows.
 *
 * No modifica la base de datos ni instala tareas programadas en la Notebook.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function logStep(msg) {
    console.log(`\n▶ ${msg}`);
}

function logOk(msg) {
    console.log(`  ✅ ${msg}`);
}

function createMockElement(tagName = 'div') {
    const attrs = {};
    const children = [];
    const listeners = {};
    const el = {
        tagName: String(tagName || 'div').toUpperCase(),
        id: '',
        className: '',
        disabled: false,
        style: { cssText: '' },
        children,
        parentElement: null,
        _innerHTML: '',
        _textContent: '',
        get firstChild() { return children[0] || null; },
        get innerHTML() { return el._innerHTML; },
        set innerHTML(val) {
            el._innerHTML = String(val || '');
            // Parsear botones e IDs básicos creados por template HTML para pruebas interactivas
            el.children.length = 0;
            const idRegex = /\bid=["']([^"']+)["']/gi;
            let m;
            while ((m = idRegex.exec(el._innerHTML)) !== null) {
                const child = createMockElement('button');
                child.id = m[1];
                child.parentElement = el;
                el.children.push(child);
            }
        },
        get textContent() { return el._textContent || el._innerHTML; },
        set textContent(val) { el._textContent = String(val || ''); },
        setAttribute(k, v) {
            attrs[k] = String(v);
            if (k === 'id') el.id = String(v);
            if (k === 'class') el.className = String(v);
        },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
        appendChild(child) {
            if (!child) return child;
            if (child.parentElement && child.parentElement !== el) {
                const idx = child.parentElement.children.indexOf(child);
                if (idx >= 0) child.parentElement.children.splice(idx, 1);
            }
            if (!children.includes(child)) children.push(child);
            child.parentElement = el;
            return child;
        },
        insertBefore(newNode, refNode) {
            if (!newNode) return newNode;
            if (newNode.parentElement && newNode.parentElement !== el) {
                const idxOld = newNode.parentElement.children.indexOf(newNode);
                if (idxOld >= 0) newNode.parentElement.children.splice(idxOld, 1);
            }
            const existingIdx = children.indexOf(newNode);
            if (existingIdx >= 0) children.splice(existingIdx, 1);
            const refIdx = refNode ? children.indexOf(refNode) : -1;
            if (refIdx >= 0) children.splice(refIdx, 0, newNode);
            else children.push(newNode);
            newNode.parentElement = el;
            return newNode;
        },
        remove() {
            if (el.parentElement) {
                const idx = el.parentElement.children.indexOf(el);
                if (idx >= 0) el.parentElement.children.splice(idx, 1);
                el.parentElement = null;
            }
        },
        addEventListener(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
        },
        click() {
            if (typeof el.onclick === 'function') el.onclick({ target: el });
            (listeners.click || []).forEach((fn) => fn({ target: el }));
        },
        querySelector(sel) {
            const matches = el.querySelectorAll(sel);
            return matches[0] || null;
        },
        querySelectorAll(sel) {
            const out = [];
            const visit = (node) => {
                for (const c of node.children) {
                    if (matchesSelector(c, sel)) out.push(c);
                    visit(c);
                }
            };
            visit(el);
            return out;
        }
    };
    return el;
}

function matchesSelector(node, sel) {
    if (!node || !sel) return false;
    const s = String(sel).trim();
    if (s.startsWith('#')) return node.id === s.slice(1);
    if (s.startsWith('.')) {
        const cls = s.slice(1);
        return String(node.className || '').split(/\s+/).includes(cls);
    }
    return node.tagName === s.toUpperCase();
}

function findElementBySelector(root, selector) {
    const parts = String(selector || '').trim().split(/\s*>\s*|\s+/);
    if (parts.length === 1) {
        if (parts[0].startsWith('#')) {
            const queue = [root];
            while (queue.length > 0) {
                const cur = queue.shift();
                if (cur.id === parts[0].slice(1)) return cur;
                queue.push(...cur.children);
            }
            return null;
        }
        return root.querySelector(parts[0]);
    }
    // Soporte para selectores anidados usados en findHeaderMountTarget
    if (selector === '.topbar-produccion .topbar-right') {
        const p = root.querySelector('.topbar-produccion');
        return p ? p.querySelector('.topbar-right') : null;
    }
    if (selector === '.prod-topbar .prod-topbar-actions') {
        const p = root.querySelector('.prod-topbar');
        return p ? p.querySelector('.prod-topbar-actions') : null;
    }
    if (selector === '.main-header .header-nav-bar') {
        const p = root.querySelector('.main-header');
        return p ? p.querySelector('.header-nav-bar') : null;
    }
    if (selector === 'header.header .header-right') {
        const p = root.querySelector('.header');
        return p ? p.querySelector('.header-right') : null;
    }
    if (selector === 'header .header-main-bar') {
        const p = root.querySelector('header');
        return p ? p.querySelector('.header-main-bar') : null;
    }
    if (selector === 'body > .header > div > div:last-child') {
        const bodyNode = root.querySelector('body') || root;
        const h = bodyNode.children.find((c) => matchesSelector(c, '.header'));
        if (!h || !h.children[0]) return null;
        const inner = h.children[0];
        return inner.children[inner.children.length - 1] || null;
    }
    return null;
}

function buildRuntimeSandbox({ pathname = '/gw/3002/pages/produccion_personal.html', search = '', fetchImpl, pnaState = 'prompt', headerLayout = 'produccion_personal' } = {}) {
    const storageMap = new Map();
    const sessionMap = new Map();
    const doc = createMockElement('document');
    const head = createMockElement('head');
    const body = createMockElement('body');
    doc.appendChild(head);
    doc.appendChild(body);

    // Construir header específico según el módulo a probar
    if (headerLayout === 'produccion_personal') {
        const h = createMockElement('header');
        h.className = 'topbar-produccion';
        const tr = createMockElement('div');
        tr.className = 'topbar-right';
        h.appendChild(tr);
        body.appendChild(h);
    } else if (headerLayout === 'produccion') {
        const h = createMockElement('header');
        h.className = 'prod-topbar';
        const a = createMockElement('div');
        a.className = 'prod-topbar-actions';
        h.appendChild(a);
        body.appendChild(h);
    } else if (headerLayout === 'pizarra') {
        const h = createMockElement('header');
        h.className = 'main-header';
        const n = createMockElement('nav');
        n.className = 'header-nav-bar';
        h.appendChild(n);
        body.appendChild(h);
    } else if (headerLayout === 'logistica') {
        const h = createMockElement('header');
        h.className = 'header';
        const r = createMockElement('div');
        r.className = 'header-right';
        h.appendChild(r);
        body.appendChild(h);
    } else if (headerLayout === 'presupuestos') {
        const h = createMockElement('header');
        const bar = createMockElement('div');
        bar.className = 'header-main-bar';
        const back = createMockElement('a');
        back.className = 'back-button';
        bar.appendChild(back);
        h.appendChild(bar);
        body.appendChild(h);
    } else if (headerLayout === 'facturacion') {
        const h = createMockElement('div');
        h.className = 'header';
        const row = createMockElement('div');
        const left = createMockElement('div');
        const right = createMockElement('div');
        row.appendChild(left);
        row.appendChild(right);
        h.appendChild(row);
        body.appendChild(h);
    }

    const windowListeners = {};
    const docListeners = {};
    const timers = [];

    const documentObj = {
        readyState: 'complete',
        title: 'LAMDA Test',
        head,
        body,
        hidden: false,
        createElement: (tag) => createMockElement(tag),
        getElementById: (id) => findElementBySelector(doc, `#${id}`),
        querySelector: (sel) => findElementBySelector(doc, sel),
        querySelectorAll: (sel) => doc.querySelectorAll(sel),
        addEventListener: (ev, fn) => {
            if (!docListeners[ev]) docListeners[ev] = [];
            docListeners[ev].push(fn);
        }
    };

    const windowObj = {
        location: {
            hostname: 'logistica.lamdaser.com',
            origin: 'https://logistica.lamdaser.com',
            pathname,
            search,
            port: ''
        },
        outerHeight: 900,
        innerHeight: 800,
        fetch: fetchImpl,
        confirm: () => true,
        addEventListener: (ev, fn) => {
            if (!windowListeners[ev]) windowListeners[ev] = [];
            windowListeners[ev].push(fn);
        },
        dispatchStorageEvent(key, newValue) {
            (windowListeners.storage || []).forEach((fn) => fn({ key, newValue }));
        }
    };

    const localStorageObj = {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => { storageMap.set(String(k), String(v)); },
        removeItem: (k) => { storageMap.delete(String(k)); }
    };
    const sessionStorageObj = {
        getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
        setItem: (k, v) => { sessionMap.set(String(k), String(v)); },
        removeItem: (k) => { sessionMap.delete(String(k)); }
    };

    const ctx = {
        window: windowObj,
        document: documentObj,
        localStorage: localStorageObj,
        sessionStorage: sessionStorageObj,
        fetch: (...args) => windowObj.fetch(...args),
        navigator: {
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0',
            webdriver: false,
            permissions: {
                query: async () => ({ state: pnaState })
            }
        },
        AbortController,
        Headers: typeof Headers !== 'undefined' ? Headers : undefined,
        Request: typeof Request !== 'undefined' ? Request : undefined,
        console,
        setTimeout: (fn, ms) => {
            if (ms <= 50) return setTimeout(fn, ms);
            const id = timers.length + 1;
            timers.push(id);
            return id;
        },
        clearTimeout: () => {},
        setInterval: () => 999,
        clearInterval: () => {}
    };
    windowObj.localStorage = localStorageObj;
    windowObj.sessionStorage = sessionStorageObj;
    windowObj.document = documentObj;
    windowObj.navigator = ctx.navigator;

    return { ctx, windowObj, documentObj, localStorageObj };
}

function loadClientRuntimeScript(simulateLab = false) {
    const prevDb = process.env.DB_NAME;
    const prevLab = process.env.LAMDA_MODO_LABORATORIO;
    if (!simulateLab) {
        process.env.DB_NAME = 'etiquetas';
        process.env.LAMDA_MODO_LABORATORIO = 'false';
    }
    try {
        const { attachLamdaCloudRuntime } = require('../src/shared/lamdaCloudRuntime');
        let handler = null;
        const mockApp = {
            use: () => {},
            get: (route, fn) => {
                if (route === '/lamda-cloud-runtime.js') handler = fn;
            },
            post: () => {},
            all: () => {}
        };
        attachLamdaCloudRuntime(mockApp, 3005);
        assert(typeof handler === 'function', 'No se registró GET /lamda-cloud-runtime.js');
        let bodyOut = '';
        handler(
            {},
            {
                setHeader: () => {},
                send: (txt) => { bodyOut = String(txt || ''); }
            }
        );
        return bodyOut;
    } finally {
        if (prevDb === undefined) delete process.env.DB_NAME; else process.env.DB_NAME = prevDb;
        if (prevLab === undefined) delete process.env.LAMDA_MODO_LABORATORIO; else process.env.LAMDA_MODO_LABORATORIO = prevLab;
    }
}

async function run() {
    // 1. Chequeo de sintaxis de archivos JS
    logStep('1. Validando sintaxis JavaScript (node --check)');
    const jsFiles = [
        'src/shared/lamdaCloudRuntime.js',
        'src/services/zebraPrintBridgeService.js',
        'scripts/lamdaPrintBridgeAgent.js',
        'scripts/lamdaSwitchGuiServer.js'
    ];
    for (const rel of jsFiles) {
        execFileSync(process.execPath, ['--check', path.join(ROOT_DIR, rel)], { stdio: 'pipe' });
        logOk(`Sintaxis OK: ${rel}`);
    }

    // 2. Verificar injectScriptTagInHtml + cache-busters + stripping en headless_pdf
    logStep('2. Validando cache-busters y strip en injectScriptTagInHtml');
    const { injectScriptTagInHtml } = require('../src/shared/lamdaCloudRuntime');
    const htmlUpdated = injectScriptTagInHtml('<head><script src="/lamda-cloud-runtime.js"></script></head>', 3002);
    assert(htmlUpdated.includes('/lamda-cloud-runtime.js?v=20261130_estacion_deposito'), 'Debe actualizar cache-buster de lamda-cloud-runtime.js');
    const htmlStripped = injectScriptTagInHtml(htmlUpdated, 3002, { stripRuntimeScript: true });
    assert(!htmlStripped.includes('lamda-cloud-runtime.js'), 'stripRuntimeScript debe quitar el script en headless_pdf=1');
    logOk('injectScriptTagInHtml agrega ?v=20261130_estacion_deposito y respeta stripRuntimeScript');

    // 3. Pruebas HTTP reales del agente local (:3099 en puerto efímero + ZEBRA_DRY_RUN=true)
    logStep('3. Probando endpoints reales de scripts/lamdaPrintBridgeAgent.js');
    const prevDryRun = process.env.ZEBRA_DRY_RUN;
    process.env.ZEBRA_DRY_RUN = 'true';
    const {
        iniciarServidorPresenciaLoopback,
        verificarEstadoImpresoraWindows,
        escribirLogPuente
    } = require('../scripts/lamdaPrintBridgeAgent');
    const { verificarTokenPresenciaFisicaGalpon } = require('../src/services/zebraPrintBridgeService');

    await verificarEstadoImpresoraWindows('Zebra');
    escribirLogPuente('INFO', 'Prueba automatizada verificarModoEstacionDepositoZebra');

    const { port, server } = await new Promise((resolve) => {
        const srv = iniciarServidorPresenciaLoopback(0, {
            onListening: (activePort) => resolve({ port: activePort, server: srv })
        });
    });

    try {
        const optPresence = await fetch(`http://127.0.0.1:${port}/zebra-local-presence`, {
            method: 'OPTIONS',
            headers: {
                'Origin': 'https://logistica.lamdaser.com',
                'Access-Control-Request-Private-Network': 'true'
            }
        });
        assert.strictEqual(optPresence.status, 204);
        assert.strictEqual(optPresence.headers.get('access-control-allow-private-network'), 'true');
        assert(optPresence.headers.get('access-control-allow-methods').includes('POST'));
        logOk('OPTIONS /zebra-local-presence responde 204 con PNA=true y POST habilitado');

        const getPresence = await fetch(`http://127.0.0.1:${port}/zebra-local-presence`);
        assert.strictEqual(getPresence.status, 200);
        const pJson = await getPresence.json();
        assert.strictEqual(pJson.ok, true);
        assert.strictEqual(pJson.station, 'PCALMACEN_VERIFIED');
        assert('cloudPollerOk' in pJson && 'lastCloudPollAt' in pJson && 'lastCloudError' in pJson && 'printerShareOk' in pJson && 'printerName' in pJson);
        const verif = verificarTokenPresenciaFisicaGalpon(pJson.token, 'PCALMACEN_VERIFIED');
        assert.strictEqual(verif.verified, true, 'El token HMAC generado por :3099 debe ser válido');
        logOk('GET /zebra-local-presence devuelve token HMAC válido y telemetría completa');

        const getStatus = await fetch(`http://127.0.0.1:${port}/status`);
        assert.strictEqual(getStatus.status, 200);
        const sJson = await getStatus.json();
        assert.strictEqual(sJson.printerShareOk, true);
        logOk('GET /status operativo');

        const postImpOk = await fetch(`http://127.0.0.1:${port}/imprimir`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ zpl: '^XA^FO20,20^FDTEST^FS^XZ' })
        });
        assert.strictEqual(postImpOk.status, 200);
        const impJson = await postImpOk.json();
        assert.strictEqual(impJson.ok, true);
        assert.strictEqual(impJson.printed, true);
        logOk('POST /imprimir con ZPL válido responde 200 printed=true');

        const postImpEmpty = await fetch(`http://127.0.0.1:${port}/imprimir`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ zpl: '' })
        });
        assert.strictEqual(postImpEmpty.status, 400);
        logOk('POST /imprimir con ZPL vacío responde 400');

        const logPath = path.join(ROOT_DIR, 'logs', 'zebra-bridge.log');
        assert(fs.existsSync(logPath), 'Debe existir logs/zebra-bridge.log');
        const logContent = fs.readFileSync(logPath, 'utf8');
        assert(logContent.includes('Prueba automatizada verificarModoEstacionDepositoZebra'));
        logOk('Log rotado/acotado en logs/zebra-bridge.log verificado');
    } finally {
        server.close();
        if (prevDryRun === undefined) delete process.env.ZEBRA_DRY_RUN;
        else process.env.ZEBRA_DRY_RUN = prevDryRun;
    }

    // 4. Pruebas de CLIENT_RUNTIME_SCRIPT en vm
    logStep('4. Probando máquina de estados, zócalo y headers en CLIENT_RUNTIME_SCRIPT (vm)');
    const clientCode = loadClientRuntimeScript();

    // 4A. OFF por defecto: cero probes a 127.0.0.1:3099 y envío a cola diferida sin headers físicos
    {
        const calls = [];
        const mockFetch = async (url, init = {}) => {
            calls.push({ url: String(url), headers: init.headers || {}, method: init.method || 'GET' });
            if (String(url).includes('/api/system/env-status')) {
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        isCloudMode: true,
                        isLaboratorio: false,
                        canProbeLocalBridge: true, // Incluso si Cloud sugiere true, OFF no debe sondear
                        zebraQueue: { pendingPrintCount: 0, items: [] }
                    })
                };
            }
            return { ok: true, json: async () => ({ success: true }) };
        };
        const sb = buildRuntimeSandbox({ fetchImpl: mockFetch });
        vm.runInNewContext(clientCode, sb.ctx);
        await new Promise((r) => setTimeout(r, 20));

        const api = sb.windowObj.__LAMDA_ESTACION_DEPOSITO__;
        assert.strictEqual(api.isEnabled(), false, 'Por defecto Estación Depósito debe iniciar OFF');
        assert.strictEqual(calls.some((c) => c.url.includes('3099')), false, 'En OFF jamás debe llamar a 127.0.0.1:3099');

        await sb.windowObj.fetch('/api/produccion/articulos/imprimir-etiqueta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
        const printCall = calls.find((c) => c.url.includes('imprimir-etiqueta'));
        assert(printCall, 'Debe ejecutarse el POST de impresión');
        assert(!printCall.headers['X-Lamda-Physical-Token'], 'En OFF no debe inyectar X-Lamda-Physical-Token');
        const toast = sb.documentObj.getElementById('lamda-zebra-toast');
        assert(toast && toast.textContent.includes('Cola de Impresión del Depósito'), 'En OFF debe avisar envío a Cola del Depósito');
        logOk('Modo OFF: 0 llamadas a :3099, sin headers HMAC, toast diferido');
    }

    // 4B. ON + ready: sondea :3099 aunque canProbeLocalBridge=false, inyecta HMAC y clasifica cola (<6s vs >=6s)
    {
        const calls = [];
        const mockFetch = async (url, init = {}) => {
            calls.push({ url: String(url), headers: init.headers || {}, method: init.method || 'GET' });
            if (String(url).includes('127.0.0.1:3099/zebra-local-presence')) {
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        station: 'PCALMACEN_VERIFIED',
                        token: '12345.abcdef',
                        printerShareOk: true,
                        cloudPollerOk: true,
                        printerName: 'Zebra'
                    })
                };
            }
            if (String(url).includes('/api/system/env-status')) {
                return {
                    ok: true,
                    json: async () => ({
                        ok: true,
                        isCloudMode: true,
                        isLaboratorio: false,
                        canProbeLocalBridge: false,
                        zebraQueue: { pendingPrintCount: 0, items: [] }
                    })
                };
            }
            return { ok: true, json: async () => ({ success: true }) };
        };
        const sb = buildRuntimeSandbox({ fetchImpl: mockFetch });
        sb.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        vm.runInNewContext(clientCode, sb.ctx);
        await new Promise((r) => setTimeout(r, 30));

        const api = sb.windowObj.__LAMDA_ESTACION_DEPOSITO__;
        assert.strictEqual(api.isEnabled(), true);
        assert.strictEqual(api.getState().status, 'ready');
        assert(calls.some((c) => c.url.includes('127.0.0.1:3099/zebra-local-presence')), 'En ON debe sondear :3099 sin depender de canProbeLocalBridge');

        await sb.windowObj.fetch('/api/produccion/articulos/imprimir-etiqueta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
        const printCall = calls.find((c) => c.url.includes('imprimir-etiqueta'));
        assert.strictEqual(printCall.headers['X-Lamda-Physical-Station'], 'PCALMACEN_VERIFIED');
        assert.strictEqual(printCall.headers['X-Lamda-Physical-Token'], '12345.abcdef');

        // Clasificación de cola: <6s oculto vs >=6s estancado
        const now = Date.now();
        const freshClass = api.classifyQueue({
            items: [{ id: 1, estado: 'LIBERADA_PARA_IMPRIMIR', updated_at: new Date(now - 2000).toISOString() }]
        }, now);
        assert.strictEqual(freshClass.releasedFresh.length, 1);
        assert.strictEqual(freshClass.visibleItems.length, 0);

        const stalledClass = api.classifyQueue({
            items: [
                { id: 2, estado: 'LIBERADA_PARA_IMPRIMIR', updated_at: new Date(now - 8500).toISOString() },
                { id: 3, estado: 'PENDIENTE_CONFIRMACION_GALPON', created_at: new Date(now - 5000).toISOString() }
            ]
        }, now);
        assert.strictEqual(stalledClass.releasedStalled.length, 1);
        assert.strictEqual(stalledClass.pendingConfirmation.length, 1);

        // Verificar DOM real del zócalo estancado >6s + botón 1-clic Vaciar cola en Zebra (N)
        const nowDom = Date.now();
        const sbDomQueue = buildRuntimeSandbox({
            fetchImpl: async (url) => {
                if (String(url).includes('127.0.0.1:3099/zebra-local-presence')) {
                    return { ok: true, json: async () => ({ ok: true, station: 'PCALMACEN_VERIFIED', token: '123.abc', printerShareOk: true, cloudPollerOk: true }) };
                }
                if (String(url).includes('/api/system/env-status')) {
                    return {
                        ok: true,
                        json: async () => ({
                            ok: true,
                            isCloudMode: true,
                            isLaboratorio: false,
                            zebraQueue: {
                                pendingPrintCount: 2,
                                items: [
                                    { id: 10, estado: 'LIBERADA_PARA_IMPRIMIR', updated_at: new Date(nowDom - 9000).toISOString(), descripcion: 'Nuez x 2kg' },
                                    { id: 11, estado: 'PENDIENTE_CONFIRMACION_GALPON', created_at: new Date(nowDom - 3000).toISOString(), descripcion: 'Saldo Ingrediente' }
                                ]
                            }
                        })
                    };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }
        });
        sbDomQueue.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        vm.runInNewContext(clientCode, sbDomQueue.ctx);
        await new Promise((r) => setTimeout(r, 35));
        const zBanner = sbDomQueue.documentObj.getElementById('lamda-zebra-queue-banner');
        const btnDiag = sbDomQueue.documentObj.getElementById('lamda-btn-zebra-diag');
        const widget = sbDomQueue.documentObj.getElementById('lamda-estacion-deposito-widget');
        const btnFlush = sbDomQueue.documentObj.getElementById('lamda-estacion-flush-btn');
        assert(zBanner && zBanner.innerHTML.includes('Agente Zebra sin retirar'), 'Debe mostrar alerta en zócalo para trabajos liberados >6s');
        assert(btnDiag, 'Debe mostrar botón Diagnóstico Puente en zócalo estancado');
        assert(btnFlush && widget && widget.innerHTML.includes('Vaciar cola en Zebra (1)'), 'Debe mostrar botón 1-clic Vaciar cola en Zebra (1)');

        // Evento storage desde otra pestaña apaga el modo en vivo
        sb.localStorageObj.setItem('lamda_estacion_deposito_enabled', '0');
        sb.windowObj.dispatchStorageEvent('lamda_estacion_deposito_enabled', '0');
        assert.strictEqual(api.isEnabled(), false);
        assert.strictEqual(api.getState().status, 'off');
        logOk('Modo ON ready: latido independiente, headers HMAC, clasificación <6s vs >=6s y sync storage entre pestañas');
    }

    // 4C. Degraded / Offline (PNA, printer_offline, cloud_poller_error, timeout, unreachable) + modal diferido
    {
        let probeOutcome = 'pna';
        const calls = [];
        const mockFetch = async (url, init = {}) => {
            calls.push({ url: String(url), headers: init.headers || {}, method: init.method || 'GET' });
            if (String(url).includes('127.0.0.1:3099/zebra-local-presence')) {
                if (probeOutcome === 'printer_offline') {
                    return { ok: true, json: async () => ({ ok: true, station: 'PCALMACEN_VERIFIED', token: '1.a', printerShareOk: false, printerStatusText: 'OFFLINE', printerName: 'Zebra' }) };
                }
                if (probeOutcome === 'cloud_401') {
                    return { ok: true, json: async () => ({ ok: true, station: 'PCALMACEN_VERIFIED', token: '1.a', printerShareOk: true, cloudPollerOk: false, lastCloudError: 'HTTP 401' }) };
                }
                if (probeOutcome === 'timeout') {
                    const err = new Error('Aborted');
                    err.name = 'AbortError';
                    throw err;
                }
                throw new Error('Failed to fetch');
            }
            if (String(url).includes('/api/system/env-status')) {
                return { ok: true, json: async () => ({ ok: true, isCloudMode: true, isLaboratorio: false, zebraQueue: { pendingPrintCount: 0, items: [] } }) };
            }
            return { ok: true, json: async () => ({ success: true }) };
        };

        const sbPna = buildRuntimeSandbox({ fetchImpl: mockFetch, pnaState: 'denied' });
        sbPna.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        vm.runInNewContext(clientCode, sbPna.ctx);
        await new Promise((r) => setTimeout(r, 30));
        assert.strictEqual(sbPna.windowObj.__LAMDA_ESTACION_DEPOSITO__.getState().reason, 'pna_blocked');

        probeOutcome = 'printer_offline';
        await sbPna.windowObj.__LAMDA_ESTACION_DEPOSITO__.probe(true);
        assert.strictEqual(sbPna.windowObj.__LAMDA_ESTACION_DEPOSITO__.getState().reason, 'printer_offline');

        probeOutcome = 'cloud_401';
        await sbPna.windowObj.__LAMDA_ESTACION_DEPOSITO__.probe(true);
        assert.strictEqual(sbPna.windowObj.__LAMDA_ESTACION_DEPOSITO__.getState().reason, 'cloud_poller_error');

        // En sandbox con PNA='prompt', timeout e unreachable deben clasificarse correctamente
        const sbOff = buildRuntimeSandbox({ fetchImpl: mockFetch, pnaState: 'prompt' });
        sbOff.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        probeOutcome = 'timeout';
        vm.runInNewContext(clientCode, sbOff.ctx);
        await new Promise((r) => setTimeout(r, 30));
        assert.strictEqual(sbOff.windowObj.__LAMDA_ESTACION_DEPOSITO__.getState().reason, 'timeout');

        probeOutcome = 'unreachable';
        await sbOff.windowObj.__LAMDA_ESTACION_DEPOSITO__.probe(true);
        assert.strictEqual(sbOff.windowObj.__LAMDA_ESTACION_DEPOSITO__.getState().reason, 'bridge_unreachable');

        const printPromise = sbOff.windowObj.fetch('/api/produccion/articulos/imprimir-etiqueta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        });
        await new Promise((r) => setTimeout(r, 25));
        const btnDefer = sbOff.documentObj.getElementById('lamda-diag-defer');
        assert(btnDefer, 'Debe abrirse el modal diagnóstico con botón Enviar igual a Cola Diferida');
        btnDefer.click();
        await printPromise;
        const deferredCall = calls.filter((c) => c.url.includes('imprimir-etiqueta')).pop();
        assert(deferredCall && !deferredCall.headers['X-Lamda-Physical-Token'], 'La opción diferida debe enviar sin token físico');
        logOk('Estados PNA / printer_offline / cloud_401 / timeout / bridge_unreachable y modal diferido verificados');
    }

    // 4D. Montaje en los 6 headers operativos y ocultamiento en headless_pdf / rutas móviles / públicas
    {
        const layouts = ['produccion_personal', 'produccion', 'pizarra', 'logistica', 'presupuestos', 'facturacion'];
        for (const layout of layouts) {
            const sb = buildRuntimeSandbox({
                headerLayout: layout,
                fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, zebraQueue: { items: [] } }) })
            });
            vm.runInNewContext(clientCode, sb.ctx);
            await new Promise((r) => setTimeout(r, 15));
            const widget = sb.documentObj.getElementById('lamda-estacion-deposito-widget');
            assert(widget, `Debe montarse #lamda-estacion-deposito-widget en header ${layout}`);
            assert(!widget.className.includes('is-floating'), `En ${layout} debe montarse inline en header, no flotante`);
        }

        const sbHeadless = buildRuntimeSandbox({
            search: '?headless_pdf=1',
            fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) })
        });
        sbHeadless.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        vm.runInNewContext(clientCode, sbHeadless.ctx);
        assert.strictEqual(sbHeadless.windowObj.__LAMDA_ESTACION_DEPOSITO__.isEnabled(), false);
        assert.strictEqual(sbHeadless.documentObj.getElementById('lamda-estacion-deposito-widget'), null);

        const sbTienda = buildRuntimeSandbox({
            pathname: '/tienda/paraiso',
            fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true }) })
        });
        sbTienda.localStorageObj.setItem('lamda_estacion_deposito_enabled', '1');
        vm.runInNewContext(clientCode, sbTienda.ctx);
        assert.strictEqual(sbTienda.windowObj.__LAMDA_ESTACION_DEPOSITO__.isEnabled(), false);
        assert.strictEqual(sbTienda.documentObj.getElementById('lamda-estacion-deposito-widget'), null);
        logOk('Montaje inline en 6 headers + ocultamiento en headless_pdf=1 y vistas públicas/móviles OK');
    }

    // 5. Validación PowerShell AST y -Estado (sin instalar tarea en Notebook)
    logStep('5. Validando sintaxis PowerShell AST y modo solo-lectura -Estado');
    const psInstaller = path.join(ROOT_DIR, 'scripts', 'instalarPuenteZebraInicioWindows.ps1');
    const vbsWrapper = path.join(ROOT_DIR, 'scripts', 'iniciarPuenteZebraOculto.vbs');
    assert(fs.existsSync(psInstaller), 'Falta scripts/instalarPuenteZebraInicioWindows.ps1');
    assert(fs.existsSync(vbsWrapper), 'Falta scripts/iniciarPuenteZebraOculto.vbs');

    const astScript = `$errors = $null; [System.Management.Automation.Language.Parser]::ParseFile('${psInstaller.replace(/'/g, "''")}', [ref]$null, [ref]$errors) | Out-Null; if ($errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }`;
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', astScript], { stdio: 'pipe' });
    logOk('AST PowerShell de instalarPuenteZebraInicioWindows.ps1: 0 errores');

    const estadoOut = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psInstaller, '-Estado'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    assert(estadoOut.includes('NO INSTALADA'), 'En la Notebook de desarrollo la tarea NO debe quedar instalada');
    logOk('Modo -Estado ejecutado OK (Tarea NO INSTALADA en Notebook confirmado)');

    console.log('\n🎉 TODAS LAS VERIFICACIONES PASARON CON ÉXITO.');
    process.exit(0);
}

run().catch((err) => {
    console.error('\n❌ FALLO EN VERIFICACIÓN:', err);
    process.exit(1);
});
