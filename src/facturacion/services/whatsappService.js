/**
 * Servicio de Integración de WhatsApp (Módulo Facturación)
 * Utiliza whatsapp-web.js para levantar un cliente headless de WhatsApp Web y enviar PDFs.
 */

const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const crmWhatsappDb = require('../../services/crmWhatsappDbService');
const whatsappAudioTranscriber = require('../../services/whatsappAudioTranscriberService');
const { firmarJwtSesion, obtenerUrlNubeTitular } = require('../../shared/lamdaCloudAuthGuard');
const { pool: poolFacturacion } = require('../config/database');
const whatsappPermisosService = require('../../shared/whatsappPermisosService');

const _audiosEnTranscripcion = new Set();
const _audiosYaTranscritos = new Set();

// Asegurar tablas CRM y bloqueos automáticos al cargar el servicio
crmWhatsappDb.asegurarTablasCrmWhatsapp().catch(() => {});
whatsappPermisosService.asegurarTablaBloqueosAutomaticos(poolFacturacion).catch(() => {});


function esModoLaboratorioWa() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    // Blindaje doble obligatorio: si la base es 'etiquetas' (Producción), jamás activar modo laboratorio/redirección.
    // Solo se activa cuando AMBAS condiciones se cumplen: DB_NAME === 'etiquetas_pruebas' Y LAMDA_MODO_LABORATORIO === 'true'.
    if (dbName === 'etiquetas') return false;
    return dbName === 'etiquetas_pruebas' && (flagLab === 'true' || flagLab === '1');
}

function esModoEspejoWa() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName === 'etiquetas') return false;
    const flagEspejo = String(process.env.WHATSAPP_MODO_ESPEJO || '').trim().toLowerCase();
    return flagEspejo === 'true' || flagEspejo === '1';
}

function esModoPruebaNubeWa() {
    return false;
}

function obtenerNumeroRedireccionSeguraWa() {
    const raw = String(process.env.SAFE_REDIRECT_WHATSAPP_TO || '5492216615746').replace(/[^0-9]/g, '').trim();
    return raw || '5492216615746';
}

function esNumeroPropioPruebaWa(telefonoOChatId) {
    const digits = String(telefonoOChatId || '').split('@')[0].replace(/[^0-9]/g, '');
    const safeDigits = obtenerNumeroRedireccionSeguraWa();
    if (!digits || !safeDigits) return false;
    return digits === safeDigits || digits.endsWith(safeDigits.slice(-10));
}

function aplicarRedireccionSeguraWhatsApp(listaNumeros, textoMensaje, tipoEnvio = 'MENSAJE') {
    if (!esModoLaboratorioWa() && !esModoPruebaNubeWa()) {
        return { listaFinal: listaNumeros, textoFinal: textoMensaje, redirigido: false };
    }
    const destinoSeguro = obtenerNumeroRedireccionSeguraWa();
    const originalesStr = (listaNumeros || []).map(n => '+' + n).join(', ');
    const prefijo =
        `🧪 *[PRUEBA LABORATORIO LAMDA — REDIRECCIÓN SEGURA]*\n` +
        `📌 *Tipo:* ${tipoEnvio}\n` +
        `🔒 *Destinatario(s) original(es) bloqueado(s):* ${originalesStr || 'N/A'}\n` +
        `───────────────────\n`;
    console.log(`🧪 [WHATSAPP-SAFE-REDIRECT] Redirigiendo ${tipoEnvio} de [${originalesStr}] -> [+${destinoSeguro}]`);
    return {
        listaFinal: [destinoSeguro],
        textoFinal: prefijo + (textoMensaje || ''),
        redirigido: true,
        originales: listaNumeros
    };
}

function interceptarEnvioEnModoSeguro(numeros, tipoEnvio, detalle = '') {
    if (!esModoLaboratorioWa() && !esModoEspejoWa()) return null;
    // Si hubiera una sesión Chromium real conectada en Laboratorio, permitir que continúe hacia aplicarRedireccionSeguraWhatsApp()
    if (esModoLaboratorioWa() && client && client.pupPage && connectionStatus === 'CONECTADO') {
        return null;
    }
    const destinoSeguro = obtenerNumeroRedireccionSeguraWa();
    const modo = esModoLaboratorioWa() ? 'MODO_LABORATORIO (etiquetas_pruebas + LAMDA_MODO_LABORATORIO=true)' : 'WHATSAPP_MODO_ESPEJO';
    const lista = String(numeros || '')
        .split(',')
        .map(n => n.replace(/[^0-9]/g, '').trim())
        .filter(Boolean);
    console.log(`🧪 [WHATSAPP-LAB-SIM] Envío de ${tipoEnvio} simulado localmente sin error (${modo} — sin ocupar cupo QR). Habría enviado ${detalle || tipoEnvio} redirigido a [+${destinoSeguro}], bloqueando destinatarios originales: [${lista.join(', ')}]`);
    return lista.map(numero => ({
        numero,
        redirectedTo: destinoSeguro,
        success: true,
        simulated: true,
        blockedByGuard: modo,
        message: `Simulado en Modo Laboratorio: se habría enviado ${tipoEnvio} (${detalle || 'sin detalle'}) redirigido a +${destinoSeguro} (destinatario original +${numero} protegido).`
    }));
}

let client = null;
let qrCodeDataUrl = null;
let connectionStatus = 'DESCONECTADO'; // 'DESCONECTADO', 'ESPERANDO_QR', 'CONECTADO', 'CONECTANDO'
let disconnectedSinceMs = Date.now();
let connectionStep = 0;
let connectionStepText = '';
let lastError = null;
let initializeTimeout = null;
let _reciclandoMotorPromise = null;
let _fallosContextoConsecutivos = 0;
let _reintentosArranqueConsecutivos = 0;
let _timerReintentoArranque = null;
let _timerSyncInicialCrm = null;

/**
 * Guardia anti-tormenta para eventos `authenticated` y `ready` repetidos de whatsapp-web.js
 * (WAWebSocketModel.Socket `change:hasSynced` vuelve a emitir ambos tras conectar).
 */
function crearGuardiaCicloReady({ cooldownMs = 5 * 60 * 1000 } = {}) {
    let sesionInicializada = false;
    let ultimoSyncCrmAutoAt = 0;

    return {
        debeIgnorarAuthenticated(statusActual) {
            return statusActual === 'CONECTADO' || sesionInicializada === true;
        },
        registrarReady(ahoraMs = Date.now()) {
            if (sesionInicializada === true) {
                return { primeraVez: false, ejecutarSyncAuto: false };
            }
            sesionInicializada = true;
            const ejecutarSyncAuto = (ultimoSyncCrmAutoAt === 0) || ((ahoraMs - ultimoSyncCrmAutoAt) >= cooldownMs);
            return { primeraVez: true, ejecutarSyncAuto };
        },
        marcarSyncAutoEjecutado(ahoraMs = Date.now()) {
            ultimoSyncCrmAutoAt = ahoraMs;
        },
        resetearSesion() {
            sesionInicializada = false;
        },
        obtenerEstadoGuardia() {
            return { sesionInicializada, ultimoSyncCrmAutoAt, cooldownMs };
        }
    };
}

/**
 * Cola FIFO estrictamente serial (concurrencia = 1) para todos los envíos salientes por Chromium/Puppeteer.
 */
function crearColaEnviosFifo() {
    let chain = Promise.resolve();
    let activos = 0;
    let enEspera = 0;

    return {
        encolar(etiqueta, taskFn) {
            enEspera += 1;
            const run = async () => {
                enEspera = Math.max(0, enEspera - 1);
                activos += 1;
                try {
                    return await taskFn();
                } finally {
                    activos = Math.max(0, activos - 1);
                }
            };
            const next = chain.then(run, run);
            chain = next.catch(() => {});
            return next;
        },
        tieneEnviosActivos() {
            return activos > 0 || enEspera > 0;
        },
        obtenerMetricas() {
            return { activos, enEspera };
        }
    };
}

const guardiaReady = crearGuardiaCicloReady({ cooldownMs: 5 * 60 * 1000 });
const colaEnviosWa = crearColaEnviosFifo();

/**
 * Detecta errores fatales de contexto/frame desprendido en Puppeteer/Chromium
 * (ej: cuando WhatsApp Web recarga internamente su iframe o service worker tras días activo
 * sin disparar el evento 'disconnected').
 */
function esErrorContextoPuppeteerRoto(err) {
    const msg = String((err && err.message) || err || '');
    return /detached Frame|Execution context was destroyed|Target closed|Session closed|Protocol error|Cannot find context with specified id|Most likely the page has been closed|Browser has been closed/i.test(msg);
}

/**
 * Espera hasta timeoutMs a que el motor pase de CONECTANDO a CONECTADO
 */
function esperarConexionLista(timeoutMs = 45000) {
    if (connectionStatus === 'CONECTADO') return Promise.resolve(true);
    return new Promise((resolve) => {
        const inicio = Date.now();
        const timer = setInterval(() => {
            if (connectionStatus === 'CONECTADO') {
                clearInterval(timer);
                return resolve(true);
            }
            if (connectionStatus === 'DESCONECTADO' || connectionStatus === 'ESPERANDO_QR') {
                if (Date.now() - inicio > 5000) {
                    clearInterval(timer);
                    return resolve(false);
                }
            }
            if (Date.now() - inicio >= timeoutMs) {
                clearInterval(timer);
                return resolve(connectionStatus === 'CONECTADO');
            }
        }, 500);
    });
}

/**
 * Auto-repara en caliente el navegador headless de WhatsApp Web SIN borrar LocalAuth (no pide QR nuevamente).
 */
async function reciclarMotorSinPerderSesion(motivo = 'Contexto Puppeteer inválido', timeoutWaitMs = 45000) {
    if (esModoLaboratorioWa()) return true;
    if (_reciclandoMotorPromise) {
        console.log(`⏳ [WHATSAPP-SELF-HEAL] Ya hay un reciclado en curso. Aguardando reconexión (${motivo})...`);
        return _reciclandoMotorPromise;
    }

    _reciclandoMotorPromise = (async () => {
        try {
            console.warn(`♻️ [WHATSAPP-SELF-HEAL] Reciclando navegador interno de WhatsApp sin borrar sesión QR. Motivo: ${motivo}`);
            if (monitorNoLeidosInterval) {
                clearInterval(monitorNoLeidosInterval);
                monitorNoLeidosInterval = null;
            }
            connectionStatus = 'CONECTANDO';
            connectionStep = 1;
            connectionStepText = 'Auto-reparando sesión interna de WhatsApp Web (sin requerir QR)...';
            lastError = null;

            await shutdown();
            await killZombieChrome();
            await inicializarWhatsApp(false, true);

            const ok = await esperarConexionLista(timeoutWaitMs);
            if (ok) {
                console.log('✅ [WHATSAPP-SELF-HEAL] Motor de WhatsApp reconectado y operativo automáticamente.');
            } else {
                console.warn(`⚠️ [WHATSAPP-SELF-HEAL] El reciclado aún no alcanzó estado CONECTADO tras ${timeoutWaitMs}ms (estado actual: ${connectionStatus}).`);
            }
            return ok;
        } catch (errHeal) {
            console.error('❌ [WHATSAPP-SELF-HEAL] Error durante auto-reparación de WhatsApp:', errHeal.message);
            return false;
        } finally {
            _reciclandoMotorPromise = null;
        }
    })();

    return _reciclandoMotorPromise;
}

/**
 * Garantiza que si el motor está en plena reconexión suave (CONECTANDO), los envíos esperen
 * automáticamente a que termine en lugar de fallar de inmediato.
 */
async function asegurarMotorConectadoParaEnvio() {
    if (connectionStatus === 'CONECTADO') return;
    if (connectionStatus === 'CONECTANDO' || _reciclandoMotorPromise) {
        console.log('⏳ [WHATSAPP-SERVICE] Envío en espera mientras finaliza la reconexión interna de WhatsApp...');
        await esperarConexionLista(45000);
    }
    if (connectionStatus !== 'CONECTADO') {
        throw new Error('El servicio de WhatsApp no está conectado. Por favor, vincule o reinicie el motor desde el panel de WhatsApp.');
    }
}

/**
 * Limpiar lockfiles residuales físicos y symlinks huérfanos en disco de Chromium (Windows y Linux)
 */
const limpiarLockFiles = (sessionPath) => {
    try {
        if (!fs.existsSync(sessionPath)) return;
        const dirsToClean = [sessionPath, path.join(sessionPath, 'Default')];
        const lockFiles = ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'Singleton Socket'];

        dirsToClean.forEach(dirPath => {
            if (!fs.existsSync(dirPath)) return;
            lockFiles.forEach(file => {
                const filePath = path.join(dirPath, file);
                try {
                    // En Linux SingletonLock/SingletonCookie/SingletonSocket son symlinks rotos (fs.existsSync da false),
                    // por eso usamos lstatSync para detectarlos sin seguir el destino del symlink.
                    const lstat = fs.lstatSync(filePath);
                    if (lstat) {
                        console.log(`🧹 [WHATSAPP-SERVICE] Eliminando lockfile/symlink residual: ${file}`);
                        fs.rmSync(filePath, { force: true });
                    }
                } catch (e) {
                    if (e && e.code !== 'ENOENT') {
                        console.warn(`⚠️ [WHATSAPP-SERVICE] No se pudo eliminar lockfile ${file}:`, e.message);
                    }
                }
            });

            try {
                const entries = fs.readdirSync(dirPath);
                entries.forEach(file => {
                    if (file.toLowerCase().includes('lock') || file.startsWith('Singleton')) {
                        const filePath = path.join(dirPath, file);
                        try {
                            const lstat = fs.lstatSync(filePath);
                            if (lstat.isFile() || lstat.isSymbolicLink()) {
                                console.log(`🧹 [WHATSAPP-SERVICE] Eliminando residuo de lock encontrado: ${file}`);
                                fs.rmSync(filePath, { force: true });
                            }
                        } catch (_) {}
                    }
                });
            } catch (_) {}
        });
    } catch (err) {
        console.error('⚠️ [WHATSAPP-SERVICE] Error en limpieza de lockfiles:', err.message);
    }
};

