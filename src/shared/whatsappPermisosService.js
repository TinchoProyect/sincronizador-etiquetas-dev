'use strict';

/**
 * Fuente Única de Verdad para Permisos de Notificaciones (WhatsApp y Email)
 * y Guardia Central de Bloqueo Automático (`public.whatsapp_bloqueos_automaticos`).
 *
 * Unifica los flags históricos de `bunker_clientes.whatsapp_facturas` / `email_facturas`
 * en 5 categorías claras + 1 switch maestro (`silenciado_global`):
 *   - facturas  ↔ default_factura, default_nc
 *   - recibos   ↔ default_recibo, default_efectivo (desacoplado de default_resumen)
 *   - saldos    ↔ default_resumen (+ sincronización con destinatarios_saldo_config)
 *   - comercial ↔ default_informe_precios, default_presupuesto, default_difusion
 *   - logistica ↔ enviar_alerta
 *   - silenciado_global ↔ bloquea todos los envíos automáticos/masivos en :3004
 */

const CACHE_TTL_MS = 5000;
let _asegurarTablaPromise = null;
let _cacheBloqueos = {
    loadedAt: 0,
    byCanon: new Map(),
    byCola10: new Map()
};

const EMAIL_PLACEHOLDER_DOMAINS = [
    '@lamdaclientes.com',
    '@b2b.lamdaser.com',
    '@lamda.com.ar'
];
const EMAIL_REGEX_SIMPLE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizarEmailReal(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || clean === '[]' || clean === '{}') return '';
    if (!EMAIL_REGEX_SIMPLE.test(clean)) return '';
    if (EMAIL_PLACEHOLDER_DOMAINS.some(dom => clean.endsWith(dom))) return '';
    return clean;
}

function stripLocal15AR(digits) {
    if (digits.length === 12 && digits.startsWith('11') && digits.substring(2, 4) === '15') {
        return '11' + digits.substring(4);
    }
    if (digits.length === 12 && digits.substring(3, 5) === '15') {
        return digits.substring(0, 3) + digits.substring(5);
    }
    if (digits.length === 12 && digits.substring(4, 6) === '15') {
        return digits.substring(0, 4) + digits.substring(6);
    }
    return digits;
}

/**
 * Normaliza un número argentino a formato canónico de dígitos con prefijo 549 (ej: 5492214597877).
 */
function normalizarTelefonoCanonicoAR(raw) {
    let digits = String(raw || '').replace(/\D/g, '').trim();
    if (!digits) return '';

    if (digits.startsWith('00')) digits = digits.slice(2);
    if (digits.startsWith('540')) {
        digits = '549' + digits.slice(3);
    } else if (digits.startsWith('549')) {
        let rest = digits.slice(3);
        if (rest.startsWith('0')) rest = rest.slice(1);
        rest = stripLocal15AR(rest);
        digits = '549' + rest;
    } else if (digits.startsWith('54') && digits.length >= 12) {
        let rest = digits.slice(2);
        if (rest.startsWith('0')) rest = rest.slice(1);
        rest = stripLocal15AR(rest);
        digits = '549' + rest;
    } else {
        if (digits.startsWith('0') && digits.length > 1) {
            digits = digits.slice(1);
        }
        digits = stripLocal15AR(digits);
        if (digits.length === 10) {
            digits = '549' + digits;
        } else if (digits.length === 11 && digits.startsWith('9')) {
            digits = '54' + digits;
        }
    }

    return digits.length >= 8 ? digits : '';
}

function extraerCola10(raw) {
    const canon = normalizarTelefonoCanonicoAR(raw);
    if (!canon) return '';
    return canon.length >= 10 ? canon.slice(-10) : canon;
}