/**
 * Forzar el cierre de cualquier proceso de Chrome/Chromium huérfano que retenga los candados
 * sobre el directorio de sesión session-lamda-billing (Windows y Linux/Cloud).
 */
const killZombieChrome = () => {
    return new Promise((resolve) => {
        console.log('🧹 [WHATSAPP-SERVICE] Buscando procesos de Chrome/Chromium huérfanos con candados de sesión...');

        if (process.platform !== 'win32') {
            const linuxCmd = `pkill -9 -f "[s]ession-lamda-billing" 2>/dev/null || true`;
            exec(linuxCmd, () => {
                setTimeout(() => {
                    console.log('✅ [WHATSAPP-SERVICE] Limpieza de procesos zombies de Chromium (Linux) completada.');
                    resolve();
                }, 450);
            });
            return;
        }
        
        // Buscamos procesos chrome.exe o chromium.exe que contengan 'session-lamda-billing' en su línea de comandos de lanzamiento
        const cmd = `powershell -Command "Get-CimInstance Win32_Process -Filter \\"Name = 'chrome.exe' OR Name = 'chromium.exe'\\" | Where-Object CommandLine -like '*session-lamda-billing*' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`;
        
        exec(cmd, (err, stdout, stderr) => {
            if (err) {
                console.warn('⚠️ [WHATSAPP-SERVICE] No se pudieron limpiar procesos de Chrome huérfanos:', err.message);
            } else {
                console.log('✅ [WHATSAPP-SERVICE] Limpieza de procesos zombies de Chrome completada con éxito.');
            }
            resolve();
        });
    });
};

/**
 * Inicializar cliente de WhatsApp
 */
async function inicializarWhatsApp(force = false, isFallback = false) {
    if (esModoLaboratorioWa() && !force) {
        console.log('🔒 [WHATSAPP-SERVICE] MODO LABORATORIO ACTIVO (DB=etiquetas_pruebas + LAMDA_MODO_LABORATORIO=true): Sin Chromium local (no consume cupo QR ni desloguea Producción). Envíos salientes reales redirigidos exclusivamente a +' + obtenerNumeroRedireccionSeguraWa() + '.');
        await killZombieChrome();
        connectionStatus = 'CONECTADO';
        disconnectedSinceMs = null;
        connectionStep = 4;
        connectionStepText = 'Modo Laboratorio (Envío Real Protegido → 221 661 5746)';
        return { success: true, status: 'CONECTADO', simulated: false, message: 'Modo Laboratorio (Envío Real Protegido → 221 661 5746)' };
    }
    if (connectionStatus === 'CONECTANDO' || connectionStatus === 'CONECTADO' || connectionStatus === 'ESPERANDO_QR') {
        if (!force && !isFallback) {
            console.log(`🔌 [WHATSAPP-SERVICE] El servicio ya está en estado ${connectionStatus}. Omitiendo inicialización.`);
            return { success: true, status: connectionStatus, message: 'Servicio ya activo o en proceso.' };
        }
        console.log('🔌 [WHATSAPP-SERVICE] Forzando reinicio de servicio...');
        await shutdown();
    }

    if (_timerReintentoArranque) {
        clearTimeout(_timerReintentoArranque);
        _timerReintentoArranque = null;
    }
    if (_timerSyncInicialCrm) {
        clearTimeout(_timerSyncInicialCrm);
        _timerSyncInicialCrm = null;
    }
    guardiaReady.resetearSesion();
    if (!isFallback) {
        _reintentosArranqueConsecutivos = 0;
    }

    console.log(`🔌 [WHATSAPP-SERVICE] Iniciando servicio de WhatsApp (isFallback: ${isFallback})...`);
    connectionStatus = 'CONECTANDO';
    connectionStep = 1;
    connectionStepText = '[Paso 1/4] Iniciando entorno del navegador interno...';
    qrCodeDataUrl = null;
    lastError = null;

    // 🧹 Matar instancias huérfanas de Chrome para evitar bloqueos en el sistema de archivos
    await killZombieChrome();

    const clearInitTimeout = () => {
        if (initializeTimeout) {
            clearTimeout(initializeTimeout);
            initializeTimeout = null;
        }
    };

    try {
        // Asegurar que exista la carpeta de auth
        const authPath = path.join(__dirname, '../.wwebjs_auth');
        if (!fs.existsSync(authPath)) {
            fs.mkdirSync(authPath, { recursive: true });
        }

        const sessionPath = path.join(authPath, 'session-lamda-billing');

        if (force) {
            console.log('🧹 [WHATSAPP-SERVICE] Forzando limpieza de sesión en disco por reinicio manual...');
            try {
                if (fs.existsSync(sessionPath)) {
                    fs.rmSync(sessionPath, { recursive: true, force: true });
                }
            } catch (e) {
                console.warn('⚠️ [WHATSAPP-SERVICE] No se pudo limpiar la sesión en disco:', e.message);
            }
        }

        // Determinar si una sesión previa existe para inicializar
        const sessionExistsAfterForce = fs.existsSync(sessionPath);

        // Limpiar lockfiles residuales si existen
        limpiarLockFiles(sessionPath);

        // Blindaje Linux Headless (Google Cloud): neutralizar DBUS_SESSION_BUS_ADDRESS heredado de sesiones SSH
        // efímeras tras `pm2 restart --update-env` (evita aborto fatal libdbus `pending != NULL` al cerrar SSH).
        let puppeteerEnv = process.env;
        if (process.platform !== 'win32') {
            process.env.DBUS_SESSION_BUS_ADDRESS = '/dev/null';
            process.env.NO_AT_BRIDGE = '1';
            delete process.env.XDG_RUNTIME_DIR;
            puppeteerEnv = {
                ...process.env,
                DBUS_SESSION_BUS_ADDRESS: '/dev/null',
                NO_AT_BRIDGE: '1'
            };
            delete puppeteerEnv.XDG_RUNTIME_DIR;
        }

        client = new Client({
            authStrategy: new LocalAuth({
                clientId: 'lamda-billing',
                dataPath: authPath
            }),
            userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
            webVersionCache: {
                type: 'local'
            },
            puppeteer: {
                headless: true,
                protocolTimeout: 120000,
                env: puppeteerEnv,
                args: [
                    '--no-sandbox',
                    '--disable-setuid-sandbox',
                    '--disable-dev-shm-usage',
                    '--disable-accelerated-2d-canvas',
                    '--no-first-run',
                    '--no-default-browser-check',
                    '--no-zygote',
                    '--disable-gpu',
                    '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36',
                    '--disable-extensions',
                    '--disable-background-networking',
                    '--disable-default-apps',
                    '--disable-notifications',
                    '--password-store=basic',
                    '--use-mock-keychain',
                    '--disable-sync',
                    '--disable-translate',
                    '--hide-scrollbars',
                    '--metrics-recording-only',
                    '--mute-audio',
                    '--safebrowsing-disable-auto-update'
                ]
            }
        });

        // Configurar Event Listeners
        client.on('qr', async (qr) => {
            console.log('📱 [WHATSAPP-SERVICE] Nuevo código QR recibido. Generando Data URL...');
            clearInitTimeout();
            connectionStatus = 'ESPERANDO_QR';
            if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
            connectionStep = 4;
            connectionStepText = '[Paso 4/4] ¡Listo! Renderizando QR en pantalla.';
            try {
                qrCodeDataUrl = await qrcode.toDataURL(qr);
            } catch (err) {
                console.error('❌ [WHATSAPP-SERVICE] Error generando QR Data URL:', err.message);
            }
        });

        client.on('ready', () => {
            clearInitTimeout();
            _reintentosArranqueConsecutivos = 0;
            connectionStatus = 'CONECTADO';
            disconnectedSinceMs = null;
            connectionStep = 4;
            connectionStepText = '¡Listo! Dispositivo conectado.';
            qrCodeDataUrl = null;

            const { primeraVez, ejecutarSyncAuto } = guardiaReady.registrarReady();
            if (!primeraVez) {
                return;
            }

            console.log('✅ [WHATSAPP-SERVICE] Cliente de WhatsApp Web listo y conectado.');

            if (esModoEspejoWa() || esModoLaboratorioWa() || esModoPruebaNubeWa()) {
                console.log("🔒 [WHATSAPP-GUARD] Modo Espejo/Laboratorio activo: se omite sincronización CRM en segundo plano para evitar colisiones.");
                return;
            }

            // Sincronizar en segundo plano los chats recientes con clientes Búnker al conectar (respetando cooldown 5 min)
            if (ejecutarSyncAuto) {
                if (_timerSyncInicialCrm) clearTimeout(_timerSyncInicialCrm);
                _timerSyncInicialCrm = setTimeout(() => {
                    _timerSyncInicialCrm = null;
                    if (colaEnviosWa.tieneEnviosActivos()) {
                        console.log('⏳ [WHATSAPP-SERVICE] Sync inicial CRM diferido por envío saliente en curso.');
                        return;
                    }
                    guardiaReady.marcarSyncAutoEjecutado();
                    sincronizarChatsRecientes({ maxChats: 45, mensajesPorChat: 30 }).catch(err => {
                        console.warn('⚠️ [WHATSAPP-SERVICE] Error en sincronización inicial CRM:', err.message);
                    });
                }, 4000);
            }

            // Sincronización periódica ligera de estado "No Leído / Visto" (unreadCount) desde el teléfono
            if (!monitorNoLeidosInterval) {
                iniciarMonitorNoLeidos();
            }
        });

        // 💬 Escucha bidireccional en tiempo real (Mensajes entrantes de clientes + salientes desde tu celular o sistema)
        client.on('message_create', async (msg) => {
            try {
                if (!msg) return;
                let chatId = msg.fromMe ? msg.to : msg.from;
                if (!chatId || chatId.endsWith('@g.us') || chatId.includes('broadcast') || chatId.endsWith('@newsletter')) {
                    return;
                }

                let pushnameWa = !msg.fromMe ? (msg._data?.notifyName || msg._data?.pushname || null) : null;
                let rawLidChatId = null;

                // Si WhatsApp entrega un JID @lid (Linked Identity), resolver su número telefónico @c.us real desde múltiples fuentes
                if (chatId.endsWith('@lid') && client && client.pupPage) {
                    try {
                        const resolved = await client.pupPage.evaluate(async (lid) => {
                            try {
                                const esSoloTel = (s) => !s || !/[a-záéíóúñ]/i.test(String(s));
                                const elegirNombre = (...cands) => {
                                    for (const x of cands) {
                                        if (x && !esSoloTel(x)) return String(x).trim();
                                    }
                                    for (const x of cands) {
                                        if (x && String(x).trim()) return String(x).trim();
                                    }
                                    return null;
                                };
                                const extraerPnDeObj = (pnObj) => {
                                    if (!pnObj) return null;
                                    if (typeof pnObj === 'string') {
                                        if (pnObj.endsWith('@c.us')) return pnObj;
                                        const dig = pnObj.replace(/\D/g, '');
                                        return dig.length >= 10 ? `${dig}@c.us` : null;
                                    }
                                    if (pnObj._serialized && String(pnObj._serialized).endsWith('@c.us')) {
                                        return String(pnObj._serialized);
                                    }
                                    if (pnObj.user) {
                                        const dig = String(pnObj.user).replace(/\D/g, '');
                                        return dig.length >= 10 ? `${dig}@c.us` : null;
                                    }
                                    return null;
                                };
                                const ChatCollection = window.require('WAWebChatCollection')?.ChatCollection;
                                const chat = ChatCollection?.get ? ChatCollection.get(lid) : null;
                                let pn = extraerPnDeObj(chat?.contact?.phoneNumber) || extraerPnDeObj(chat?.contact?.__x_phoneNumber);
                                if (!pn) {
                                    try {
                                        const apiContact = window.require('WAWebApiContact');
                                        if (apiContact && typeof apiContact.getPhoneNumber === 'function' && chat?.id) {
                                            pn = extraerPnDeObj(await apiContact.getPhoneNumber(chat.id));
                                        }
                                    } catch (_) {}
                                }
                                if (!pn) {
                                    try {
                                        const lidMig = window.require('WAWebLidMigrationUtils');
                                        if (lidMig && typeof lidMig.toPn === 'function') {
                                            pn = extraerPnDeObj(lidMig.toPn(chat?.id || lid));
                                        }
                                    } catch (_) {}
                                }
                                if (!pn) {
                                    try {
                                        const contactCol = window.require('WAWebContactCollection')?.ContactCollection;
                                        const ct = contactCol?.get ? contactCol.get(lid) : null;
                                        pn = extraerPnDeObj(ct?.phoneNumber) || extraerPnDeObj(ct?.__x_phoneNumber);
                                    } catch (_) {}
                                }
                                const name = chat
                                    ? elegirNombre(chat.name, chat.contact?.name, chat.contact?.pushname, chat.contact?.verifiedName, chat.formattedTitle)
                                    : null;
                                if (pn) {
                                    return { phone: pn, name };
                                }
                                if (name) {
                                    return { phone: null, name };
                                }
                            } catch (e) {}
                            return null;
                        }, chatId);
                        if (resolved && resolved.phone && resolved.phone !== chatId) {
                            rawLidChatId = chatId;
                            chatId = resolved.phone;
                        }
                        if (resolved && !pushnameWa && resolved.name) {
                            pushnameWa = resolved.name;
                        }
                    } catch (eLid) {}
                }

                // 🛡️ PROTECCIÓN DE MENSAJES ENTRANTES EN LABORATORIO / PRUEBA PARALELA DE NUBE:
                // En Modo Laboratorio o Prueba Nube se ignoran por completo los mensajes y audios entrantes
                // de clientes reales (!msg.fromMe), evitando transcripciones duplicadas o interferencia con Producción.
                if ((esModoLaboratorioWa() || esModoPruebaNubeWa() || esModoEspejoWa()) && !msg.fromMe && !esNumeroPropioPruebaWa(chatId)) {
                    return;
                }

                const timestampMs = msg.timestamp ? msg.timestamp * 1000 : Date.now();
                const rawBody = (msg.type === 'chat' ? msg.body : (msg._data?.caption || msg.body || '')) || '';
                // Ignorar eventos de protocolo WhatsApp (call_log, notification_template, e2e_notification, revoked, etc.)
                if (crmWhatsappDb.esTipoMensajeProtocoloIgnorado(msg.type, rawBody)) {
                    return;
                }
                const cuerpo = String(rawBody).startsWith('/9j/') ? (msg._data?.caption || '') : rawBody;
                const cleanMsgId = msg.id?.id || (msg.id?._serialized ? String(msg.id._serialized).split('_').pop() : null);

                const resRegMsg = await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId: cleanMsgId,
                    chatId,
                    telefono: chatId,
                    rawLidChatId,
                    fromMe: Boolean(msg.fromMe),
                    cuerpo,
                    tipoMensaje: msg.type || 'chat',
                    mediaFilename: msg._data?.filename || null,
                    mediaMimetype: msg._data?.mimetype || null,
                    ack: typeof msg.ack === 'number' ? msg.ack : 1,
                    pushnameWa,
                    origenEnvio: msg.fromMe ? 'celular_o_sistema' : 'cliente',
                    timestampMs
                });

                // 🎙️ Transcribir en segundo plano:
                //   a) Audios ENTRANTES (!msg.fromMe) de chats comerciales activos (CLIENTE_BUNKER, PROSPECTO, PROSPECTO_NODO).
                //   b) Audios SALIENTES cortos (msg.fromMe, <= 35s) SOLO en chats comerciales activos para detectar promesas de retomar
                //      (jamás transcribe audios en chats PERSONAL/OCULTO, SILENCIADO_PIZARRA ni PROVEEDOR).
                const directPathAudio = msg._data?.directPath || msg.directPath || null;
                const mediaKeyAudio = msg._data?.mediaKey || msg.mediaKey || null;
                const duracionAudioSeg = Number(msg.duration || msg._data?.duration || 0);
                const esAudioMsg = (msg.type === 'ptt' || msg.type === 'audio') && cleanMsgId && directPathAudio && mediaKeyAudio;
                if (esAudioMsg && resRegMsg) {
                    const esChatComercialActivoAudio = crmWhatsappDb.esChatComercialActivoParaPostergar(
                        resRegMsg.categoria_contacto,
                        resRegMsg.modo_privacidad
                    );
                    const esEntranteComercial = !msg.fromMe && esChatComercialActivoAudio;
                    const esSalienteCorto = Boolean(msg.fromMe)
                        && esChatComercialActivoAudio
                        && (duracionAudioSeg === 0 || duracionAudioSeg <= 35);
                    if (esEntranteComercial || esSalienteCorto) {
                        enfilelarTranscripcionAudioWa({
                            msgId: cleanMsgId,
                            chatId,
                            directPath: directPathAudio,
                            mediaKey: mediaKeyAudio
                        });
                    }
                }
            } catch (errMsg) {
                console.warn('⚠️ [WHATSAPP-SERVICE] Error procesando message_create para CRM:', errMsg.message);
            }
        });

        // ✓✓ Escucha de confirmación de entrega y lectura (Tilde simple, doble tilde, doble tilde azul)
        client.on('message_ack', async (msg, ack) => {
            try {
                if (!msg || !msg.id?._serialized) return;
                const chatId = msg.fromMe ? msg.to : msg.from;
                await crmWhatsappDb.actualizarAckMensaje(msg.id._serialized, chatId, ack);
            } catch (errAck) {
                console.warn('⚠️ [WHATSAPP-SERVICE] Error procesando message_ack para CRM:', errAck.message);
            }
        });

        // 👍🏼 Escucha bidireccional de reacciones nativas (propia desde el celular o del cliente)
        client.on('message_reaction', async (reaction) => {
            try {
                const parentKey = reaction?.msgId || {};
                const serializedParent = String(parentKey._serialized || '').trim();
                const shortId = String(parentKey.id || serializedParent.split('_').pop() || '').trim();
                const remoteChatId = String(parentKey.remote || '').trim();
                if (!shortId || remoteChatId.endsWith('@g.us') || remoteChatId.includes('broadcast') || remoteChatId.endsWith('@newsletter')) {
                    return;
                }
                const fromMe = Boolean(reaction?.id?.fromMe);
                const emoji = String(reaction?.reaction || '').trim();
                const resDb = await crmWhatsappDb.registrarReaccionMensajeWhatsapp({
                    msgId: shortId,
                    chatId: remoteChatId || null,
                    emoji,
                    fromMe,
                    aplicarCierrePendiente: true
                });
                if (resDb?.pendiente_cerrado && client && remoteChatId) {
                    client.sendSeen(remoteChatId).catch(() => {});
                }
            } catch (errReact) {
                console.warn('⚠️ [WHATSAPP-SERVICE] Error procesando message_reaction para CRM:', errReact.message);
            }
        });

        client.on('authenticated', () => {
            if (guardiaReady.debeIgnorarAuthenticated(connectionStatus)) {
                return;
            }
            console.log('🔒 [WHATSAPP-SERVICE] Cliente autenticado.');
            clearInitTimeout();
            connectionStatus = 'CONECTANDO';
            connectionStep = 4;
            connectionStepText = 'Autenticado. Sincronizando chats y preparando sesión...';
            qrCodeDataUrl = null;
        });

        client.on('auth_failure', async (msg) => {
            console.error('❌ [WHATSAPP-SERVICE] Fallo de autenticación:', msg);
            clearInitTimeout();
            guardiaReady.resetearSesion();
            connectionStatus = 'DESCONECTADO';
            if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
            connectionStep = 0;
            connectionStepText = `Fallo de autenticación: ${msg}`;
            lastError = msg;
            qrCodeDataUrl = null;
            await shutdown();
        });

        client.on('disconnected', async (reason) => {
            console.log('❌ [WHATSAPP-SERVICE] El dispositivo se desconectó:', reason);
            clearInitTimeout();
            guardiaReady.resetearSesion();
            connectionStatus = 'DESCONECTADO';
            if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
            connectionStep = 0;
            connectionStepText = 'Dispositivo desconectado.';
            qrCodeDataUrl = null;
            
            await shutdown();

            // Re-inicializar después de 10 segundos ante caída
            setTimeout(() => {
                if (connectionStatus === 'DESCONECTADO') {
                    console.log('🔄 [WHATSAPP-SERVICE] Intentando reconexión automática...');
                    inicializarWhatsApp(false);
                }
            }, 10000);
        });

        // Configurar el timeout de inicialización (120s si existía sesión previa, 60s si es limpia)
        const initTimeoutMs = sessionExistsAfterForce ? 120000 : 60000;
        initializeTimeout = setTimeout(async () => {
            if (connectionStatus === 'CONECTANDO') {
                console.error(`❌ [WHATSAPP-SERVICE] Tiempo de espera de inicialización agotado (${initTimeoutMs / 1000}s).`);
                
                if (sessionExistsAfterForce && !isFallback) {
                    console.log('🔄 [WHATSAPP-SERVICE] Detectada lentitud al restaurar la sesión previa. Reintentando iniciar conexión...');
                    connectionStatus = 'DESCONECTADO'; // Forzar reseteo de estado para re-inicializar
                    if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
                    connectionStepText = 'Tiempo de espera agotado. Reintentando conectar...';
                    await shutdown();
                    
                    inicializarWhatsApp(false, true);
                } else {
                    connectionStatus = 'DESCONECTADO';
                    if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
                    connectionStep = 0;
                    connectionStepText = `Error: Tiempo de espera agotado (${initTimeoutMs / 1000}s).`;
                    lastError = `Tiempo de espera de inicialización agotado (${initTimeoutMs / 1000}s). Por favor reintente la conexión.`;
                    await shutdown();
                }
            }
        }, initTimeoutMs);

        connectionStep = 2;
        connectionStepText = '[Paso 2/4] Conectando con los servidores de WhatsApp Web...';
        console.log('📱 [WHATSAPP-SERVICE] ' + connectionStepText);

        // Timer para Paso 3 (espera de QR)
        setTimeout(() => {
            if (connectionStatus === 'CONECTANDO' && connectionStep === 2) {
                connectionStep = 3;
                connectionStepText = '[Paso 3/4] Esperando generación de código QR de sincronización...';
                console.log('📱 [WHATSAPP-SERVICE] ' + connectionStepText);
            }
        }, 5000);

        client.initialize().catch(async err => {
            const msgErr = (err && err.message) ? err.message : String(err);
            console.error('❌ [WHATSAPP-SERVICE] Error en initialize():', msgErr);
            clearInitTimeout();
            connectionStatus = 'DESCONECTADO';
            if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
            connectionStep = 0;
            connectionStepText = `Error al inicializar: ${msgErr}`;
            lastError = msgErr;
            await shutdown();

            // Auto-recuperación ante fallos transitorios de lanzamiento de Chromium en reinicios masivos (sin borrar sesión QR)
            const maxReintentos = 3;
            const esFalloLanzamiento = /Failed to launch the browser process|dbus|SingletonLock|Protocol error|Target closed|ECONNREFUSED/i.test(msgErr);
            if (!esModoLaboratorioWa() && (sessionExistsAfterForce || esFalloLanzamiento) && _reintentosArranqueConsecutivos < maxReintentos) {
                _reintentosArranqueConsecutivos += 1;
                const esperaMs = _reintentosArranqueConsecutivos === 1 ? 8000 : (_reintentosArranqueConsecutivos === 2 ? 18000 : 35000);
                console.warn(`♻️ [WHATSAPP-AUTO-RETRY] Reintentando levantar navegador de WhatsApp (${_reintentosArranqueConsecutivos}/${maxReintentos}) en ${esperaMs / 1000}s conservando sesión vinculada...`);
                connectionStepText = `Reintentando iniciar motor automáticamente (${_reintentosArranqueConsecutivos}/${maxReintentos})...`;
                _timerReintentoArranque = setTimeout(() => {
                    _timerReintentoArranque = null;
                    if (connectionStatus === 'DESCONECTADO') {
                        inicializarWhatsApp(false, true).catch(() => {});
                    }
                }, esperaMs);
            }
        });

    } catch (error) {
        console.error('❌ [WHATSAPP-SERVICE] Error inicializando WhatsApp:', error.message);
        clearInitTimeout();
        connectionStatus = 'DESCONECTADO';
        if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
        connectionStep = 0;
        connectionStepText = `Error: ${error.message}`;
        lastError = error.message;
    }
}