function parsearListaJsonContactos(rawStr, tipo = 'whatsapp') {
    const val = String(rawStr || '').trim();
    if (!val) return [];
    let arr = [];
    if (val.startsWith('[')) {
        try {
            const parsed = JSON.parse(val);
            if (Array.isArray(parsed)) arr = parsed;
        } catch (_) {}
    } else if (tipo === 'whatsapp') {
        arr = val.split(',').map(n => ({
            numero: n.trim(),
            nombre: '',
            cargo: '',
            default_factura: true,
            default_resumen: true,
            enviar_alerta: true
        }));
    } else {
        arr = val.split(',').map(e => ({
            email: e.trim(),
            nombre: '',
            cargo: '',
            default_factura: true
        }));
    }

    const seen = new Set();
    const out = [];
    for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        if (!c || typeof c !== 'object') continue;
        if (tipo === 'whatsapp') {
            const numNorm = normalizarTelefonoCanonicoAR(c.numero);
            if (!numNorm || seen.has(numNorm)) continue;
            seen.add(numNorm);
            out.push({
                ...c,
                id: c.id || `cont_${i}_${numNorm.slice(-4)}`,
                numero: numNorm,
                nombre: String(c.nombre || '').trim(),
                cargo: String(c.cargo || '').trim()
            });
        } else {
            const emClean = sanitizarEmailReal(c.email);
            if (!emClean || seen.has(emClean)) continue;
            seen.add(emClean);
            out.push({
                ...c,
                id: c.id || `em_${i}_${Buffer.from(emClean).toString('hex').slice(0, 6)}`,
                email: emClean,
                nombre: String(c.nombre || '').trim(),
                cargo: String(c.cargo || '').trim()
            });
        }
    }
    return out;
}

/**
 * Convierte un objeto de contacto legacy/estructurado al modelo canónico de 5 permisos + switch maestro.
 */
function extraerPermisosContacto(contacto = {}, tipo = 'whatsapp', options = {}) {
    const c = contacto && typeof contacto === 'object' ? contacto : {};
    const bloqueoActivo = Boolean(options.bloqueoActivo);
    const silenciado = c.silenciado_global === true || bloqueoActivo;

    if (silenciado) {
        return {
            facturas: false,
            recibos: false,
            saldos: false,
            comercial: false,
            logistica: false,
            silenciado_global: true
        };
    }

    const facturas = (c.default_factura !== undefined || c.default_nc !== undefined)
        ? (c.default_factura === true || c.default_nc === true)
        : (c.default === true || tipo === 'whatsapp');

    const recibos = (c.default_recibo !== undefined)
        ? (c.default_recibo === true)
        : (c.default_efectivo !== undefined
            ? (c.default_efectivo === true)
            : (c.default_resumen === true || c.default === true));

    let saldos;
    if (options.saldoConfigExplicita && Array.isArray(options.saldoListaActiva)) {
        const key = tipo === 'whatsapp'
            ? normalizarTelefonoCanonicoAR(c.numero)
            : sanitizarEmailReal(c.email);
        saldos = Boolean(key && options.saldoListaActiva.includes(key));
    } else {
        saldos = c.default_resumen === true;
    }

    const tieneFlagsComercial = (
        c.default_informe_precios !== undefined
        || c.default_presupuesto !== undefined
        || c.default_difusion !== undefined
    );
    const comercial = tieneFlagsComercial
        ? (c.default_informe_precios === true || c.default_presupuesto === true || c.default_difusion === true)
        : (c.default === true || c.default_factura === true);

    const logistica = c.enviar_alerta !== false;

    return {
        facturas: Boolean(facturas),
        recibos: Boolean(recibos),
        saldos: Boolean(saldos),
        comercial: Boolean(comercial),
        logistica: Boolean(logistica),
        silenciado_global: false
    };
}

/**
 * Proyecta los 5 permisos canónicos + switch maestro sobre los flags históricos del contacto
 * sin perder metadatos (id, nombre, cargo, numero/email).
 */
function aplicarPermisosAContacto(contactoOriginal = {}, permisos = {}, tipo = 'whatsapp') {
    const orig = contactoOriginal && typeof contactoOriginal === 'object' ? contactoOriginal : {};
    const sil = Boolean(permisos.silenciado_global);

    if (sil) {
        return {
            ...orig,
            enviar_alerta: false,
            default_factura: false,
            default_nc: false,
            default_recibo: false,
            default_efectivo: false,
            default_resumen: false,
            default_presupuesto: false,
            default_informe_precios: false,
            default_difusion: false,
            default: false,
            silenciado_global: true
        };
    }

    const base = extraerPermisosContacto({ ...orig, silenciado_global: false }, tipo);
    const pFac = permisos.facturas !== undefined ? Boolean(permisos.facturas) : base.facturas;
    const pRec = permisos.recibos !== undefined ? Boolean(permisos.recibos) : base.recibos;
    const pSal = permisos.saldos !== undefined ? Boolean(permisos.saldos) : base.saldos;
    const pCom = permisos.comercial !== undefined ? Boolean(permisos.comercial) : base.comercial;
    const pLog = permisos.logistica !== undefined ? Boolean(permisos.logistica) : base.logistica;

    const algunActivo = pFac || pRec || pSal || pCom || pLog;

    return {
        ...orig,
        enviar_alerta: pLog,
        default_factura: pFac,
        default_nc: pFac,
        default_recibo: pRec,
        default_efectivo: pRec,
        default_resumen: pSal,
        default_presupuesto: pCom,
        default_informe_precios: pCom,
        default_difusion: pCom,
        default: algunActivo ? Boolean(orig.default === true) : false,
        silenciado_global: false
    };
}

function invalidarCacheBloqueos() {
    _cacheBloqueos = {
        loadedAt: 0,
        byCanon: new Map(),
        byCola10: new Map()
    };
}

async function notificarInvalidacionCache3004() {
    try {
        const controller = new AbortController();
        const t = setTimeout(() => controller.abort(), 1500);
        await fetch('http://127.0.0.1:3004/facturacion/whatsapp/bloqueos/invalidar-cache', {
            method: 'POST',
            signal: controller.signal
        }).catch(() => {});
        clearTimeout(t);
    } catch (_) {}
}

/**
 * Crea la tabla `public.whatsapp_bloqueos_automaticos` si no existe,
 * seedea el bloqueo inicial de Rodolfo (`5492214597877`, CB-0032) de forma idempotente
 * y sincroniza cualquier otro contacto marcado con `silenciado_global = true`.
 */