/**
 * Obtener estado de la conexión y QR activo
 */
const obtenerEstado = () => {
    const offlineSec = connectionStatus === 'CONECTADO'
        ? 0
        : (disconnectedSinceMs ? Math.max(0, Math.floor((Date.now() - disconnectedSinceMs) / 1000)) : 0);
    return {
        status: connectionStatus,
        qr: qrCodeDataUrl,
        step: connectionStep,
        stepText: connectionStepText,
        error: lastError,
        disconnected_since: (connectionStatus !== 'CONECTADO' && disconnectedSinceMs) ? new Date(disconnectedSinceMs).toISOString() : null,
        offline_seconds: offlineSec
    };
};

/**
 * Desconectar sesión activa y borrar credenciales locales
 */
const cerrarSesion = async () => {
    console.log('🔌 [WHATSAPP-SERVICE] Solicitando cierre de sesión...');
    
    // Apagar cliente primero
    await shutdown();

    // 🧹 Matar procesos zombies remanentes para liberar el candado sobre el disco
    await killZombieChrome();

    // Borrar físicamente el directorio de sesión para forzar una limpieza completa
    const authPath = path.join(__dirname, '../.wwebjs_auth');
    const sessionPath = path.join(authPath, 'session-lamda-billing');
    try {
        if (fs.existsSync(sessionPath)) {
            console.log('🧹 [WHATSAPP-SERVICE] Borrando sesión en disco:', sessionPath);
            fs.rmSync(sessionPath, { recursive: true, force: true });
        }
    } catch (e) {
        console.error('❌ [WHATSAPP-SERVICE] No se pudo borrar el directorio de sesión:', e.message);
    }

    connectionStatus = 'DESCONECTADO';
    if (disconnectedSinceMs === null) disconnectedSinceMs = Date.now();
    qrCodeDataUrl = null;
    connectionStep = 0;
    connectionStepText = 'Sesión cerrada y limpiada.';

    return { success: true, message: 'Sesión cerrada y limpiada con éxito.' };
};

/**
 * Sanitizar número telefónico argentino y resolver JID canónico de WhatsApp
 */
async function resolverChatId(numero, permitirAutoHeal = true) {
    let sanitizado = String(numero).replace(/[^0-9]/g, '').trim();
    if (sanitizado.length === 10) {
        sanitizado = '549' + sanitizado;
    } else if (sanitizado.length === 11 && sanitizado.startsWith('15')) {
        sanitizado = '549' + sanitizado.substring(2);
    } else if (sanitizado.length === 11 && sanitizado.startsWith('0')) {
        sanitizado = '549' + sanitizado.substring(1);
    } else if (sanitizado.length === 11 && !sanitizado.startsWith('54')) {
        sanitizado = '54' + sanitizado;
    } else if (sanitizado.length === 12 && sanitizado.startsWith('9')) {
        sanitizado = '54' + sanitizado;
    }

    let targetChatId = `${sanitizado}@c.us`;
    let numberExists = true;
    try {
        if (client) {
            const numberDetails = await client.getNumberId(sanitizado);
            if (numberDetails && numberDetails._serialized) {
                targetChatId = numberDetails._serialized;
            } else if (numberDetails === null) {
                numberExists = false;
            }
        }
    } catch (idErr) {
        console.warn(`⚠️ [WHATSAPP-SERVICE] Error getNumberId para ${sanitizado}:`, idErr.message);
        if (permitirAutoHeal && esErrorContextoPuppeteerRoto(idErr)) {
            const reconectado = await reciclarMotorSinPerderSesion(`getNumberId(${sanitizado}): ${idErr.message}`);
            if (reconectado) {
                return resolverChatId(numero, false);
            }
        }
    }
    if (!numberExists) {
        throw new Error(`El número +${sanitizado} no tiene una cuenta de WhatsApp activa (verificá si es un teléfono fijo o si el contacto cambió de número).`);
    }
    return { sanitizado, targetChatId, canonicalChatId: `${sanitizado}@c.us` };
}