async function asegurarTablaBloqueosAutomaticos(db) {
    if (!db || typeof db.query !== 'function') return false;
    if (_asegurarTablaPromise) return _asegurarTablaPromise;

    _asegurarTablaPromise = (async () => {
        try {
            await db.query(`
                CREATE TABLE IF NOT EXISTS public.whatsapp_bloqueos_automaticos (
                    id BIGSERIAL PRIMARY KEY,
                    telefono_canonico VARCHAR(25) NOT NULL,
                    cola10 VARCHAR(15) NOT NULL,
                    bunker_cliente_id INTEGER REFERENCES public.bunker_clientes(id) ON DELETE SET NULL,
                    codigo_bunker_cliente VARCHAR(50),
                    cliente_nombre VARCHAR(255),
                    contacto_nombre VARCHAR(180),
                    motivo TEXT NOT NULL DEFAULT 'Línea personal / No recibir envíos automáticos',
                    activo BOOLEAN NOT NULL DEFAULT true,
                    permitir_crm_manual BOOLEAN NOT NULL DEFAULT true,
                    creado_por VARCHAR(120) DEFAULT 'sistema',
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    CONSTRAINT uq_wa_bloq_auto_tel_canonico UNIQUE (telefono_canonico)
                );
                CREATE INDEX IF NOT EXISTS idx_wa_bloq_auto_cola10_activo
                    ON public.whatsapp_bloqueos_automaticos (cola10)
                    WHERE activo = true;
                CREATE INDEX IF NOT EXISTS idx_wa_bloq_auto_cliente
                    ON public.whatsapp_bloqueos_automaticos (bunker_cliente_id)
                    WHERE bunker_cliente_id IS NOT NULL;
            `);

            // Seed inicial idempotente para Rodolfo (Pipa CB-0032): solo si nunca existió en la tabla
            const RODOLFO_CANON = '5492214597877';
            const RODOLFO_COLA10 = '2214597877';
            const existeRodolfo = await db.query(
                `SELECT id FROM public.whatsapp_bloqueos_automaticos WHERE telefono_canonico = $1 LIMIT 1`,
                [RODOLFO_CANON]
            );

            if (existeRodolfo.rows.length === 0) {
                const resPipa = await db.query(
                    `SELECT id, codigo_bunker_cliente, cliente_nombre, whatsapp_facturas, destinatarios_saldo_config
                     FROM public.bunker_clientes
                     WHERE codigo_bunker_cliente = 'CB-0032' OR COALESCE(whatsapp_facturas, '') LIKE '%4597877%'
                     ORDER BY CASE WHEN codigo_bunker_cliente = 'CB-0032' THEN 0 ELSE 1 END, id ASC
                     LIMIT 1`
                );
                const pipa = resPipa.rows[0] || null;

                await db.query(
                    `INSERT INTO public.whatsapp_bloqueos_automaticos
                        (telefono_canonico, cola10, bunker_cliente_id, codigo_bunker_cliente, cliente_nombre, contacto_nombre, motivo, activo, permitir_crm_manual, creado_por)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, true, true, 'migracion_inicial')
                     ON CONFLICT (telefono_canonico) DO NOTHING`,
                    [
                        RODOLFO_CANON,
                        RODOLFO_COLA10,
                        pipa ? pipa.id : null,
                        pipa ? pipa.codigo_bunker_cliente : 'CB-0032',
                        pipa ? pipa.cliente_nombre : 'Pipa',
                        'Rodolfo',
                        'Línea personal solicitada por el cliente (Pipa / Rodolfo)'
                    ]
                );

                // Alinear flags en CB-0032 solo si aún no tenía silenciado_global definido explícitamente
                if (pipa && pipa.whatsapp_facturas) {
                    const arrWp = parsearListaJsonContactos(pipa.whatsapp_facturas, 'whatsapp');
                    let changed = false;
                    const nextWp = arrWp.map(ct => {
                        if ((ct.id === 'cont_lomas_rodolfo' || ct.numero === RODOLFO_CANON) && ct.silenciado_global === undefined) {
                            changed = true;
                            return aplicarPermisosAContacto(ct, { silenciado_global: true }, 'whatsapp');
                        }
                        return ct;
                    });
                    let nextSaldoCfg = pipa.destinatarios_saldo_config;
                    if (changed && nextSaldoCfg && typeof nextSaldoCfg === 'object' && Array.isArray(nextSaldoCfg.whatsapp)) {
                        nextSaldoCfg = {
                            ...nextSaldoCfg,
                            whatsapp: nextSaldoCfg.whatsapp.filter(n => normalizarTelefonoCanonicoAR(n) !== RODOLFO_CANON),
                            actualizado_en: new Date().toISOString()
                        };
                    }
                    if (changed) {
                        await db.query(
                            `UPDATE public.bunker_clientes
                             SET whatsapp_facturas = $2,
                                 destinatarios_saldo_config = $3::jsonb,
                                 updated_at = NOW()
                             WHERE id = $1`,
                            [pipa.id, JSON.stringify(nextWp), nextSaldoCfg ? JSON.stringify(nextSaldoCfg) : null]
                        );
                    }
                }
            }

            // Sincronizar hacia bloqueos cualquier contacto ya marcado en JSON como silenciado_global = true
            const resSilenciadosJson = await db.query(`
                SELECT id, codigo_bunker_cliente, cliente_nombre, whatsapp_facturas
                FROM public.bunker_clientes
                WHERE COALESCE(whatsapp_facturas, '') LIKE '%"silenciado_global":true%'
            `);
            for (const row of resSilenciadosJson.rows) {
                const list = parsearListaJsonContactos(row.whatsapp_facturas, 'whatsapp');
                for (const ct of list) {
                    if (ct.silenciado_global === true && ct.numero) {
                        const cola = extraerCola10(ct.numero);
                        if (!cola) continue;
                        await db.query(
                            `INSERT INTO public.whatsapp_bloqueos_automaticos
                                (telefono_canonico, cola10, bunker_cliente_id, codigo_bunker_cliente, cliente_nombre, contacto_nombre, motivo, activo, permitir_crm_manual, creado_por)
                             VALUES ($1, $2, $3, $4, $5, $6, $7, true, true, 'sync_json')
                             ON CONFLICT (telefono_canonico) DO NOTHING`,
                            [
                                ct.numero,
                                cola,
                                row.id,
                                row.codigo_bunker_cliente,
                                row.cliente_nombre,
                                ct.nombre || ct.cargo || 'Contacto',
                                'Línea personal / No recibir envíos automáticos'
                            ]
                        );
                    }
                }
            }

            invalidarCacheBloqueos();
            return true;
        } catch (err) {
            _asegurarTablaPromise = null;
            console.warn('⚠️ [WA-PERMISOS] No se pudo inicializar whatsapp_bloqueos_automaticos:', err.message);
            return false;
        }
    })();

    return _asegurarTablaPromise;
}

async function obtenerMapaBloqueosActivos(db, { forceRefresh = false } = {}) {
    const ahora = Date.now();
    if (!forceRefresh && _cacheBloqueos.loadedAt > 0 && (ahora - _cacheBloqueos.loadedAt) < CACHE_TTL_MS) {
        return _cacheBloqueos;
    }

    if (!db || typeof db.query !== 'function') {
        return _cacheBloqueos;
    }

    await asegurarTablaBloqueosAutomaticos(db);

    const res = await db.query(`
        SELECT id, telefono_canonico, cola10, bunker_cliente_id, codigo_bunker_cliente,
               cliente_nombre, contacto_nombre, motivo, activo, permitir_crm_manual, updated_at
        FROM public.whatsapp_bloqueos_automaticos
        WHERE activo = true
    `);

    const byCanon = new Map();
    const byCola10 = new Map();
    for (const r of res.rows) {
        const canon = normalizarTelefonoCanonicoAR(r.telefono_canonico) || String(r.telefono_canonico || '').trim();
        const cola = String(r.cola10 || '').trim() || extraerCola10(canon);
        if (canon) byCanon.set(canon, r);
        if (cola) byCola10.set(cola, r);
    }

    _cacheBloqueos = {
        loadedAt: Date.now(),
        byCanon,
        byCola10
    };
    return _cacheBloqueos;
}

async function listarBloqueosActivos(db) {
    await asegurarTablaBloqueosAutomaticos(db);
    const res = await db.query(`
        SELECT id, telefono_canonico, cola10, bunker_cliente_id, codigo_bunker_cliente,
               cliente_nombre, contacto_nombre, motivo, activo, permitir_crm_manual, creado_por, created_at, updated_at
        FROM public.whatsapp_bloqueos_automaticos
        WHERE activo = true
        ORDER BY updated_at DESC, id DESC
    `);
    return res.rows;
}

function buscarBloqueoEnMapa(mapa, rawNumero) {
    if (!mapa) return null;
    const canon = normalizarTelefonoCanonicoAR(rawNumero);
    const cola = extraerCola10(rawNumero);
    if (canon && mapa.byCanon.has(canon)) return mapa.byCanon.get(canon);
    if (cola && mapa.byCola10.has(cola)) return mapa.byCola10.get(cola);
    const rawDigits = String(rawNumero || '').replace(/\D/g, '');
    if (rawDigits.length >= 10) {
        const tail10 = rawDigits.slice(-10);
        if (mapa.byCola10.has(tail10)) return mapa.byCola10.get(tail10);
    }
    return null;
}

/**
 * Guardia central para el motor de WhatsApp (:3004).
 * Separa destinatarios permitidos de los bloqueados por `silenciado_global` / `whatsapp_bloqueos_automaticos`.
 */