/**
 * Envío resiliente en WhatsApp Web (WWebJS) con auto-curación ante frame desprendido,
 * reintento automático sin sendSeen y fallback al JID canónico @c.us.
 */
async function enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, content, options = {}, permitirAutoHeal = true) {
    try {
        return await client.sendMessage(targetChatId, content, options);
    } catch (err1) {
        if (permitirAutoHeal && esErrorContextoPuppeteerRoto(err1)) {
            const reconectado = await reciclarMotorSinPerderSesion(`sendMessage(${targetChatId}): ${err1.message}`);
            if (reconectado) {
                return await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, content, options, false);
            }
        }
        console.warn(`⚠️ [WHATSAPP-SERVICE] Primer intento de sendMessage a ${targetChatId} falló (${err1.message}). Reintentando con sendSeen: false...`);
        const optsNoSeen = { ...options, sendSeen: false };
        try {
            return await client.sendMessage(targetChatId, content, optsNoSeen);
        } catch (err2) {
            if (permitirAutoHeal && esErrorContextoPuppeteerRoto(err2)) {
                const reconectado = await reciclarMotorSinPerderSesion(`sendMessage retry(${targetChatId}): ${err2.message}`);
                if (reconectado) {
                    return await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, content, optsNoSeen, false);
                }
            }
            if (canonicalChatId && canonicalChatId !== targetChatId) {
                console.warn(`⚠️ [WHATSAPP-SERVICE] Fallback de sendMessage hacia canonicalChatId ${canonicalChatId}...`);
                return await client.sendMessage(canonicalChatId, content, optsNoSeen);
            }
            throw err2;
        }
    }
}

/**
 * Enviar Factura PDF a una lista de números telefónicos
 * 
 * @param {number|string} facturaId - ID de la factura
 * @param {Buffer} pdfBuffer - Buffer del PDF generado
 * @param {string} numeros - Números telefónicos separados por comas
 * @param {string} [nroComprobante] - Número de comprobante formateado (ej: "0032-00000005")
 * @returns {Promise<Array>} Resultados del envío por cada número
 */
/**
 * Aplica la guardia central de Opt-Out (`public.whatsapp_bloqueos_automaticos`) ANTES
 * de cualquier redirección de Laboratorio, simulación o cola Puppeteer.
 */
async function validarYFiltrarDestinatariosOptOut(numeros, opciones = {}) {
    if (!numeros || !String(numeros).trim()) {
        throw new Error('No se especificaron números telefónicos de destino.');
    }
    const listaNumeros = String(numeros).split(',')
        .map(n => n.replace(/[^0-9]/g, '').trim())
        .filter(n => n.length > 0);
    if (listaNumeros.length === 0) {
        throw new Error('Ninguno de los números telefónicos provistos es válido.');
    }
    const { permitidos, bloqueados } = await whatsappPermisosService.filtrarDestinatariosWhatsapp(
        listaNumeros,
        opciones,
        poolFacturacion
    );
    if (bloqueados.length > 0) {
        console.warn(`🔇 [WHATSAPP-OPT-OUT] Bloqueado(s) ${bloqueados.length} destino(s) marcado(s) como "No enviar automáticos": ${bloqueados.map(b => `+${b.numero}`).join(', ')}`);
    }
    return {
        listaPermitidos: permitidos,
        numerosPermitidosStr: permitidos.join(', '),
        bloqueados
    };
}

const enviarFacturaPdf = async (facturaId, pdfBuffer, numeros, nroComprobante = '', mensajeTextoCustom = null, adjuntosExtra = [], opciones = {}) => {
    const whatsappMensajesService = require('../../shared/whatsappMensajesService');
    const extrasValidos = Array.isArray(adjuntosExtra)
        ? adjuntosExtra.filter(a => a && Buffer.isBuffer(a.buffer) && a.filename)
        : [];
    const filenameOverride = (opciones && opciones.filenameOverride) ? String(opciones.filenameOverride).trim() : '';

    const { listaPermitidos, numerosPermitidosStr, bloqueados } = await validarYFiltrarDestinatariosOptOut(numeros, {
        permitirManualCrm: false,
        origenEnvio: 'factura_pdf'
    });
    if (listaPermitidos.length === 0) {
        return bloqueados.map(item => ({
            ...item,
            adjuntos_extra: extrasValidos.map(a => a.filename)
        }));
    }

    const detalleSim = extrasValidos.length > 0
        ? `Factura #${nroComprobante || facturaId} + ${extrasValidos.map(a => a.filename).join(', ')}`
        : (filenameOverride ? `${filenameOverride} (#${nroComprobante || facturaId})` : `Factura #${nroComprobante || facturaId}`);
    const simRes = interceptarEnvioEnModoSeguro(numerosPermitidosStr, "FACTURA_PDF", detalleSim);
    if (simRes) {
        return [
            ...simRes.map(item => ({
                ...item,
                adjuntos_extra: extrasValidos.map(a => a.filename)
            })),
            ...bloqueados
        ];
    }

    const listaNumeros = listaPermitidos;

    return colaEnviosWa.encolar(`FACTURA_PDF:${facturaId}`, async () => {
        await asegurarMotorConectadoParaEnvio();

        console.log(`📱 [WHATSAPP-SERVICE] Enviando PDF de Factura ID ${facturaId} (+${extrasValidos.length} anexo(s)) a ${listaNumeros.length} destinatarios.`);

        // Obtener datos de la factura para personalizar mensaje
        let pto_vta = 32;
        let tipo_cbte = 6;
        try {
            const { pool } = require('../config/database');
            const resFactura = await pool.query('SELECT pto_vta, tipo_cbte FROM factura_facturas WHERE id = $1', [facturaId]);
            if (resFactura.rows.length > 0) {
                pto_vta = resFactura.rows[0].pto_vta;
                tipo_cbte = resFactura.rows[0].tipo_cbte;
            }
        } catch (err) {
            console.warn('⚠️ [WHATSAPP-SERVICE] No se pudo obtener datos de factura:', err.message);
        }

        const isNC = [3, 8, 13].includes(parseInt(tipo_cbte));
        const label = pto_vta === 90 ? (isNC ? 'nota_credito_entrega' : 'presupuesto_aprobado') : (isNC ? 'nota_credito' : 'factura');
        const filename = filenameOverride || `${label}-${nroComprobante || facturaId}.pdf`;
        const media = new MessageMedia('application/pdf', pdfBuffer.toString('base64'), filename);

        let mensajeTexto = mensajeTextoCustom;
        if (!mensajeTexto) {
            const tipoCompLabel = whatsappMensajesService.resolverTipoComprobanteLabel({ pto_vta, tipo_cbte });
            mensajeTexto = whatsappMensajesService.construirMensajeFactura({
                tipoComp: tipoCompLabel,
                nroComprobante: nroComprobante || String(facturaId)
            });
        }

        const redirFactura = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, `FACTURA PDF (${filename})`);
        const listaEnvioFactura = redirFactura.listaFinal;
        mensajeTexto = redirFactura.textoFinal;

        const resultados = [];

        for (let numero of listaEnvioFactura) {
            try {
                const { sanitizado, targetChatId, canonicalChatId } = await resolverChatId(numero);
                console.log(`📱 [WHATSAPP-SERVICE] Enviando mensaje con adjunto a: ${targetChatId}`);

                // Enviar mensaje con adjunto y texto como caption
                const sentMsg = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, media, { caption: mensajeTexto, sendMediaAsDocument: true });
                const msgId = sentMsg?.id?.id || sentMsg?.id?._serialized || null;
                
                await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId,
                    chatId: canonicalChatId || `${sanitizado}@c.us`,
                    telefono: sanitizado,
                    fromMe: true,
                    cuerpo: `📄 [${filename}] ${mensajeTexto || ''}`.trim(),
                    tipoMensaje: 'document',
                    mediaFilename: filename,
                    mediaMimetype: 'application/pdf',
                    ack: 1,
                    origenEnvio: 'lamda_factura'
                }).catch(() => {});

                // Adjuntos extra (ej: Trazabilidad y Estado del Servicio de Financiación)
                for (const adj of extrasValidos) {
                    const extraMedia = new MessageMedia('application/pdf', adj.buffer.toString('base64'), adj.filename);
                    const rawCap = adj.caption || `📄 *${adj.filename}*`;
                    const extraCap = redirFactura.redirigido
                        ? aplicarRedireccionSeguraWhatsApp(listaNumeros, rawCap, `ANEXO PDF (${adj.filename})`).textoFinal
                        : rawCap;
                    const sentExtra = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, extraMedia, {
                        caption: extraCap,
                        sendMediaAsDocument: true
                    });
                    const extraMsgId = sentExtra?.id?.id || sentExtra?.id?._serialized || null;
                    await crmWhatsappDb.registrarMensajeWhatsapp({
                        msgId: extraMsgId,
                        chatId: canonicalChatId || `${sanitizado}@c.us`,
                        telefono: sanitizado,
                        fromMe: true,
                        cuerpo: `📄 [${adj.filename}] ${extraCap || ''}`.trim(),
                        tipoMensaje: 'document',
                        mediaFilename: adj.filename,
                        mediaMimetype: 'application/pdf',
                        ack: 1,
                        origenEnvio: 'lamda_factura'
                    }).catch(() => {});
                }

                console.log(`✅ [WHATSAPP-SERVICE] Enviado con éxito a: ${sanitizado}`);
                resultados.push({
                    numero: sanitizado,
                    success: true,
                    msgId,
                    adjuntos_extra: extrasValidos.map(a => a.filename)
                });
            } catch (err) {
                console.error(`❌ [WHATSAPP-SERVICE] Error enviando a ${numero}:`, err.message);
                resultados.push({ numero, success: false, error: err.message });
            }
        }

        return [...resultados, ...bloqueados];
    });
};

/**
 * Enviar un documento PDF genérico a una lista de números telefónicos
 * 
 * @param {Buffer} pdfBuffer - Buffer del PDF
 * @param {string} numeros - Números telefónicos separados por comas
 * @param {string} filename - Nombre del archivo PDF (ej: "reporte.pdf")
 * @param {string} [mensajeTexto] - Mensaje a adjuntar
 * @returns {Promise<Array>} Resultados del envío por cada número
 */