async function filtrarDestinatariosWhatsapp(listaNumeros = [], opciones = {}, db = null) {
    const arr = Array.isArray(listaNumeros)
        ? listaNumeros
        : String(listaNumeros || '').split(',').map(s => s.trim()).filter(Boolean);

    const permitirManualCrm = Boolean(opciones?.permitirManualCrm && opciones?.origenEnvio === 'crm_chat_manual');
    const mapa = await obtenerMapaBloqueosActivos(db);

    const permitidos = [];
    const bloqueados = [];

    for (const rawNum of arr) {
        const cleanDigits = String(rawNum || '').replace(/[^0-9]/g, '').trim();
        if (!cleanDigits) continue;
        const canon = normalizarTelefonoCanonicoAR(cleanDigits) || cleanDigits;
        const bloqueo = buscarBloqueoEnMapa(mapa, cleanDigits);

        if (bloqueo && (!permitirManualCrm || bloqueo.permitir_crm_manual === false)) {
            bloqueados.push({
                numero: canon,
                original: cleanDigits,
                success: false,
                blockedByOptOut: true,
                code: 'WHATSAPP_SILENCIADO_GLOBAL',
                motivo: bloqueo.motivo || 'Línea personal / No recibir envíos automáticos',
                error: 'Omitido: línea marcada como "No enviar automáticos" (línea personal).'
            });
            continue;
        }

        permitidos.push(cleanDigits);
    }

    return { permitidos, bloqueados };
}

/**
 * Sincroniza los contactos actualizados de un cliente Búnker hacia:
 *   1) `public.whatsapp_bloqueos_automaticos` (alta/reactivación si silenciado_global=true, baja lógica si silenciado_global=false)
 *   2) `bunker_clientes.destinatarios_saldo_config` (excluye silenciados y alinea saldos si fue modificado)
 *   3) Invalidación de caché en :3004
 */