const enviarDocumentoPdf = async (pdfBuffer, numeros, filename, mensajeTexto = 'Te enviamos el documento solicitado. Saludos.') => {
    const { listaPermitidos, numerosPermitidosStr, bloqueados } = await validarYFiltrarDestinatariosOptOut(numeros, {
        permitirManualCrm: false,
        origenEnvio: 'documento_pdf'
    });
    if (listaPermitidos.length === 0) {
        return bloqueados;
    }
    const listaNumeros = listaPermitidos;

    if (esModoLaboratorioWa() && !esModoEspejoWa() && (!client || !client.pupPage)) {
        try {
            const TELEFONO_PRUEBA_EXCLUSIVO = '5492216615746';
            const redirLab = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, `DOCUMENTO PDF (${filename})`);
            const destinoUnico = String(redirLab.listaFinal?.[0] || '').replace(/[^0-9]/g, '');
            if (redirLab.listaFinal.length === 1 && destinoUnico === TELEFONO_PRUEBA_EXCLUSIVO) {
                const cloudUrl = `${obtenerUrlNubeTitular()}/gw/3004/facturacion/whatsapp/enviar-documento`;
                const jwtToken = firmarJwtSesion({ id: 1, usuario: 'laboratorio-safe-redirect', rol_id: 1 });
                console.log(`🚀 [WHATSAPP-LAB-REAL] Despachando PDF "${filename}" redirigido exclusivamente a +${TELEFONO_PRUEBA_EXCLUSIVO} vía sesión activa LAMDA (${cloudUrl})...`);
                const relayRes = await fetch(cloudUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${jwtToken}`,
                        'Cookie': `lamda_cloud_jwt=${jwtToken}`
                    },
                    body: JSON.stringify({
                        destinatarios: TELEFONO_PRUEBA_EXCLUSIVO,
                        pdfBase64: pdfBuffer.toString('base64'),
                        filename,
                        mensajeTexto: redirLab.textoFinal
                    })
                });
                const relayJson = await relayRes.json().catch(() => ({}));
                if (relayRes.ok && relayJson.success) {
                    await crmWhatsappDb.registrarMensajeWhatsapp({
                        msgId: `lab_pdf_${Date.now()}`,
                        chatId: `${TELEFONO_PRUEBA_EXCLUSIVO}@c.us`,
                        telefono: TELEFONO_PRUEBA_EXCLUSIVO,
                        fromMe: true,
                        cuerpo: `📄 [${filename}] ${redirLab.textoFinal || ''}`.trim(),
                        tipoMensaje: 'document',
                        mediaFilename: filename,
                        mediaMimetype: 'application/pdf',
                        ack: 1,
                        origenEnvio: 'lamda_laboratorio_real'
                    }).catch(() => {});
                    return [
                        ...listaNumeros.map(orig => ({
                            numero: TELEFONO_PRUEBA_EXCLUSIVO,
                            original: orig,
                            redirectedTo: TELEFONO_PRUEBA_EXCLUSIVO,
                            success: true,
                            simulated: false,
                            realDelivery: true
                        })),
                        ...bloqueados
                    ];
                }
            }
        } catch (errRelayPdf) {
            console.warn('⚠️ [WHATSAPP-LAB-REAL] Fallback a simulación local de PDF en Laboratorio:', errRelayPdf.message);
        }
    }

    const simRes = interceptarEnvioEnModoSeguro(numerosPermitidosStr, "DOCUMENTO_PDF", filename);
    if (simRes) return [...simRes, ...bloqueados];

    return colaEnviosWa.encolar(`DOCUMENTO_PDF:${filename}`, async () => {
        await asegurarMotorConectadoParaEnvio();

        console.log(`📱 [WHATSAPP-SERVICE] Enviando PDF genérico "${filename}" a ${listaNumeros.length} destinatarios.`);

        const media = new MessageMedia('application/pdf', pdfBuffer.toString('base64'), filename);
        const redirDoc = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, `DOCUMENTO PDF (${filename})`);
        const listaEnvioDoc = redirDoc.listaFinal;
        const captionDoc = redirDoc.textoFinal;

        const resultados = [];

        for (let numero of listaEnvioDoc) {
            try {
                const { sanitizado, targetChatId, canonicalChatId } = await resolverChatId(numero);
                console.log(`📱 [WHATSAPP-SERVICE] Enviando documento con adjunto a: ${targetChatId}`);

                const sentMsg = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, media, { caption: captionDoc, sendMediaAsDocument: true });
                const msgId = sentMsg?.id?.id || sentMsg?.id?._serialized || null;
                
                await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId,
                    chatId: canonicalChatId || `${sanitizado}@c.us`,
                    telefono: sanitizado,
                    fromMe: true,
                    cuerpo: `📄 [${filename}] ${captionDoc || ''}`.trim(),
                    tipoMensaje: 'document',
                    mediaFilename: filename,
                    mediaMimetype: 'application/pdf',
                    ack: 1,
                    origenEnvio: 'lamda_documento'
                }).catch(() => {});

                console.log(`✅ [WHATSAPP-SERVICE] Enviado con éxito a: ${sanitizado}`);
                resultados.push({ numero: sanitizado, success: true, msgId });
            } catch (err) {
                console.error(`❌ [WHATSAPP-SERVICE] Error enviando a ${numero}:`, err.message);
                resultados.push({ numero, success: false, error: err.message });
            }
        }

        return [...resultados, ...bloqueados];
    });
};

/**
 * Enviar un mensaje de texto plano a una lista de números telefónicos
 * 
 * @param {string} numeros - Números telefónicos separados por comas
 * @param {string} mensajeTexto - Mensaje a enviar
 * @param {Object} [opciones] - { permitirManualCrm: boolean, origenEnvio: string }
 * @returns {Promise<Array>} Resultados del envío por cada número
 */
const enviarMensajeTexto = async (numeros, mensajeTexto, opciones = {}) => {
    if (!mensajeTexto || !mensajeTexto.trim()) {
        throw new Error('El mensaje de texto no puede estar vacío.');
    }

    const { listaPermitidos, numerosPermitidosStr, bloqueados } = await validarYFiltrarDestinatariosOptOut(numeros, {
        permitirManualCrm: Boolean(opciones?.permitirManualCrm && opciones?.origenEnvio === 'crm_chat_manual'),
        origenEnvio: opciones?.origenEnvio || 'mensaje_texto'
    });
    if (listaPermitidos.length === 0) {
        return bloqueados;
    }
    const listaNumeros = listaPermitidos;

    // En Modo Laboratorio: Redirección estricta al celular de prueba (5492216615746) y despacho real
    // a través de la sesión activa de WhatsApp de LAMDA sin levantar Chromium local ni consumir QR.
    if (esModoLaboratorioWa() && !esModoEspejoWa() && (!client || !client.pupPage)) {
        const TELEFONO_PRUEBA_EXCLUSIVO = '5492216615746';
        const redirLab = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, 'MENSAJE DE TEXTO / LABORATORIO');
        const destinoUnico = String(redirLab.listaFinal?.[0] || '').replace(/[^0-9]/g, '');
        if (redirLab.listaFinal.length !== 1 || destinoUnico !== TELEFONO_PRUEBA_EXCLUSIVO) {
            throw new Error(`BLOQUEO DE SEGURIDAD LABORATORIO: En Modo Laboratorio solo se permite enviar a ${TELEFONO_PRUEBA_EXCLUSIVO}.`);
        }

        const cloudUrl = `${obtenerUrlNubeTitular()}/gw/3004/facturacion/whatsapp/enviar-mensaje`;
        const jwtToken = firmarJwtSesion({ id: 1, usuario: 'laboratorio-safe-redirect', rol_id: 1 });
        console.log(`🚀 [WHATSAPP-LAB-REAL] Despachando mensaje real redirigido exclusivamente a +${TELEFONO_PRUEBA_EXCLUSIVO} vía sesión activa LAMDA (${cloudUrl})...`);

        const relayRes = await fetch(cloudUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${jwtToken}`,
                'Cookie': `lamda_cloud_jwt=${jwtToken}`
            },
            body: JSON.stringify({
                destinatarios: TELEFONO_PRUEBA_EXCLUSIVO,
                mensajeTexto: redirLab.textoFinal
            })
        });

        const relayJson = await relayRes.json().catch(() => ({}));
        if (!relayRes.ok || !relayJson.success) {
            throw new Error(relayJson.error || relayJson.message || `Error al despachar mensaje real a +${TELEFONO_PRUEBA_EXCLUSIVO} (HTTP ${relayRes.status}).`);
        }

        crmWhatsappDb.registrarMensajeWhatsapp({
            msgId: `lab_real_${Date.now()}`,
            chatId: `${TELEFONO_PRUEBA_EXCLUSIVO}@c.us`,
            telefono: TELEFONO_PRUEBA_EXCLUSIVO,
            fromMe: true,
            cuerpo: redirLab.textoFinal,
            tipoMensaje: 'chat',
            ack: 1,
            origenEnvio: 'lamda_laboratorio_real'
        }).catch(() => {});

        return [
            ...listaNumeros.map(orig => ({
                numero: TELEFONO_PRUEBA_EXCLUSIVO,
                original: orig,
                redirectedTo: TELEFONO_PRUEBA_EXCLUSIVO,
                success: true,
                simulated: false,
                realDelivery: true
            })),
            ...bloqueados
        ];
    }

    const simRes = interceptarEnvioEnModoSeguro(numerosPermitidosStr, "MENSAJE_TEXTO", String(mensajeTexto || "").slice(0, 60));
    if (simRes) return [...simRes, ...bloqueados];

    return colaEnviosWa.encolar('MENSAJE_TEXTO', async () => {
        await asegurarMotorConectadoParaEnvio();

        const redirTxt = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, 'MENSAJE DE TEXTO / AVISO RUTA');
        const listaEnvioTxt = redirTxt.listaFinal;
        const textoFinal = redirTxt.textoFinal;

        console.log(`📱 [WHATSAPP-SERVICE] Enviando mensaje de texto plano a ${listaEnvioTxt.length} destinatario(s).`);

        const resultados = [];

        for (let numero of listaEnvioTxt) {
            try {
                const { sanitizado, targetChatId, canonicalChatId } = await resolverChatId(numero);
                console.log(`📱 [WHATSAPP-SERVICE] Enviando mensaje de texto a: ${targetChatId}`);

                const sentMsg = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, textoFinal);
                const msgId = sentMsg?.id?.id || sentMsg?.id?._serialized || null;
                
                await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId,
                    chatId: canonicalChatId || `${sanitizado}@c.us`,
                    telefono: sanitizado,
                    fromMe: true,
                    cuerpo: textoFinal,
                    tipoMensaje: 'chat',
                    ack: 1,
                    origenEnvio: opciones?.origenEnvio || 'lamda_crm'
                }).catch(() => {});

                console.log(`✅ [WHATSAPP-SERVICE] Enviado con éxito a: ${sanitizado}`);
                resultados.push({ numero: sanitizado, success: true, msgId });
            } catch (err) {
                console.error(`❌ [WHATSAPP-SERVICE] Error enviando a ${numero}:`, err.message);
                resultados.push({ numero, success: false, error: err.message });
            }
        }

        return [...resultados, ...bloqueados];
    });
};

/**
 * Enviar un mensaje con una imagen adjunta (Base64) a una lista de números telefónicos
 * 
 * @param {string} numeros - Números telefónicos separados por comas
 * @param {string} base64Data - Imagen en formato Base64 (sin prefijo data:image/...)
 * @param {string} mimeType - Tipo MIME de la imagen (ej: 'image/jpeg')
 * @param {string} filename - Nombre del archivo a enviar
 * @param {string} mensajeTexto - Texto/caption del mensaje
 * @returns {Promise<Array>} Resultados del envío por cada número
 */
const enviarImagenBase64 = async (numeros, base64Data, mimeType, filename, mensajeTexto = '', opciones = {}) => {
    if (!base64Data) {
        throw new Error('La imagen en Base64 es requerida.');
    }

    const { listaPermitidos, numerosPermitidosStr, bloqueados } = await validarYFiltrarDestinatariosOptOut(numeros, {
        permitirManualCrm: false,
        origenEnvio: opciones?.origenEnvio || 'imagen_base64'
    });
    if (listaPermitidos.length === 0) {
        return bloqueados;
    }
    const listaNumeros = listaPermitidos;

    const simRes = interceptarEnvioEnModoSeguro(numerosPermitidosStr, "IMAGEN_BASE64", filename);
    if (simRes) return [...simRes, ...bloqueados];

    return colaEnviosWa.encolar(`IMAGEN_BASE64:${filename}`, async () => {
        await asegurarMotorConectadoParaEnvio();

        console.log(`📱 [WHATSAPP-SERVICE] Enviando imagen "${filename}" a ${listaNumeros.length} destinatarios.`);

        const media = new MessageMedia(mimeType, base64Data, filename);
        const redirImg = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, `IMAGEN (${filename})`);
        const listaEnvioImg = redirImg.listaFinal;
        const captionImg = redirImg.textoFinal;
        const resultados = [];

        for (let numero of listaEnvioImg) {
            try {
                const { sanitizado, targetChatId, canonicalChatId } = await resolverChatId(numero);
                console.log(`📱 [WHATSAPP-SERVICE] Enviando imagen a: ${targetChatId}`);

                const sentMsg = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, media, { caption: captionImg });
                const msgId = sentMsg?.id?.id || sentMsg?.id?._serialized || null;
                
                await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId,
                    chatId: canonicalChatId || `${sanitizado}@c.us`,
                    telefono: sanitizado,
                    fromMe: true,
                    cuerpo: `📷 [${filename}] ${captionImg || ''}`.trim(),
                    tipoMensaje: 'image',
                    mediaFilename: filename,
                    mediaMimetype: mimeType,
                    ack: 1,
                    origenEnvio: opciones?.origenEnvio || 'lamda_imagen'
                }).catch(() => {});

                console.log(`✅ [WHATSAPP-SERVICE] Imagen enviada con éxito a: ${sanitizado}`);
                resultados.push({ numero: sanitizado, success: true, msgId });
            } catch (err) {
                console.error(`❌ [WHATSAPP-SERVICE] Error enviando imagen a ${numero}:`, err.message);
                resultados.push({ numero, success: false, error: err.message });
            }
        }

        return [...resultados, ...bloqueados];
    });
};

/**
 * Enviar un archivo de video MP4 desde ruta local controlada por WhatsApp (respetando 100% blindaje de Laboratorio).
 * @param {string} numeros - Números separados por coma
 * @param {string} filePath - Ruta absoluta ya validada al archivo .mp4
 * @param {string} filename - Nombre visible del archivo
 * @param {string} mensajeTexto - Epígrafe opcional del video
 */
const enviarVideoArchivo = async (numeros, filePath, filename = 'video.mp4', mensajeTexto = '', opciones = {}) => {
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error('El archivo de video MP4 especificado no existe en disco.');
    }

    const { listaPermitidos, numerosPermitidosStr, bloqueados } = await validarYFiltrarDestinatariosOptOut(numeros, {
        permitirManualCrm: Boolean(opciones && opciones.permitirManualCrm),
        origenEnvio: 'video_mp4'
    });
    if (listaPermitidos.length === 0) {
        return bloqueados;
    }
    const listaNumeros = listaPermitidos;

    const simRes = interceptarEnvioEnModoSeguro(numerosPermitidosStr, "VIDEO_MP4", filename);
    if (simRes) return [...simRes, ...bloqueados];

    return colaEnviosWa.encolar(`VIDEO_MP4:${filename}`, async () => {
        await asegurarMotorConectadoParaEnvio();

        console.log(`🎬 [WHATSAPP-SERVICE] Enviando video "${filename}" a ${listaNumeros.length} destinatarios.`);
        const media = MessageMedia.fromFilePath(filePath);
        media.mimetype = 'video/mp4';
        media.filename = filename || path.basename(filePath);

        const redirVid = aplicarRedireccionSeguraWhatsApp(listaNumeros, mensajeTexto, `VIDEO (${media.filename})`);
        const listaEnvioVid = redirVid.listaFinal;
        const captionFinal = redirVid.textoFinal;
        const resultados = [];

        for (let numero of listaEnvioVid) {
            try {
                const { sanitizado, targetChatId, canonicalChatId } = await resolverChatId(numero);
                console.log(`🎬 [WHATSAPP-SERVICE] Enviando video MP4 a: ${targetChatId}`);

                const sentMsg = await enviarMensajeSeguroWWebJS(targetChatId, canonicalChatId, media, { caption: captionFinal, sendMediaAsDocument: false });
                const msgId = sentMsg?.id?.id || sentMsg?.id?._serialized || null;

                await crmWhatsappDb.registrarMensajeWhatsapp({
                    msgId,
                    chatId: canonicalChatId || `${sanitizado}@c.us`,
                    telefono: sanitizado,
                    fromMe: true,
                    cuerpo: `🎬 [${media.filename}] ${captionFinal || ''}`.trim(),
                    tipoMensaje: 'video',
                    mediaFilename: media.filename,
                    mediaMimetype: 'video/mp4',
                    ack: 1,
                    origenEnvio: 'lamda_video'
                }).catch(() => {});

                console.log(`✅ [WHATSAPP-SERVICE] Video enviado con éxito a: ${sanitizado}`);
                resultados.push({ numero: sanitizado, success: true, msgId });
            } catch (err) {
                console.error(`❌ [WHATSAPP-SERVICE] Error enviando video a ${numero}:`, err.message);
                resultados.push({ numero, success: false, error: err.message });
            }
        }

        return [...resultados, ...bloqueados];
    });
};

/**
 * Extrae únicamente la lista de chats actualmente No Leídos (unreadCount > 0 o -1) desde WhatsApp Web
 * y apaga en BD todos los que ya fueron vistos en el celular (unreadCount === 0).
 */
let monitorNoLeidosInterval = null;
let sincronizandoNoLeidos = false;

const sincronizarNoLeidosRapido = async () => {
    if (esModoPruebaNubeWa() || esModoEspejoWa()) return;
    if (colaEnviosWa.tieneEnviosActivos()) return;
    if (sincronizandoNoLeidos || connectionStatus !== 'CONECTADO' || !client || !client.pupPage) {
        return;
    }
    sincronizandoNoLeidos = true;
    try {
        const chatsNoLeidos = await client.pupPage.evaluate(() => {
            const lista = [];
            try {
                if (typeof window.require !== 'function') return lista;
                const extraerPnDeObj = (pnObj) => {
                    if (!pnObj) return null;
                    if (typeof pnObj === 'string') {
                        if (pnObj.endsWith('@c.us')) return pnObj;
                        const dig = pnObj.replace(/\D/g, '');
                        return dig.length >= 10 ? `${dig}@c.us` : null;
                    }
                    if (pnObj._serialized && String(pnObj._serialized).endsWith('@c.us')) {
                        return String(pnObj._serialized);
                    }
                    if (pnObj.user) {
                        const dig = String(pnObj.user).replace(/\D/g, '');
                        return dig.length >= 10 ? `${dig}@c.us` : null;
                    }
                    return null;
                };
                const mod = window.require('WAWebChatCollection');
                const rawChats = (mod && mod.ChatCollection && typeof mod.ChatCollection.getModelsArray === 'function')
                    ? (mod.ChatCollection.getModelsArray() || [])
                    : [];
                let apiContact = null;
                let lidMig = null;
                let contactCol = null;
                try { apiContact = window.require('WAWebApiContact'); } catch (_) {}
                try { lidMig = window.require('WAWebLidMigrationUtils'); } catch (_) {}
                try { contactCol = window.require('WAWebContactCollection')?.ContactCollection || null; } catch (_) {}

                for (let i = 0; i < rawChats.length; i++) {
                    try {
                        const c = rawChats[i];
                        if (!c || !c.id || c.isGroup) continue;
                        const rawId = c.id._serialized || '';
                        if (!rawId || rawId === 'status@broadcast' || rawId.endsWith('@g.us') || rawId.includes('broadcast') || rawId.endsWith('@newsletter')) continue;

                        const unreadVal = (c.unreadCount === -1 || c.markedUnread) ? -1 : (c.unreadCount || 0);
                        if (unreadVal === 0) continue;

                        let phoneChatId = rawId;
                        if (rawId.endsWith('@lid')) {
                            let pn = extraerPnDeObj(c.contact?.phoneNumber) || extraerPnDeObj(c.contact?.__x_phoneNumber);
                            if (!pn && apiContact && typeof apiContact.getPhoneNumber === 'function') {
                                try { pn = extraerPnDeObj(apiContact.getPhoneNumber(c.id)); } catch (_) {}
                            }
                            if (!pn && lidMig && typeof lidMig.toPn === 'function') {
                                try { pn = extraerPnDeObj(lidMig.toPn(c.id)); } catch (_) {}
                            }
                            if (!pn && contactCol && typeof contactCol.get === 'function') {
                                try {
                                    const ct = contactCol.get(rawId);
                                    pn = extraerPnDeObj(ct?.phoneNumber) || extraerPnDeObj(ct?.__x_phoneNumber);
                                } catch (_) {}
                            }
                            if (pn) phoneChatId = pn;
                        }
                        if (!phoneChatId.endsWith('@c.us') && !phoneChatId.endsWith('@lid')) continue;
                        const rawLidChatId = (rawId.endsWith('@lid') && phoneChatId !== rawId) ? rawId : null;

                        const esSoloTel = (s) => !s || !/[a-záéíóúñ]/i.test(String(s));
                        const elegirNombre = (...cands) => {
                            for (const x of cands) {
                                if (x && !esSoloTel(x)) return String(x).trim();
                            }
                            for (const x of cands) {
                                if (x && String(x).trim()) return String(x).trim();
                            }
                            return null;
                        };
                        const pushnameWa = elegirNombre(
                            c.name,
                            c.contact && c.contact.name,
                            c.contact && c.contact.pushname,
                            c.contact && c.contact.verifiedName,
                            c.formattedTitle
                        );
                        const rawMsgs = (c.msgs && typeof c.msgs.getModelsArray === 'function')
                            ? c.msgs.getModelsArray()
                            : [];
                        const tiposIgnorados = {
                            e2e_notification: 1, notification_template: 1, call_log: 1, revoked: 1,
                            rich_response: 1, gp2: 1, protocol: 1, biz_content_placeholder: 1,
                            ciphertext: 1, notification: 1, broadcast_notification: 1, group_notification: 1,
                            unknown: 1, oversized: 1, hsm: 1
                        };
                        const ultimos = rawMsgs.slice(-20);
                        const mensajes = [];
                        let tuvoSoloProtocolo = false;
                        for (let j = 0; j < ultimos.length; j++) {
                            try {
                                const m = ultimos[j];
                                if (!m || !m.id) continue;
                                const tipoLower = String(m.type || 'chat').toLowerCase();
                                if (tiposIgnorados[tipoLower]) {
                                    tuvoSoloProtocolo = true;
                                    continue;
                                }
                                const rawBody = (m.type === 'chat' ? m.body : (m.caption || m.body || '')) || '';
                                const cleanBody = String(rawBody).startsWith('/9j/') ? (m.caption || '') : rawBody;
                                mensajes.push({
                                    msgId: m.id._serialized || m.id.id || null,
                                    fromMe: Boolean(m.id.fromMe || m.fromMe),
                                    cuerpo: cleanBody,
                                    tipoMensaje: m.type || 'chat',
                                    mediaFilename: m.filename || null,
                                    mediaMimetype: m.mimetype || null,
                                    duration: Number(m.duration || 0),
                                    directPath: (m.type === 'ptt' || m.type === 'audio') ? (m.directPath || null) : null,
                                    mediaKey: (m.type === 'ptt' || m.type === 'audio') ? (m.mediaKey || null) : null,
                                    ack: typeof m.ack === 'number' ? m.ack : 2,
                                    timestamp: m.t || 0
                                });
                            } catch (eM) {}
                        }

                        if (mensajes.length === 0 && tuvoSoloProtocolo) continue;
                        const ultimoM = mensajes.length > 0 ? mensajes[mensajes.length - 1] : null;
                        if (ultimoM && ultimoM.fromMe === true && unreadVal !== -1) continue;

                        lista.push({
                            chatId: phoneChatId,
                            rawLidChatId,
                            pushnameWa,
                            unreadCount: unreadVal,
                            timestampChat: c.t || 0,
                            mensajes
                        });
                    } catch (eC) {}
                }
            } catch (eG) {}
            return lista;
        });

        _fallosContextoConsecutivos = 0;
        await crmWhatsappDb.sincronizarEstadoNoLeidosDesdeWa(chatsNoLeidos || []);

        const umbralAudioRecienteSeg = Math.floor(Date.now() / 1000) - (24 * 3600);
        for (const ch of (chatsNoLeidos || [])) {
            for (const m of (ch.mensajes || [])) {
                if ((m.tipoMensaje === 'ptt' || m.tipoMensaje === 'audio') && m.msgId && m.directPath && m.mediaKey && (!m.timestamp || m.timestamp >= umbralAudioRecienteSeg)) {
                    if (!m.fromMe || (Number(m.duration || 0) <= 35)) {
                        enfilelarTranscripcionAudioWa({
                            msgId: m.msgId,
                            chatId: ch.chatId,
                            directPath: m.directPath,
                            mediaKey: m.mediaKey
                        });
                    }
                }
            }
        }
    } catch (e) {
        if (esErrorContextoPuppeteerRoto(e)) {
            _fallosContextoConsecutivos++;
            console.warn(`⚠️ [WHATSAPP-WATCHDOG] Frame/contexto de Chromium inválido (${_fallosContextoConsecutivos}/2): ${e.message}`);
            if (_fallosContextoConsecutivos >= 2) {
                _fallosContextoConsecutivos = 0;
                reciclarMotorSinPerderSesion(`Watchdog 6s: ${e.message}`).catch(() => {});
            }
        }
    } finally {
        sincronizandoNoLeidos = false;
    }
};

function iniciarMonitorNoLeidos() {
    if (monitorNoLeidosInterval) clearInterval(monitorNoLeidosInterval);
    monitorNoLeidosInterval = setInterval(() => {
        sincronizarNoLeidosRapido().catch(() => {});
    }, 6000);
}

let sincronizandoChatsRecientesEnCurso = false;

/**
 * Sincronizar las conversaciones recientes de WhatsApp con la base de datos local CRM
 */