async function sincronizarEstadoContactosCliente(clienteRow, db, options = {}) {
    if (!clienteRow || !db) return;
    await asegurarTablaBloqueosAutomaticos(db);

    const contactosWp = parsearListaJsonContactos(clienteRow.whatsapp_facturas, 'whatsapp');
    const contactosEmail = parsearListaJsonContactos(clienteRow.email_facturas, 'email');

    const silenciadosWpSet = new Set();
    const silenciadosEmailSet = new Set();

    for (const ct of contactosWp) {
        const cola = extraerCola10(ct.numero);
        if (!cola) continue;
        if (ct.silenciado_global === true) {
            silenciadosWpSet.add(ct.numero);
            await db.query(
                `INSERT INTO public.whatsapp_bloqueos_automaticos
                    (telefono_canonico, cola10, bunker_cliente_id, codigo_bunker_cliente, cliente_nombre, contacto_nombre, motivo, activo, permitir_crm_manual, creado_por, updated_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, true, true, $8, NOW())
                 ON CONFLICT (telefono_canonico) DO UPDATE
                 SET cola10 = EXCLUDED.cola10,
                     bunker_cliente_id = COALESCE(EXCLUDED.bunker_cliente_id, public.whatsapp_bloqueos_automaticos.bunker_cliente_id),
                     codigo_bunker_cliente = COALESCE(EXCLUDED.codigo_bunker_cliente, public.whatsapp_bloqueos_automaticos.codigo_bunker_cliente),
                     cliente_nombre = COALESCE(EXCLUDED.cliente_nombre, public.whatsapp_bloqueos_automaticos.cliente_nombre),
                     contacto_nombre = COALESCE(NULLIF(EXCLUDED.contacto_nombre, ''), public.whatsapp_bloqueos_automaticos.contacto_nombre),
                     motivo = COALESCE(NULLIF(EXCLUDED.motivo, ''), public.whatsapp_bloqueos_automaticos.motivo),
                     activo = true,
                     updated_at = NOW()`,
                [
                    ct.numero,
                    cola,
                    clienteRow.id || null,
                    clienteRow.codigo_bunker_cliente || null,
                    clienteRow.cliente_nombre || null,
                    ct.nombre || ct.cargo || 'Contacto',
                    options.motivoBloqueo || 'Línea personal / No recibir envíos automáticos',
                    options.creadoPor || 'bunker_permisos'
                ]
            );
        } else {
            await db.query(
                `UPDATE public.whatsapp_bloqueos_automaticos
                 SET activo = false, updated_at = NOW()
                 WHERE (telefono_canonico = $1 OR cola10 = $2) AND activo = true`,
                [ct.numero, cola]
            );
        }
    }

    for (const em of contactosEmail) {
        if (em.silenciado_global === true) {
            silenciadosEmailSet.add(em.email);
        }
    }

    // Reconciliar destinatarios_saldo_config para que nunca queden silenciados ni desfasados
    const cfg = clienteRow.destinatarios_saldo_config;
    const cfgYaExplicita = Boolean(cfg && typeof cfg === 'object' && cfg.configurado === true);
    const wpsSaldos = contactosWp
        .filter(ct => ct.silenciado_global !== true && ct.default_resumen === true)
        .map(ct => ct.numero);
    const emailsSaldos = contactosEmail
        .filter(em => em.silenciado_global !== true && em.default_resumen === true)
        .map(em => em.email);

    const hayAlgunSaldoOSilenciado = (
        wpsSaldos.length > 0
        || emailsSaldos.length > 0
        || silenciadosWpSet.size > 0
        || silenciadosEmailSet.size > 0
    );

    const debeActualizarSaldos = Boolean(options.sincronizarSaldosDesdeFlags) || cfgYaExplicita;
    if (debeActualizarSaldos) {
        let nextCfg = null;
        if (options.sincronizarSaldosDesdeFlags) {
            const desdeFichaGeneral = options.creadoPor === 'bunker_ficha' || options.creadoPor === 'bunker_alta';
            if (!desdeFichaGeneral || cfgYaExplicita || hayAlgunSaldoOSilenciado) {
                let nextWps = Array.from(new Set(wpsSaldos));
                let nextEmails = Array.from(new Set(emailsSaldos));

                if (options.canalEditado === 'whatsapp' && cfgYaExplicita) {
                    const emPrev = Array.isArray(cfg.email) ? cfg.email.map(sanitizarEmailReal).filter(Boolean) : [];
                    nextEmails = Array.from(new Set(emPrev.filter(e => !silenciadosEmailSet.has(e))));
                } else if (options.canalEditado === 'email' && cfgYaExplicita) {
                    const wpPrev = Array.isArray(cfg.whatsapp) ? cfg.whatsapp.map(normalizarTelefonoCanonicoAR).filter(Boolean) : [];
                    nextWps = Array.from(new Set(wpPrev.filter(n => !silenciadosWpSet.has(n))));
                }

                nextCfg = {
                    configurado: true,
                    whatsapp: nextWps,
                    email: nextEmails,
                    actualizado_en: new Date().toISOString()
                };
            }
        } else if (cfgYaExplicita) {
            const wpsPrev = Array.isArray(cfg.whatsapp) ? cfg.whatsapp.map(normalizarTelefonoCanonicoAR).filter(Boolean) : [];
            const emsPrev = Array.isArray(cfg.email) ? cfg.email.map(sanitizarEmailReal).filter(Boolean) : [];
            const wpsClean = Array.from(new Set(wpsPrev.filter(n => !silenciadosWpSet.has(n))));
            const emsClean = Array.from(new Set(emsPrev.filter(e => !silenciadosEmailSet.has(e))));
            if (wpsClean.length !== wpsPrev.length || emsClean.length !== emsPrev.length) {
                nextCfg = {
                    configurado: true,
                    whatsapp: wpsClean,
                    email: emsClean,
                    actualizado_en: new Date().toISOString()
                };
            }
        }

        if (nextCfg) {
            await db.query(
                `UPDATE public.bunker_clientes SET destinatarios_saldo_config = $2::jsonb WHERE id = $1`,
                [clienteRow.id, JSON.stringify(nextCfg)]
            );
            clienteRow.destinatarios_saldo_config = nextCfg;
        }
    }

    invalidarCacheBloqueos();
    notificarInvalidacionCache3004().catch(() => {});
}

module.exports = {
    normalizarTelefonoCanonicoAR,
    extraerCola10,
    sanitizarEmailReal,
    parsearListaJsonContactos,
    extraerPermisosContacto,
    aplicarPermisosAContacto,
    asegurarTablaBloqueosAutomaticos,
    obtenerMapaBloqueosActivos,
    listarBloqueosActivos,
    buscarBloqueoEnMapa,
    filtrarDestinatariosWhatsapp,
    sincronizarEstadoContactosCliente,
    invalidarCacheBloqueos,
    notificarInvalidacionCache3004
};