const sincronizarChatsRecientes = async ({ maxChats = 45, mensajesPorChat = 30, marcarVistoChatId = null } = {}) => {
    if (esModoPruebaNubeWa() || esModoEspejoWa()) {
        return { success: true, skippedByCloudTestGuard: true, message: 'Sincronización entrante de clientes silenciada en Modo Prueba Nube para no competir con PcAlmacen.' };
    }
    if (!marcarVistoChatId && colaEnviosWa.tieneEnviosActivos()) {
        return {
            success: true,
            pausadoPorEnvioActivo: true,
            message: 'Sincronización CRM diferida por envío saliente de WhatsApp en curso.'
        };
    }
    if (connectionStatus !== 'CONECTADO' || !client || !client.pupPage) {
        return {
            success: false,
            status: connectionStatus,
            message: 'El cliente de WhatsApp no está conectado en este momento.'
        };
    }

    if (marcarVistoChatId) {
        try {
            let apiSeenOk = false;
            try {
                if (typeof client.sendSeen === 'function') {
                    await client.sendSeen(marcarVistoChatId);
                    apiSeenOk = true;
                }
            } catch (errApiSeen) {
                console.warn(`⚠️ [WHATSAPP-SERVICE] client.sendSeen(${marcarVistoChatId}) falló: ${errApiSeen.message}`);
            }

            const evalRes = await client.pupPage.evaluate(async (targetPhoneId) => {
                const info = { matched: 0, seenSent: false, err: null };
                try {
                    const mod = window.require('WAWebChatCollection');
                    const rawChats = (mod && mod.ChatCollection && typeof mod.ChatCollection.getModelsArray === 'function')
                        ? (mod.ChatCollection.getModelsArray() || [])
                        : [];
                    for (let i = 0; i < rawChats.length; i++) {
                        const c = rawChats[i];
                        if (!c || !c.id) continue;
                        const rawId = c.id._serialized || '';
                        let phoneChatId = rawId;
                        if (rawId.endsWith('@lid') && c.contact && c.contact.phoneNumber) {
                            phoneChatId = c.contact.phoneNumber._serialized || (c.contact.phoneNumber.user ? `${c.contact.phoneNumber.user}@c.us` : rawId);
                        }
                        if (rawId === targetPhoneId || phoneChatId === targetPhoneId) {
                            info.matched++;
                            c.unreadCount = 0;
                            c.markedUnread = false;
                            try {
                                const seenMod = window.require('WAWebSendSeen');
                                if (seenMod && typeof seenMod.sendSeen === 'function') {
                                    await seenMod.sendSeen(c);
                                    info.seenSent = true;
                                }
                            } catch (eS) {
                                info.err = eS?.message || String(eS);
                            }
                            try {
                                const cmdMod = window.require('WAWebCmd');
                                if (cmdMod && cmdMod.Cmd && typeof cmdMod.Cmd.markChatUnread === 'function') {
                                    await cmdMod.Cmd.markChatUnread(c, false);
                                }
                            } catch (_) {}
                        }
                    }
                } catch (e) {
                    info.err = e?.message || String(e);
                }
                return info;
            }, marcarVistoChatId);

            if (evalRes?.err) {
                console.warn(`⚠️ [WHATSAPP-SERVICE] marcarVisto pupPage(${marcarVistoChatId}): ${evalRes.err}`);
            }
            return { success: true, marcadoVisto: true, apiSeenOk, ...evalRes };
        } catch (eV) {
            if (esErrorContextoPuppeteerRoto(eV)) {
                reciclarMotorSinPerderSesion(`marcarVisto: ${eV.message}`).catch(() => {});
            }
            return { success: false, error: eV.message };
        }
    }

    if (sincronizandoChatsRecientesEnCurso) {
        return {
            success: true,
            enCurso: true,
            message: 'Sincronización de chats ya en curso.'
        };
    }
    sincronizandoChatsRecientesEnCurso = true;

    try {
        console.log('🔄 [WHATSAPP-SERVICE] Iniciando sincronización de chats recientes hacia LAMDA CRM...');
        await crmWhatsappDb.rematchearChatsConBunker();

        // Extraer de forma segura directamente desde WAWebChatCollection en Chromium resolviendo JIDs @lid a @c.us
        // Incluye siempre TODOS los chats con unreadCount != 0 (no leídos / marcados como no leídos) + los top limitChats recientes
        const chatsExtraidos = await client.pupPage.evaluate((limitChats, limitMsgs) => {
            const resultado = [];
            try {
                let rawChats = [];
                if (typeof window.require === 'function') {
                    const mod = window.require('WAWebChatCollection');
                    if (mod && mod.ChatCollection && typeof mod.ChatCollection.getModelsArray === 'function') {
                        rawChats = mod.ChatCollection.getModelsArray() || [];
                    }
                } else if (window.Store && window.Store.Chat && typeof window.Store.Chat.getModelsArray === 'function') {
                    rawChats = window.Store.Chat.getModelsArray() || [];
                }

                // Ordenar: primero los no leídos (unreadCount != 0) y luego por actividad más reciente (c.t descendente)
                const sorted = [...rawChats].sort((a, b) => {
                    const uA = (a.unreadCount === -1 || a.markedUnread || a.unreadCount > 0) ? 1 : 0;
                    const uB = (b.unreadCount === -1 || b.markedUnread || b.unreadCount > 0) ? 1 : 0;
                    if (uA !== uB) return uB - uA;
                    return (b.t || 0) - (a.t || 0);
                });

                const extraerPnDeObj = (pnObj) => {
                    if (!pnObj) return null;
                    if (typeof pnObj === 'string') {
                        if (pnObj.endsWith('@c.us')) return pnObj;
                        const dig = pnObj.replace(/\D/g, '');
                        return dig.length >= 10 ? `${dig}@c.us` : null;
                    }
                    if (pnObj._serialized && String(pnObj._serialized).endsWith('@c.us')) {
                        return String(pnObj._serialized);
                    }
                    if (pnObj.user) {
                        const dig = String(pnObj.user).replace(/\D/g, '');
                        return dig.length >= 10 ? `${dig}@c.us` : null;
                    }
                    return null;
                };
                let apiContact = null;
                let lidMig = null;
                let contactCol = null;
                try { apiContact = window.require('WAWebApiContact'); } catch (_) {}
                try { lidMig = window.require('WAWebLidMigrationUtils'); } catch (_) {}
                try { contactCol = window.require('WAWebContactCollection')?.ContactCollection || null; } catch (_) {}

                const mapaPorTelefono = new Map();

                for (let i = 0; i < sorted.length; i++) {
                    try {
                        const c = sorted[i];
                        if (!c || !c.id || c.isGroup) continue;
                        const rawId = c.id._serialized || '';
                        if (!rawId || rawId === 'status@broadcast' || rawId.endsWith('@g.us') || rawId.includes('broadcast') || rawId.endsWith('@newsletter')) continue;

                        const unreadVal = (c.unreadCount === -1 || c.markedUnread) ? -1 : (c.unreadCount || 0);

                        // Resolver teléfono real @c.us cuando el chat viene como @lid (sin descartarlo si aún no hidrató)
                        let phoneChatId = rawId;
                        if (rawId.endsWith('@lid')) {
                            let pn = extraerPnDeObj(c.contact?.phoneNumber) || extraerPnDeObj(c.contact?.__x_phoneNumber);
                            if (!pn && apiContact && typeof apiContact.getPhoneNumber === 'function') {
                                try { pn = extraerPnDeObj(apiContact.getPhoneNumber(c.id)); } catch (_) {}
                            }
                            if (!pn && lidMig && typeof lidMig.toPn === 'function') {
                                try { pn = extraerPnDeObj(lidMig.toPn(c.id)); } catch (_) {}
                            }
                            if (!pn && contactCol && typeof contactCol.get === 'function') {
                                try {
                                    const ct = contactCol.get(rawId);
                                    pn = extraerPnDeObj(ct?.phoneNumber) || extraerPnDeObj(ct?.__x_phoneNumber);
                                } catch (_) {}
                            }
                            if (pn) phoneChatId = pn;
                        }
                        if (!phoneChatId.endsWith('@c.us') && !phoneChatId.endsWith('@lid')) continue;
                        const rawLidChatId = (rawId.endsWith('@lid') && phoneChatId !== rawId) ? rawId : null;

                        const yaExiste = mapaPorTelefono.has(phoneChatId);
                        if (!yaExiste && mapaPorTelefono.size >= limitChats && unreadVal === 0) continue;

                        const esSoloTel = (s) => !s || !/[a-záéíóúñ]/i.test(String(s));
                        const elegirNombre = (...cands) => {
                            for (const x of cands) {
                                if (x && !esSoloTel(x)) return String(x).trim();
                            }
                            for (const x of cands) {
                                if (x && String(x).trim()) return String(x).trim();
                            }
                            return null;
                        };
                        const pushnameWa = elegirNombre(
                            c.name,
                            c.contact && c.contact.name,
                            c.contact && c.contact.pushname,
                            c.contact && c.contact.verifiedName,
                            c.formattedTitle
                        );
                        const rawMsgs = (c.msgs && typeof c.msgs.getModelsArray === 'function')
                            ? c.msgs.getModelsArray()
                            : [];

                        const tiposIgnorados = {
                            e2e_notification: 1, notification_template: 1, call_log: 1, revoked: 1,
                            rich_response: 1, gp2: 1, protocol: 1, biz_content_placeholder: 1,
                            ciphertext: 1, notification: 1, broadcast_notification: 1, group_notification: 1,
                            unknown: 1, oversized: 1, hsm: 1
                        };
                        const ultimos = rawMsgs.slice(-limitMsgs);
                        const mensajes = [];
                        for (let j = 0; j < ultimos.length; j++) {
                            try {
                                const m = ultimos[j];
                                if (!m || !m.id) continue;
                                const tipoLower = String(m.type || 'chat').toLowerCase();
                                if (tiposIgnorados[tipoLower]) continue;
                                const rawBody = (m.type === 'chat' ? m.body : (m.caption || m.body || '')) || '';
                                const cleanBody = String(rawBody).startsWith('/9j/') ? (m.caption || '') : rawBody;
                                mensajes.push({
                                    msgId: m.id._serialized || m.id.id || null,
                                    fromMe: Boolean(m.id.fromMe || m.fromMe),
                                    cuerpo: cleanBody,
                                    tipoMensaje: m.type || 'chat',
                                    mediaFilename: m.filename || null,
                                    mediaMimetype: m.mimetype || null,
                                    duration: Number(m.duration || 0),
                                    directPath: (m.type === 'ptt' || m.type === 'audio') ? (m.directPath || null) : null,
                                    mediaKey: (m.type === 'ptt' || m.type === 'audio') ? (m.mediaKey || null) : null,
                                    ack: typeof m.ack === 'number' ? m.ack : 2,
                                    timestamp: m.t || 0
                                });
                            } catch (eM) {}
                        }

                        if (!yaExiste) {
                            if (mensajes.length > 0 || unreadVal !== 0) {
                                mapaPorTelefono.set(phoneChatId, {
                                    chatId: phoneChatId,
                                    rawLidChatId,
                                    pushnameWa,
                                    unreadCount: unreadVal,
                                    timestampChat: c.t || 0,
                                    mensajes
                                });
                            }
                        } else {
                            const prev = mapaPorTelefono.get(phoneChatId);
                            if (!prev.rawLidChatId && rawLidChatId) {
                                prev.rawLidChatId = rawLidChatId;
                            }
                            if (prev.unreadCount === 0 && unreadVal !== 0) {
                                prev.unreadCount = unreadVal;
                            }
                            if (!prev.pushnameWa && pushnameWa) {
                                prev.pushnameWa = pushnameWa;
                            }
                            if ((c.t || 0) > prev.timestampChat) {
                                prev.timestampChat = c.t || 0;
                            }
                            const idsVistos = new Set(prev.mensajes.map(x => x.msgId));
                            for (const m of mensajes) {
                                if (m.msgId && !idsVistos.has(m.msgId)) {
                                    prev.mensajes.push(m);
                                    idsVistos.add(m.msgId);
                                }
                            }
                        }
                    } catch (eC) {}
                }

                for (const val of mapaPorTelefono.values()) {
                    resultado.push(val);
                }
            } catch (eGlobal) {}
            return resultado;
        }, maxChats, mensajesPorChat);

        let chatsProcesados = 0;
        let mensajesImportados = 0;
        let clientesDetectados = 0;
        let nuevosSinClasificarDetectados = 0;
        const chatsNoLeidos = [];

        for (const ch of (chatsExtraidos || [])) {
            try {
                const ordenados = [...(ch.mensajes || [])]
                    .filter(m => !crmWhatsappDb.esTipoMensajeProtocoloIgnorado(m?.tipoMensaje, m?.cuerpo))
                    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
                if (ordenados.length === 0) {
                    continue;
                }
                if (ch.unreadCount > 0 || ch.unreadCount === -1) {
                    chatsNoLeidos.push({ ...ch, mensajes: ordenados });
                }
                let esCliente = false;
                let esNuevoSinClasificar = false;

                for (let idx = 0; idx < ordenados.length; idx++) {
                    const m = ordenados[idx];
                    const esUltimo = (idx === ordenados.length - 1);
                    const resReg = await crmWhatsappDb.registrarMensajeWhatsapp({
                        msgId: m.msgId,
                        chatId: ch.chatId,
                        telefono: ch.chatId,
                        rawLidChatId: ch.rawLidChatId || null,
                        fromMe: Boolean(m.fromMe),
                        cuerpo: m.cuerpo || '',
                        tipoMensaje: m.tipoMensaje || 'chat',
                        mediaFilename: m.mediaFilename || null,
                        mediaMimetype: m.mediaMimetype || null,
                        ack: typeof m.ack === 'number' ? m.ack : 2,
                        pushnameWa: ch.pushnameWa,
                        origenEnvio: 'sincronizacion',
                        timestampMs: m.timestamp ? m.timestamp * 1000 : Date.now(),
                        unreadCountWa: esUltimo ? ch.unreadCount : undefined
                    });
                    if (resReg && resReg.es_cliente_bunker) esCliente = true;
                    if (resReg && resReg.categoria_contacto === 'NUEVO_SIN_CLASIFICAR') esNuevoSinClasificar = true;
                    mensajesImportados++;

                    const umbralAudioRecienteSeg = Math.floor(Date.now() / 1000) - (24 * 3600);
                    const umbralAudioSalienteCortoSeg = Math.floor(Date.now() / 1000) - (6 * 3600);
                    if (
                        resReg &&
                        (m.tipoMensaje === 'ptt' || m.tipoMensaje === 'audio') &&
                        m.msgId &&
                        m.directPath &&
                        m.mediaKey &&
                        !resReg?.ya_transcrito
                    ) {
                        const esChatComercialActivoSync = crmWhatsappDb.esChatComercialActivoParaPostergar(
                            resReg.categoria_contacto,
                            resReg.modo_privacidad
                        );
                        const esEntranteComercial = !m.fromMe
                            && esChatComercialActivoSync
                            && (!m.timestamp || m.timestamp >= umbralAudioRecienteSeg);
                        const esSalienteCortoReciente = Boolean(m.fromMe)
                            && esChatComercialActivoSync
                            && (Number(m.duration || 0) <= 35)
                            && (!m.timestamp || m.timestamp >= umbralAudioSalienteCortoSeg);
                        if (esEntranteComercial || esSalienteCortoReciente) {
                            enfilelarTranscripcionAudioWa({
                                msgId: m.msgId,
                                chatId: ch.chatId,
                                directPath: m.directPath,
                                mediaKey: m.mediaKey
                            });
                        }
                    }
                }

                if (esCliente) clientesDetectados++;
                if (esNuevoSinClasificar) nuevosSinClasificarDetectados++;
                chatsProcesados++;
            } catch (errChat) {
                console.warn('⚠️ [WHATSAPP-SERVICE] Error sincronizando un chat individual:', errChat.message);
            }
        }

        // Sincronizar exactamente cuáles siguen no leídos y apagar los que ya están vistos en el celular
        await crmWhatsappDb.sincronizarEstadoNoLeidosDesdeWa(chatsNoLeidos);

        console.log(`✅ [WHATSAPP-SERVICE] Sincronización CRM completada: ${chatsProcesados} chats (${clientesDetectados} clientes Búnker, ${nuevosSinClasificarDetectados} nuevos sin clasificar, ${chatsNoLeidos.length} no leídos), ${mensajesImportados} mensajes.`);
        return {
            success: true,
            chatsProcesados,
            clientesDetectados,
            nuevosSinClasificarDetectados,
            chatsNoLeidos: chatsNoLeidos.length,
            mensajesImportados
        };
    } catch (error) {
        console.error('❌ [WHATSAPP-SERVICE] Error en sincronizarChatsRecientes:', error.message);
        if (esErrorContextoPuppeteerRoto(error)) {
            reciclarMotorSinPerderSesion(`sincronizarChatsRecientes: ${error.message}`).catch(() => {});
        }
        return {
            success: false,
            error: error.message
        };
    } finally {
        sincronizandoChatsRecientesEnCurso = false;
    }
};

/**
 * Encola en segundo plano la desencriptación y transcripción de un mensaje de audio (ptt / audio)
 * garantizando que no se ejecute dos veces sobre el mismo msgId ni sobre audios ya transcritos en BD.
 */
function enfilelarTranscripcionAudioWa({ msgId, chatId, directPath, mediaKey }) {
    if (!msgId || !directPath || !mediaKey) return;
    const rawId = String(msgId).split('_').pop();
    if (_audiosYaTranscritos.has(rawId) || _audiosEnTranscripcion.has(rawId)) return;

    _audiosEnTranscripcion.add(rawId);
    (async () => {
        try {
            const yaEnBd = await crmWhatsappDb.verificarAudioYaTranscrito(rawId);
            if (yaEnBd) {
                _audiosYaTranscritos.add(rawId);
                return;
            }
            const resTr = await whatsappAudioTranscriber.descargarYTranscribirAudioWhatsApp({
                directPath,
                mediaKey
            });
            if (resTr && resTr.ok && resTr.cuerpoFormateado) {
                _audiosYaTranscritos.add(rawId);
                await crmWhatsappDb.actualizarTranscripcionAudioMensaje({
                    msgId: rawId,
                    chatId,
                    cuerpoFormateado: resTr.cuerpoFormateado
                });
                console.log(`🎙️ [WHATSAPP-AUDIO] Transcripción completada (${chatId} / ${rawId}): ${resTr.cuerpoFormateado}`);
            }
        } catch (errTr) {
            console.warn(`⚠️ [WHATSAPP-AUDIO] Error transcribiendo audio ${rawId}:`, errTr.message);
        } finally {
            _audiosEnTranscripcion.delete(rawId);
        }
    })();
}

/**
 * Transcribe bajo demanda los últimos mensajes de audio de un chat específico extrayendo
 * directPath y mediaKey desde WAWebChatCollection en Chromium.
 */
const transcribirAudiosDeChat = async ({ chatId, msgIds = [], maxAudios = 4 } = {}) => {
    if (connectionStatus !== 'CONECTADO' || !client || !client.pupPage) {
        return {
            success: false,
            status: connectionStatus,
            message: 'El cliente de WhatsApp no está conectado en este momento.'
        };
    }
    if (!chatId) {
        return { success: false, message: 'Se requiere chatId.' };
    }

    try {
        const targetPhone = String(chatId).split('@')[0].replace(/\D/g, '');
        const targetSet = Array.isArray(msgIds) && msgIds.length > 0
            ? new Set(msgIds.map(id => String(id).split('_').pop()))
            : null;

        const audiosExtraidos = await client.pupPage.evaluate((phoneDigits, requestedIds, limitCount) => {
            const lista = [];
            try {
                if (typeof window.require !== 'function') return lista;
                const mod = window.require('WAWebChatCollection');
                const rawChats = (mod && mod.ChatCollection && typeof mod.ChatCollection.getModelsArray === 'function')
                    ? (mod.ChatCollection.getModelsArray() || [])
                    : [];

                for (let i = 0; i < rawChats.length; i++) {
                    const c = rawChats[i];
                    if (!c || !c.id || c.isGroup) continue;
                    const rawId = c.id._serialized || '';
                    let phoneChatId = rawId;
                    if (rawId.endsWith('@lid') && c.contact && c.contact.phoneNumber) {
                        phoneChatId = c.contact.phoneNumber._serialized || (c.contact.phoneNumber.user ? `${c.contact.phoneNumber.user}@c.us` : rawId);
                    }
                    const digits = phoneChatId.split('@')[0].replace(/\D/g, '');
                    if (!digits || (digits !== phoneDigits && !digits.endsWith(phoneDigits.slice(-10)))) continue;

                    const rawMsgs = (c.msgs && typeof c.msgs.getModelsArray === 'function')
                        ? c.msgs.getModelsArray()
                        : [];

                    for (let j = rawMsgs.length - 1; j >= 0; j--) {
                        const m = rawMsgs[j];
                        if (!m || !m.id) continue;
                        if (m.type !== 'ptt' && m.type !== 'audio') continue;
                        const shortId = m.id.id || (m.id._serialized ? String(m.id._serialized).split('_').pop() : null);
                        if (!shortId) continue;
                        if (Array.isArray(requestedIds) && requestedIds.length > 0 && !requestedIds.includes(shortId)) continue;
                        if (m.directPath && m.mediaKey) {
                            lista.push({
                                msgId: shortId,
                                serializedId: m.id._serialized || shortId,
                                chatId: phoneChatId,
                                directPath: m.directPath,
                                mediaKey: m.mediaKey,
                                timestamp: m.t || 0
                            });
                            if (lista.length >= limitCount) break;
                        }
                    }
                }
            } catch (e) {}
            return lista;
        }, targetPhone, targetSet ? Array.from(targetSet) : [], maxAudios);

        const resultados = [];
        for (const aud of (audiosExtraidos || [])) {
            try {
                const resTr = await whatsappAudioTranscriber.descargarYTranscribirAudioWhatsApp({
                    directPath: aud.directPath,
                    mediaKey: aud.mediaKey
                });
                if (resTr && resTr.ok && resTr.cuerpoFormateado) {
                    _audiosYaTranscritos.add(aud.msgId);
                    const rowUpd = await crmWhatsappDb.actualizarTranscripcionAudioMensaje({
                        msgId: aud.msgId,
                        chatId: aud.chatId || chatId,
                        cuerpoFormateado: resTr.cuerpoFormateado
                    });
                    resultados.push({
                        msgId: aud.msgId,
                        texto: resTr.texto,
                        cuerpo: resTr.cuerpoFormateado,
                        actualizado: Boolean(rowUpd)
                    });
                }
            } catch (errOne) {
                console.warn(`⚠️ [WHATSAPP-AUDIO] Error transcribiendo bajo demanda ${aud.msgId}:`, errOne.message);
            }
        }

        return {
            success: true,
            encontrados: (audiosExtraidos || []).length,
            transcritos: resultados.length,
            resultados
        };
    } catch (err) {
        if (esErrorContextoPuppeteerRoto(err)) {
            reciclarMotorSinPerderSesion(`transcribirAudiosDeChat: ${err.message}`).catch(() => {});
        }
        return {
            success: false,
            error: err.message
        };
    }
};

/**
 * Reinicio suave solicitado manualmente desde la interfaz de Configuración de WhatsApp:
 * recicla Chromium conservando las credenciales LocalAuth (no desvincula el celular ni pide QR).
 */
async function reiniciarMotorSuave() {
    if (esModoLaboratorioWa()) {
        return inicializarWhatsApp(false, false);
    }
    reciclarMotorSinPerderSesion('Reinicio suave manual desde panel').catch(() => {});
    return {
        success: true,
        status: 'CONECTANDO',
        message: 'Reinicio suave del navegador interno iniciado (se conserva la sesión vinculada sin pedir QR).'
    };
}

/**
 * Apagar cliente de WhatsApp de forma ordenada y limpia
 */
async function shutdown() {
    console.log('🔌 [WHATSAPP-SERVICE] Apagando cliente de WhatsApp...');
    guardiaReady.resetearSesion();
    if (_timerSyncInicialCrm) {
        clearTimeout(_timerSyncInicialCrm);
        _timerSyncInicialCrm = null;
    }
    if (monitorNoLeidosInterval) {
        clearInterval(monitorNoLeidosInterval);
        monitorNoLeidosInterval = null;
    }
    if (client) {
        try {
            await client.destroy();
            console.log('✅ [WHATSAPP-SERVICE] Cliente de WhatsApp destruido correctamente.');
        } catch (err) {
            console.error('❌ [WHATSAPP-SERVICE] Error al destruir cliente de WhatsApp:', err.message);
        }
        client = null;
    }
}

/**
 * Envía o quita una reacción nativa de WhatsApp sobre una burbuja puntual.
 * Blindado en Modo Laboratorio: jamás toca Puppeteer/Chromium ni requiere QR.
 */
async function reaccionarMensajeWhatsapp({ chatId = '', telefono = '', msgId = '', msgFromMe = false, emoji = '' } = {}) {
    const rawMsgId = String(msgId || '').trim();
    const shortId = rawMsgId.split('_').pop().trim();
    if (!shortId) {
        return { success: false, error: 'Falta msgId para reaccionar.' };
    }
    const emojiClean = String(emoji || '').trim();
    if (emojiClean.length > 16) {
        return { success: false, error: 'Emoji de reacción inválido.' };
    }

    if (esModoLaboratorioWa()) {
        console.log(`🔒 [WHATSAPP-LAB] Reacción simulada (${emojiClean || 'quitar'}) sobre msg ${shortId}`);
        return { success: true, simulated_lab: true, msgId: shortId, emoji: emojiClean };
    }

    if (!client || connectionStatus !== 'CONECTADO') {
        if (connectionStatus === 'CONECTANDO') {
            const listo = await esperarConexionLista(15000);
            if (!listo || !client) {
                return { success: false, error: 'Motor WhatsApp conectándose. Reintentá en unos segundos.' };
            }
        } else {
            return { success: false, error: 'Motor WhatsApp desconectado.' };
        }
    }

    let chatJid = String(chatId || '').trim();
    if (!chatJid.endsWith('@c.us') && !chatJid.endsWith('@lid')) {
        const telDig = String(telefono || chatJid).replace(/\D/g, '');
        if (!telDig) {
            return { success: false, error: 'Falta chatId o teléfono válido para reaccionar.' };
        }
        const canon = (telDig.length === 10) ? `549${telDig}` : telDig;
        chatJid = `${canon}@c.us`;
    }

    const rawDigits = String(telefono || chatId || '').split('@')[0].replace(/\D/g, '');
    const phoneDigits = rawDigits.length === 10 ? `549${rawDigits}` : rawDigits;

    const candidateSerialized = rawMsgId.includes('_')
        ? rawMsgId
        : `${Boolean(msgFromMe)}_${chatJid}_${shortId}`;

    try {
        const evalRes = await client.pupPage.evaluate(async (cJid, pDigits, sId, candSer, fromMeFlag, reactTxt) => {
            const colls = window.require('WAWebCollections');
            let msg = colls?.Msg?.get ? colls.Msg.get(candSer) : null;

            // Reunir chats coincidentes (tanto @c.us como @lid vinculados al mismo teléfono)
            const matchedChats = [];
            const seenChatIds = new Set();
            const addChat = (ch) => {
                if (!ch || !ch.id || ch.isGroup) return;
                const ser = ch.id._serialized || '';
                if (!ser || seenChatIds.has(ser)) return;
                seenChatIds.add(ser);
                matchedChats.push(ch);
            };

            if (colls?.Chat?.get) {
                const directChat = colls.Chat.get(cJid);
                if (directChat) addChat(directChat);
            }

            try {
                const chatColMod = window.require('WAWebChatCollection');
                const allChats = (chatColMod?.ChatCollection?.getModelsArray)
                    ? (chatColMod.ChatCollection.getModelsArray() || [])
                    : ((colls?.Chat?.getModelsArray) ? (colls.Chat.getModelsArray() || []) : []);
                for (let i = 0; i < allChats.length; i++) {
                    const c = allChats[i];
                    if (!c || !c.id || c.isGroup) continue;
                    const rawId = c.id._serialized || '';
                    if (!rawId || rawId.endsWith('@g.us') || rawId.includes('broadcast') || rawId.endsWith('@newsletter')) continue;
                    let phoneChatId = rawId;
                    if (rawId.endsWith('@lid') && c.contact && c.contact.phoneNumber) {
                        phoneChatId = c.contact.phoneNumber._serialized || (c.contact.phoneNumber.user ? `${c.contact.phoneNumber.user}@c.us` : rawId);
                    }
                    const digits = phoneChatId.split('@')[0].replace(/\D/g, '');
                    if (rawId === cJid || (pDigits && digits && (digits === pDigits || digits.endsWith(pDigits.slice(-10))))) {
                        addChat(c);
                    }
                }
            } catch (_) {}

            const findInChat = (ch) => {
                const arr = ch?.msgs?.getModelsArray ? (ch.msgs.getModelsArray() || []) : [];
                for (let j = arr.length - 1; j >= 0; j--) {
                    const m = arr[j];
                    if (!m || !m.id) continue;
                    if (m.id.id === sId || m.id._serialized === candSer || String(m.id._serialized || '').endsWith(`_${sId}`)) {
                        return m;
                    }
                }
                return null;
            };

            if (!msg) {
                for (let k = 0; k < matchedChats.length; k++) {
                    msg = findInChat(matchedChats[k]);
                    if (msg) break;
                }
            }

            if (!msg && colls?.Msg?.getMessagesById) {
                const candsSet = new Set([candSer]);
                for (let k = 0; k < matchedChats.length; k++) {
                    const serChat = matchedChats[k].id._serialized;
                    if (serChat) candsSet.add(`${Boolean(fromMeFlag)}_${serChat}_${sId}`);
                }
                const cands = Array.from(candsSet).filter(Boolean);
                if (cands.length > 0) {
                    const fetched = await colls.Msg.getMessagesById(cands);
                    msg = fetched?.messages?.[0] || null;
                }
            }

            if (!msg && matchedChats.length > 0) {
                try {
                    const loader = window.require('WAWebChatLoadMessages');
                    if (loader && typeof loader.loadEarlierMsgs === 'function') {
                        await loader.loadEarlierMsgs(matchedChats[0]);
                    }
                } catch (_) {}
                msg = findInChat(matchedChats[0]);
            }

            if (!msg) return { found: false };
            await window.require('WAWebSendReactionMsgAction').sendReactionToMsg(msg, reactTxt);
            return {
                found: true,
                resolvedChatJid: msg?.id?.remote?._serialized || matchedChats[0]?.id?._serialized || cJid
            };
        }, chatJid, phoneDigits, shortId, candidateSerialized, Boolean(msgFromMe), emojiClean);

        if (!evalRes?.found) {
            return { success: false, error: 'El mensaje ya no se encuentra cargado en la ventana activa de WhatsApp Web.' };
        }
        if (emojiClean !== '') {
            client.sendSeen(evalRes.resolvedChatJid || chatJid).catch(() => {});
        }
        return { success: true, msgId: shortId, emoji: emojiClean };
    } catch (err) {
        if (esErrorContextoPuppeteerRoto(err)) {
            reciclarMotorSinPerderSesion(`reaccionarMensajeWhatsapp: ${err.message}`).catch(() => {});
        }
        return { success: false, error: err.message || 'No se pudo enviar la reacción nativa.' };
    }
}

module.exports = {
    inicializarWhatsApp,
    reiniciarMotorSuave,
    reciclarMotorSinPerderSesion,
    obtenerEstado,
    cerrarSesion,
    enviarFacturaPdf,
    enviarDocumentoPdf,
    enviarMensajeTexto,
    enviarImagenBase64,
    enviarVideoArchivo,
    sincronizarChatsRecientes,
    transcribirAudiosDeChat,
    reaccionarMensajeWhatsapp,
    shutdown,
    crearGuardiaCicloReady,
    crearColaEnviosFifo,
    obtenerMetricasOperativas: () => ({
        cola: colaEnviosWa.obtenerMetricas(),
        ready: guardiaReady.obtenerEstadoGuardia()
    })
};
