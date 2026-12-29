'use strict';

const crypto = require('crypto');
const {
    parsearListaWhatsappRaw,
    parsearListaEmailRaw,
    normalizarTelefonoCanonicoAR,
    esModoLaboratorioBloqueadoB2B,
    esEmailPlaceholderInterno,
    sanitizarEmailReal,
    asegurarEsquemaPortalInvitaciones,
    revocarInvitacionesPreviasCliente
} = require('./portalB2BAccesoService');
const { resolverRedirectOriginB2B, getPortalB2BUrl } = require('../../shared/portalUrlHelper');

let _esquemaPortalOtpAsegurado = false;
let _promesaEsquemaOtp = null;

const OTP_TTL_MINUTES = 5;
const OTP_MAX_INTENTOS = 5;
const RATE_LIMIT_MAX_EN_VENTANA = 3;
const RATE_LIMIT_VENTANA_MIN = 10;
const RATE_LIMIT_COOLDOWN_SEG = 25;

function esEntornoLaboratorioRuntime() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    return dbName === 'etiquetas_pruebas' || flagLab === 'true' || flagLab === '1';
}

function crearHttpError(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

/**
 * Crea de forma idempotente la tabla dedicada public.portal_b2b_otp en PostgreSQL.
 */
async function asegurarEsquemaPortalB2BOtp(dbPool) {
    if (_esquemaPortalOtpAsegurado) return;
    if (_promesaEsquemaOtp) return _promesaEsquemaOtp;

    _promesaEsquemaOtp = (async () => {
        await dbPool.query(`
            CREATE TABLE IF NOT EXISTS public.portal_b2b_otp (
                id BIGSERIAL PRIMARY KEY,
                cliente_id TEXT NOT NULL,
                telefono_canonico TEXT NOT NULL,
                contacto_nombre TEXT,
                otp_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                canal TEXT NOT NULL DEFAULT 'whatsapp',
                ip_origen TEXT,
                intentos INTEGER NOT NULL DEFAULT 0,
                max_intentos INTEGER NOT NULL DEFAULT 5,
                usado BOOLEAN NOT NULL DEFAULT FALSE,
                usado_en TIMESTAMPTZ,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
            CREATE INDEX IF NOT EXISTS idx_portal_b2b_otp_cliente_activo
                ON public.portal_b2b_otp (cliente_id, created_at DESC)
                WHERE usado = FALSE;
            CREATE INDEX IF NOT EXISTS idx_portal_b2b_otp_telefono_created
                ON public.portal_b2b_otp (telefono_canonico, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_portal_b2b_otp_expires
                ON public.portal_b2b_otp (expires_at);

            ALTER TABLE public.portal_b2b_otp
                ADD COLUMN IF NOT EXISTS proposito VARCHAR(32) NOT NULL DEFAULT 'login',
                ADD COLUMN IF NOT EXISTS destino_contacto TEXT,
                ADD COLUMN IF NOT EXISTS reset_token_hash TEXT,
                ADD COLUMN IF NOT EXISTS reset_expires_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS reset_usado BOOLEAN NOT NULL DEFAULT FALSE;

            CREATE INDEX IF NOT EXISTS idx_portal_b2b_otp_reset_hash
                ON public.portal_b2b_otp (reset_token_hash)
                WHERE reset_token_hash IS NOT NULL AND reset_usado = FALSE;
        `);
        await asegurarEsquemaPortalInvitaciones(dbPool);
        _esquemaPortalOtpAsegurado = true;
    })().catch((err) => {
        _promesaEsquemaOtp = null;
        throw err;
    });

    return _promesaEsquemaOtp;
}

function hashearOtp(otpCode, salt) {
    return crypto.scryptSync(String(otpCode || ''), String(salt || ''), 32).toString('hex');
}

function verificarOtpHash(otpCode, salt, expectedHex) {
    try {
        const computed = crypto.scryptSync(String(otpCode || ''), String(salt || ''), 32);
        const expected = Buffer.from(String(expectedHex || ''), 'hex');
        if (computed.length !== expected.length) return false;
        return crypto.timingSafeEqual(computed, expected);
    } catch {
        return false;
    }
}

/**
 * Extrae todos los contactos de WhatsApp activos y autorizados desde bunker_clientes.whatsapp_facturas.
 * Nunca retorna números completos hacia la respuesta pública; genera contacto_id determinista y máscara.
 */
function extraerContactosWhatsappAutorizados(rawWhatsapp) {
    if (!rawWhatsapp || !String(rawWhatsapp).trim()) return [];
    const lista = parsearListaWhatsappRaw(rawWhatsapp);
    const activos = [];

    for (const c of lista) {
        if (!c || c.silenciado_global === true) continue;
        const telCanonico = normalizarTelefonoCanonicoAR(c.numero);
        if (!telCanonico || telCanonico.length < 8) continue;

        const fallbackHash = crypto
            .createHash('sha256')
            .update(telCanonico)
            .digest('hex')
            .slice(0, 10);

        const contactoId = String(c.id || `wp_${fallbackHash}`).trim();
        const nombre = String(c.nombre || c.cargo || 'Contacto autorizado').trim();
        const cargo = String(c.cargo || '').trim();
        const last4 = telCanonico.slice(-4);

        activos.push({
            contacto_id: contactoId,
            nombre,
            cargo,
            telefono_canonico: telCanonico,
            mascara: `•••• ${last4}`
        });
    }

    return activos;
}

function contactoPublicoSinTelefono(c) {
    return {
        contacto_id: c.contacto_id,
        nombre: c.nombre,
        cargo: c.cargo,
        mascara: c.mascara
    };
}

function telefonosCoincidenCanonico(telA, telB) {
    const a = String(telA || '').replace(/\D/g, '');
    const b = String(telB || '').replace(/\D/g, '');
    if (a.length < 8 || b.length < 8) return false;
    if (a === b) return true;
    const a10 = a.slice(-10);
    const b10 = b.slice(-10);
    if (a10.length === 10 && b10.length === 10 && a10 === b10) return true;
    return a.slice(-8) === b.slice(-8);
}

const SQL_SELECT_BUNKER_BASE = `
    SELECT bc.id,
           bc.codigo_bunker_cliente,
           bc.lomas_soft_id,
           bc.cliente_nombre,
           bc.razon_social,
           bc.cuit_cuil,
           bc.dni,
           COALESCE(NULLIF(TRIM(bc.condicion_iva), ''), NULLIF(TRIM(c.condicion_iva), '')) AS condicion_iva,
           bc.email_portal,
           bc.email_portal_nombre,
           bc.email_facturas,
           bc.whatsapp_facturas,
           COALESCE(bc.ver_stock, FALSE) AS ver_stock
    FROM public.bunker_clientes bc
    LEFT JOIN public.clientes c ON (
        c.cliente_id::text = bc.lomas_soft_id
        OR (bc.lomas_soft_id ~ '^[0-9]+$' AND c.cliente_id::text ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = c.cliente_id::integer)
    )
    WHERE UPPER(COALESCE(bc.codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
`;

/**
 * Resuelve determinísticamente un cliente y sus contactos autorizados a partir de:
 * Código CB-XXXX, Nº Cliente (636 / 0636), Email, CUIT (11 dígitos) o Teléfono WhatsApp.
 */
async function buscarClienteYContactosPorIdentificador(dbPool, identificadorRaw, clienteIdExplicito = '') {
    const cleanExp = String(clienteIdExplicito || '').trim().toUpperCase();
    if (cleanExp && /^CB-\d+$/i.test(cleanExp)) {
        const resExp = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE} AND UPPER(bc.codigo_bunker_cliente) = $1 LIMIT 1`,
            [cleanExp]
        );
        if (resExp.rows.length > 0) {
            const cli = resExp.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
    }

    const clean = String(identificadorRaw || '').trim();
    if (!clean) {
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    // 1. Código CB-XXXX explícito únicamente
    if (/^cb[-_\s]?\d{1,6}$/i.test(clean)) {
        const numMatch = clean.match(/\d+/);
        const cbNorm = `CB-${String(parseInt(numMatch[0], 10)).padStart(4, '0')}`;
        const resCb = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE} AND UPPER(bc.codigo_bunker_cliente) IN ($1, $2) LIMIT 1`,
            [clean.toUpperCase(), cbNorm]
        );
        if (resCb.rows.length > 0) {
            const cli = resCb.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    // 1b. Bloqueo estricto de prefijos externos no-CB (ej: PROSP-048, WEB-12, VEC-N05-0003, PED-99, REM-10)
    if (/^[a-z]{2,12}[-_\s]?\d+/i.test(clean)) {
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    // 2. Email
    if (clean.includes('@')) {
        const lowerMail = clean.toLowerCase();
        const resMail = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE}
             AND (LOWER(COALESCE(bc.email_portal, '')) = $1 OR LOWER(COALESCE(bc.email_facturas, '')) LIKE $2)
             LIMIT 1`,
            [lowerMail, `%${lowerMail}%`]
        );
        if (resMail.rows.length > 0) {
            const cli = resMail.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    // 3. Solo extraer dígitos cuando la entrada NO contiene letras (teléfono, CUIT o Nº cliente)
    if (!/^[0-9.\-\s+()]+$/.test(clean)) {
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    const soloDigitos = clean.replace(/\D/g, '');
    if (!soloDigitos) {
        return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
    }

    // 3. Nº Cliente corto (1 a 6 dígitos, ej: 636, 0636, 28)
    if (/^\d{1,6}$/.test(soloDigitos)) {
        const padded4 = soloDigitos.padStart(4, '0');
        const unpadded = String(parseInt(soloDigitos, 10));
        const cbGuess = `CB-${padded4}`;
        const resNum = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE}
             AND (
                 bc.lomas_soft_id IN ($1, $2, $3)
                 OR UPPER(bc.codigo_bunker_cliente) = $4
             )
             LIMIT 1`,
            [soloDigitos, padded4, unpadded, cbGuess]
        );
        if (resNum.rows.length > 0) {
            const cli = resNum.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
    }

    // 4. CUIT exacto (11 dígitos)
    if (soloDigitos.length === 11) {
        const resCuit = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE}
             AND REGEXP_REPLACE(COALESCE(bc.cuit_cuil, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [soloDigitos]
        );
        if (resCuit.rows.length > 0) {
            const cli = resCuit.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
    }

    // 4b. DNI exacto (7 a 8 dígitos)
    if ((soloDigitos.length === 7 || soloDigitos.length === 8) && !/^0+$/.test(soloDigitos)) {
        const resDni = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE}
             AND REGEXP_REPLACE(COALESCE(bc.dni, ''), '[^0-9]', '', 'g') = $1
             LIMIT 1`,
            [soloDigitos]
        );
        if (resDni.rows.length > 0) {
            const cli = resDni.rows[0];
            return {
                cliente: cli,
                contactos: extraerContactosWhatsappAutorizados(cli.whatsapp_facturas),
                matchPorTelefono: false,
                contactoDirecto: null,
                multiplesEmpresas: []
            };
        }
    }

    // 5. Búsqueda por teléfono WhatsApp autorizado contra TODOS los contactos activos de whatsapp_facturas
    if (soloDigitos.length >= 8) {
        const telCanonBuscado = normalizarTelefonoCanonicoAR(soloDigitos) || soloDigitos;
        const ultimos8 = telCanonBuscado.slice(-8);
        const resCandidatos = await dbPool.query(
            `${SQL_SELECT_BUNKER_BASE}
             AND bc.whatsapp_facturas IS NOT NULL
             AND TRIM(bc.whatsapp_facturas) <> ''
             AND REGEXP_REPLACE(bc.whatsapp_facturas, '[^0-9]', '', 'g') LIKE $1`,
            [`%${ultimos8}%`]
        );

        const matchesExactos = [];
        for (const row of resCandidatos.rows) {
            const contactos = extraerContactosWhatsappAutorizados(row.whatsapp_facturas);
            const matched = contactos.find(c => telefonosCoincidenCanonico(c.telefono_canonico, telCanonBuscado));
            if (matched) {
                matchesExactos.push({
                    cliente: row,
                    contactos,
                    contactoDirecto: matched
                });
            }
        }

        if (matchesExactos.length === 1) {
            return {
                cliente: matchesExactos[0].cliente,
                contactos: matchesExactos[0].contactos,
                matchPorTelefono: true,
                contactoDirecto: matchesExactos[0].contactoDirecto,
                multiplesEmpresas: []
            };
        }

        if (matchesExactos.length > 1) {
            return {
                cliente: null,
                contactos: [],
                matchPorTelefono: true,
                contactoDirecto: null,
                multiplesEmpresas: matchesExactos.map(m => ({
                    cliente_id: m.cliente.codigo_bunker_cliente,
                    nombre_empresa: m.cliente.razon_social || m.cliente.cliente_nombre || m.cliente.codigo_bunker_cliente,
                    contacto_id: m.contactoDirecto.contacto_id,
                    mascara: m.contactoDirecto.mascara
                }))
            };
        }
    }

    return { cliente: null, contactos: [], matchPorTelefono: false, contactoDirecto: null, multiplesEmpresas: [] };
}

/**
 * Resuelve (o auto-repara en Producción) el email interno Auth de un cliente sin exponerlo jamás al frontend.
 */
async function resolverOAsegurarAuthEmailProduccion({ dbPool, supabaseAdmin, cliRow }) {
    const codBunker = String(cliRow.codigo_bunker_cliente || '').trim();
    if (!codBunker) throw crearHttpError(400, 'Cliente sin código Búnker válido.');

    let targetEmail = null;
    let authUser = null;

    // 1. Buscar perfil ya existente en clientes_b2b_perfiles
    const { data: perfiles } = await supabaseAdmin
        .from('clientes_b2b_perfiles')
        .select('id, email')
        .eq('cliente_id', codBunker)
        .limit(1);

    if (Array.isArray(perfiles) && perfiles.length > 0 && perfiles[0].email) {
        targetEmail = String(perfiles[0].email).trim().toLowerCase();
    }

    // 2. Buscar en auth.users o crear si todavía no existe en Supabase Auth
    const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const allUsers = usersData?.users || [];
    authUser = allUsers.find(u =>
        (targetEmail && u.email?.toLowerCase() === targetEmail) ||
        u.app_metadata?.cliente_id === codBunker
    ) || null;

    if (!targetEmail) {
        if (authUser && authUser.email) {
            targetEmail = authUser.email.toLowerCase();
        } else {
            const realLocalMail = sanitizarEmailReal(cliRow.email_portal);
            if (realLocalMail) {
                targetEmail = realLocalMail;
            } else {
                targetEmail = `${codBunker.toLowerCase()}@lamdaclientes.com`;
            }
        }
    }

    if (!authUser) {
        const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
            email: targetEmail,
            password: crypto.randomBytes(16).toString('hex'),
            email_confirm: true,
            user_metadata: {
                cliente_id: codBunker,
                nombre_completo: cliRow.email_portal_nombre || cliRow.cliente_nombre || codBunker,
                nombre_empresa: cliRow.razon_social || cliRow.cliente_nombre || codBunker
            }
        });
        if (createErr && !String(createErr.message || '').toLowerCase().includes('already')) {
            throw crearHttpError(500, 'No se pudo preparar la sesión del cliente en Supabase Auth.');
        }
        if (created?.user) {
            authUser = created.user;
        }
    }

    // Auto-consistencia de perfil, listas y metadata con condicion_iva
    if (authUser) {
        const resListas = await dbPool.query(
            `SELECT clp.bunker_lista_precio_id, COALESCE(cfg.permitir_toggle_iva, FALSE) AS permitir_toggle_iva
             FROM public.bunker_cliente_listas_precios clp
             LEFT JOIN public.bunker_portal_b2b_listas_config cfg ON cfg.lista_id = clp.bunker_lista_precio_id
             WHERE clp.bunker_cliente_id = $1
             ORDER BY clp.id ASC`,
            [cliRow.id]
        );
        const listIds = resListas.rows.map(r => parseInt(r.bunker_lista_precio_id, 10)).filter(n => !isNaN(n));
        const permisos = ['compras', 'pagos'];
        if (cliRow.ver_stock) permisos.push('ver_stock');
        if (codBunker === 'CB-0006') permisos.push('servicios_colaborador');

        const condIva = cliRow.condicion_iva ? String(cliRow.condicion_iva).trim() : null;
        const upsertProf = {
            id: authUser.id,
            cliente_id: codBunker,
            rol: authUser.app_metadata?.rol || 'Dueno',
            permisos,
            nombre_completo: cliRow.email_portal_nombre || cliRow.cliente_nombre || codBunker,
            nombre_empresa: cliRow.razon_social || cliRow.cliente_nombre || codBunker,
            cuit: cliRow.cuit_cuil || null,
            email: targetEmail,
            updated_at: new Date().toISOString()
        };
        if (condIva) upsertProf.condicion_iva = condIva;

        const upRes = await supabaseAdmin.from('clientes_b2b_perfiles').upsert(upsertProf);
        if (upRes.error && String(upRes.error.message || '').includes('condicion_iva')) {
            delete upsertProf.condicion_iva;
            await supabaseAdmin.from('clientes_b2b_perfiles').upsert(upsertProf);
        }

        for (let idx = 0; idx < listIds.length; idx++) {
            const rowList = resListas.rows[idx];
            await supabaseAdmin.from('clientes_b2b_perfiles_listas').upsert({
                cliente_id: codBunker,
                lista_id: listIds[idx],
                es_principal: idx === 0,
                permitir_toggle_iva: Boolean(rowList?.permitir_toggle_iva)
            }, { onConflict: 'cliente_id,lista_id' });
        }

        await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
            email_confirm: true,
            app_metadata: {
                ...(authUser.app_metadata || {}),
                cliente_id: codBunker,
                rol: authUser.app_metadata?.rol || 'Dueno',
                listas_precios: listIds.length > 0 ? listIds : [1],
                permisos,
                ver_stock: !!cliRow.ver_stock,
                condicion_iva: condIva
            }
        });
    }

    return {
        targetEmail,
        esEmailSintetico: esEmailPlaceholderInterno(targetEmail)
    };
}

/**
 * Despacha mensaje por motor WhatsApp :3004 respetando el blindaje estricto de Modo Laboratorio.
 */
async function despacharMensajeWhatsappSeguro({ telefonoCanonico, mensajeTexto }) {
    const esLab = esEntornoLaboratorioRuntime();
    const timeoutMs = esLab ? 3500 : 25000;
    const t0 = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const resp = await fetch('http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destinatarios: telefonoCanonico,
                mensajeTexto
            }),
            signal: controller.signal
        });
        clearTimeout(timeoutId);

        let bodyJson = {};
        try {
            bodyJson = await resp.json();
        } catch (_) {}

        if (resp.ok && bodyJson.success !== false) {
            return {
                ok: true,
                simulated: Boolean(bodyJson.simulated || esLab),
                elapsedMs: Date.now() - t0,
                data: bodyJson
            };
        }

        if (esLab) {
            return {
                ok: true,
                simulated: true,
                blockedByGuard: 'MODO_LABORATORIO_3004_NO_OK',
                originalTarget: telefonoCanonico
            };
        }
        console.error('[B2B-WA-AUTH] :3004 respondió no-OK:', resp.status, bodyJson?.error || bodyJson?.message || '', 'elapsedMs:', Date.now() - t0);
        throw crearHttpError(503, bodyJson.error || 'No pudimos enviar el WhatsApp en este momento.');
    } catch (err) {
        clearTimeout(timeoutId);
        if (err.statusCode) throw err;
        if (esLab) {
            return {
                ok: true,
                simulated: true,
                blockedByGuard: 'MODO_LABORATORIO_3004_OFFLINE',
                originalTarget: telefonoCanonico
            };
        }
        console.error('[B2B-WA-AUTH] Error despachando WA hacia :3004:', err.name, err.message, 'elapsedMs:', Date.now() - t0);
        if (err.name === 'AbortError') {
            throw crearHttpError(503, 'El envío de WhatsApp está demorando más de lo habitual. Revisá tu celular o intentá nuevamente en unos segundos.');
        }
        throw crearHttpError(503, 'El servicio de mensajería WhatsApp no se encuentra disponible temporalmente.');
    }
}

async function construirPerfilLabCliente(dbPool, cliRow) {
    const resListas = await dbPool.query(
        `SELECT clp.bunker_lista_precio_id AS lista_id,
                COALESCE(cfg.permitir_toggle_iva, TRUE) AS permitir_toggle_iva
         FROM public.bunker_cliente_listas_precios clp
         LEFT JOIN public.bunker_portal_b2b_listas_config cfg ON cfg.lista_id = clp.bunker_lista_precio_id
         WHERE clp.bunker_cliente_id = $1
         ORDER BY clp.id ASC`,
        [cliRow.id]
    );
    const listasPrecios = resListas.rows.map(r => parseInt(r.lista_id, 10)).filter(n => !isNaN(n));
    const permitirToggleIva = resListas.rows.length > 0
        ? resListas.rows.some(r => Boolean(r.permitir_toggle_iva))
        : true;
    const permisos = ['compras', 'pagos'];
    if (cliRow.ver_stock) permisos.push('ver_stock');
    if (cliRow.codigo_bunker_cliente === 'CB-0006') permisos.push('servicios_colaborador');

    return {
        id: `lab-${cliRow.codigo_bunker_cliente.toLowerCase()}`,
        cliente_id: cliRow.codigo_bunker_cliente,
        nombre_completo: cliRow.email_portal_nombre || cliRow.cliente_nombre || cliRow.razon_social,
        nombre_empresa: cliRow.razon_social || cliRow.cliente_nombre || cliRow.codigo_bunker_cliente,
        cuit: cliRow.cuit_cuil || '',
        condicion_iva: cliRow.condicion_iva || null,
        rol: 'Dueno',
        permisos,
        ver_stock: Boolean(cliRow.ver_stock),
        listas_precios: listasPrecios.length > 0 ? listasPrecios : [2],
        permitir_toggle_iva: permitirToggleIva
    };
}

/**
 * Detecta si el identificador corresponde a una solicitud comercial pendiente en bunker_prospectos
 * (PROSP-XXX, CUIT, email o WhatsApp) para dar un mensaje calmo sin confundirla con un cliente existente.
 */
async function buscarProspectoPendientePorIdentificador(dbPool, identificadorRaw) {
    const clean = String(identificadorRaw || '').trim();
    if (!clean || !dbPool) return null;

    try {
        // 1. Código explícito PROSP-XXX
        if (/^prosp[-_\s]?\d+$/i.test(clean)) {
            const num = parseInt(clean.replace(/\D/g, ''), 10);
            const padded3 = String(num).padStart(3, '0');
            const resProsp = await dbPool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, razon_social, estado
                 FROM public.bunker_prospectos
                 WHERE activo = TRUE
                   AND UPPER(COALESCE(estado, '')) <> 'CONVERTIDO'
                   AND (
                       UPPER(codigo_prospecto) = $1
                       OR UPPER(codigo_prospecto) = $2
                   )
                 ORDER BY id DESC
                 LIMIT 1`,
                [clean.toUpperCase(), `PROSP-${padded3}`]
            );
            return resProsp.rows[0] || null;
        }

        // 2. Email exacto
        if (clean.includes('@')) {
            const resMail = await dbPool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, razon_social, estado
                 FROM public.bunker_prospectos
                 WHERE activo = TRUE
                   AND UPPER(COALESCE(estado, '')) <> 'CONVERTIDO'
                   AND LOWER(COALESCE(email, '')) = $1
                 ORDER BY id DESC
                 LIMIT 1`,
                [clean.toLowerCase()]
            );
            return resMail.rows[0] || null;
        }

        // 3. Solo extraer dígitos si no contiene letras
        if (!/^[0-9.\-\s+()]+$/.test(clean)) return null;
        const soloDigitos = clean.replace(/\D/g, '');

        if (soloDigitos.length === 11) {
            const resCuit = await dbPool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, razon_social, estado
                 FROM public.bunker_prospectos
                 WHERE activo = TRUE
                   AND UPPER(COALESCE(estado, '')) <> 'CONVERTIDO'
                   AND REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
                 ORDER BY id DESC
                 LIMIT 1`,
                [soloDigitos]
            );
            if (resCuit.rows.length > 0) return resCuit.rows[0];
        }

        if ((soloDigitos.length === 7 || soloDigitos.length === 8) && !/^0+$/.test(soloDigitos)) {
            const resDni = await dbPool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, razon_social, estado
                 FROM public.bunker_prospectos
                 WHERE activo = TRUE
                   AND UPPER(COALESCE(estado, '')) <> 'CONVERTIDO'
                   AND REGEXP_REPLACE(COALESCE(dni, ''), '[^0-9]', '', 'g') = $1
                 ORDER BY id DESC
                 LIMIT 1`,
                [soloDigitos]
            );
            if (resDni.rows.length > 0) return resDni.rows[0];
        }

        if (soloDigitos.length >= 8 && soloDigitos.length <= 15) {
            const telCanon = normalizarTelefonoCanonicoAR(soloDigitos) || soloDigitos;
            const ultimos8 = telCanon.slice(-8);
            const resTel = await dbPool.query(
                `SELECT id, codigo_prospecto, nombre_fantasia, razon_social, estado, telefono_whatsapp
                 FROM public.bunker_prospectos
                 WHERE activo = TRUE
                   AND UPPER(COALESCE(estado, '')) <> 'CONVERTIDO'
                   AND telefono_whatsapp IS NOT NULL
                   AND REGEXP_REPLACE(telefono_whatsapp, '[^0-9]', '', 'g') LIKE $1
                 ORDER BY id DESC
                 LIMIT 5`,
                [`%${ultimos8}%`]
            );
            const matched = resTel.rows.find(r =>
                telefonosCoincidenCanonico(normalizarTelefonoCanonicoAR(r.telefono_whatsapp) || r.telefono_whatsapp, telCanon)
            );
            if (matched) return matched;
        }
    } catch (_) {}

    return null;
}

function extraerEmailsAutorizadosCliente(cliRow) {
    const emails = [];
    const seen = new Set();
    const pushIfValid = (rawEmail, nombre = '') => {
        const valid = sanitizarEmailReal(rawEmail);
        if (!valid || seen.has(valid)) return;
        seen.add(valid);
        const [localPart, domainPart] = valid.split('@');
        const maskLocal = localPart.length <= 2 ? `${localPart[0] || ''}•` : `${localPart.slice(0, 2)}•••`;
        emails.push({
            email: valid,
            nombre: String(nombre || '').trim(),
            mascara: `${maskLocal}@${domainPart}`
        });
    };

    pushIfValid(cliRow?.email_portal, cliRow?.email_portal_nombre || '');
    const listFact = parsearListaEmailRaw(cliRow?.email_facturas);
    for (const item of listFact) {
        pushIfValid(item?.email || item, item?.nombre || '');
    }
    return emails;
}

function crearErrorProspectoPendiente(prospecto) {
    const nombre = prospecto.nombre_fantasia || prospecto.razon_social || 'tu comercio';
    const codigo = prospecto.codigo_prospecto || `PROSP-${String(prospecto.id).padStart(3, '0')}`;
    return crearHttpError(
        409,
        `Tu solicitud de alta (${nombre}) fue recibida y está en revisión. Te avisaremos por WhatsApp en cuanto habilitemos tu cuenta.`,
        {
            code: 'PROSPECTO_PENDIENTE',
            prospecto_nombre: nombre,
            codigo_prospecto: codigo
        }
    );
}

/**
 * Paso 1 Login Sin Clave: recibe identificador (teléfono, código, CUIT) y contacto opcional.
 * Envía WhatsApp al contacto específico con código 4 dígitos (PC) + Magic Link (celular).
 */
async function solicitarAccesoWhatsapp({
    dbPool,
    supabaseAdmin,
    identificador,
    contactoId = '',
    clienteIdExplicito = '',
    ipOrigen = '',
    req = null
}) {
    await asegurarEsquemaPortalB2BOtp(dbPool);

    const busqueda = await buscarClienteYContactosPorIdentificador(dbPool, identificador, clienteIdExplicito);

    if (busqueda.multiplesEmpresas && busqueda.multiplesEmpresas.length > 1) {
        return {
            success: true,
            requiere_seleccion_empresa: true,
            empresas: busqueda.multiplesEmpresas
        };
    }

    if (!busqueda.cliente) {
        // Primero verificar si es una solicitud de alta aún pendiente en bunker_prospectos
        const prospPendiente = await buscarProspectoPendientePorIdentificador(dbPool, identificador);
        if (prospPendiente) {
            throw crearErrorProspectoPendiente(prospPendiente);
        }

        let extraNotFound = { code: 'CLIENTE_NO_ENCONTRADO', tipo_identificador: 'DESCONOCIDO', identificador_normalizado: '' };
        try {
            const { registrarIntentoLoginNoCliente, clasificarIdentificadorLogin } = require('./b2bSolicitudAltaService');
            const info = clasificarIdentificadorLogin(identificador);
            extraNotFound = {
                code: 'CLIENTE_NO_ENCONTRADO',
                tipo_identificador: info.tipo,
                identificador_normalizado: info.normalizado
            };
            registrarIntentoLoginNoCliente({
                dbPool,
                supabaseAdmin,
                identificador,
                ipOrigen,
                userAgent: req?.headers?.['user-agent'] || '',
                origenUrl: req?.headers?.referer || req?.headers?.origin || ''
            }).catch(() => {});
        } catch (_) {}
        throw crearHttpError(404, 'No encontramos una cuenta asociada a ese número, código de cliente o CUIT.', extraNotFound);
    }

    const cli = busqueda.cliente;
    const codBunker = cli.codigo_bunker_cliente;
    const nombreEmpresa = cli.razon_social || cli.cliente_nombre || codBunker;
    const contactos = busqueda.contactos;

    if (!contactos || contactos.length === 0) {
        throw crearHttpError(400, 'Este cliente no tiene un celular de WhatsApp autorizado configurado. Comunicate con LAMDA para habilitarlo.');
    }

    let contactoElegido = null;
    if (contactoId) {
        contactoElegido = contactos.find(c => c.contacto_id === String(contactoId).trim()) || null;
        if (!contactoElegido) {
            throw crearHttpError(400, 'El contacto seleccionado no está autorizado para esta cuenta.');
        }
    } else if (busqueda.matchPorTelefono && busqueda.contactoDirecto) {
        contactoElegido = busqueda.contactoDirecto;
    } else if (contactos.length === 1) {
        contactoElegido = contactos[0];
    } else {
        return {
            success: true,
            requiere_seleccion_contacto: true,
            cliente_id: codBunker,
            nombre_empresa: nombreEmpresa,
            contactos: contactos.map(contactoPublicoSinTelefono)
        };
    }

    // Rate limit por teléfono (login)
    const rlRes = await dbPool.query(
        `SELECT COUNT(*)::int AS total,
                EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int AS segundos_desde_ultimo
         FROM public.portal_b2b_otp
         WHERE telefono_canonico = $1
           AND COALESCE(proposito, 'login') = 'login'
           AND created_at > (NOW() - ($2::int * INTERVAL '1 minute'))`,
        [contactoElegido.telefono_canonico, RATE_LIMIT_VENTANA_MIN]
    );
    const totalVentana = rlRes.rows[0]?.total || 0;
    const segsUltimo = rlRes.rows[0]?.segundos_desde_ultimo;
    if (segsUltimo !== null && segsUltimo !== undefined && segsUltimo < RATE_LIMIT_COOLDOWN_SEG) {
        const espera = RATE_LIMIT_COOLDOWN_SEG - segsUltimo;
        throw crearHttpError(429, `Esperá ${espera} segundos antes de pedir otro código para ese WhatsApp.`, { retryAfterSeconds: espera });
    }
    if (totalVentana >= RATE_LIMIT_MAX_EN_VENTANA) {
        throw crearHttpError(429, 'Alcanzaste el límite de envíos recientes. Esperá unos minutos e intentá nuevamente.');
    }

    // Invalidar OTPs previos sin usar para este cliente/contacto
    await dbPool.query(
        `UPDATE public.portal_b2b_otp
         SET usado = TRUE, usado_en = NOW()
         WHERE cliente_id = $1 AND telefono_canonico = $2 AND COALESCE(proposito, 'login') = 'login' AND usado = FALSE`,
        [codBunker, contactoElegido.telefono_canonico]
    );

    const otpCode = String(crypto.randomInt(1000, 10000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashearOtp(otpCode, salt);
    const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    await dbPool.query(
        `INSERT INTO public.portal_b2b_otp
         (cliente_id, telefono_canonico, contacto_nombre, otp_hash, salt, canal, proposito, destino_contacto, ip_origen, max_intentos, expires_at)
         VALUES ($1, $2, $3, $4, $5, 'whatsapp', 'login', $6, $7, $8, $9)`,
        [
            codBunker,
            contactoElegido.telefono_canonico,
            contactoElegido.nombre,
            otpHash,
            salt,
            contactoElegido.telefono_canonico,
            String(ipOrigen || '').slice(0, 80) || null,
            OTP_MAX_INTENTOS,
            expiresAt
        ]
    );

    // Generar Magic Link de 1 toque (en Lab es simulado sin llamadas cloud)
    const redirectOrigin = req ? resolverRedirectOriginB2B(req) : getPortalB2BUrl();
    const modoLab = esModoLaboratorioBloqueadoB2B();
    let magicLinkUrl = `${redirectOrigin}/`;

    if (!modoLab && supabaseAdmin) {
        try {
            const { targetEmail } = await resolverOAsegurarAuthEmailProduccion({ dbPool, supabaseAdmin, cliRow: cli });
            const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
                type: 'magiclink',
                email: targetEmail,
                options: { redirectTo: `${redirectOrigin}/` }
            });
            if (!linkErr && linkData?.properties?.action_link) {
                const parsedUrl = new URL(linkData.properties.action_link);
                parsedUrl.searchParams.set('redirect_to', `${redirectOrigin}/`);
                magicLinkUrl = parsedUrl.toString();
            }
        } catch (errLink) {
            console.warn('⚠️ [B2B-WA-AUTH] No se pudo generar Magic Link adjunto, se envía OTP de 4 dígitos:', errLink.message);
        }
    } else {
        const simTok = crypto.randomBytes(8).toString('hex');
        magicLinkUrl = `${redirectOrigin}/?lab_magic=sim_${simTok}&cliente=${encodeURIComponent(codBunker)}`;
    }

    const saludoContacto = contactoElegido.nombre && contactoElegido.nombre !== 'Contacto autorizado'
        ? `Hola *${contactoElegido.nombre}* (${nombreEmpresa})`
        : `Hola (${nombreEmpresa})`;

    const mensajeTexto =
        `🔑 *Acceso Portal B2B LAMDA*\n` +
        `${saludoContacto}, acá tenés tu acceso directo:\n\n` +
        `📱 *Si estás en el celu*, tocá este enlace para entrar en 1 toque:\n${magicLinkUrl}\n\n` +
        `💻 *Si estás en la PC*, ingresá este código de 4 dígitos: *${otpCode}*\n\n` +
        `_Válido por ${OTP_TTL_MINUTES} minutos._`;

    const envioRes = await despacharMensajeWhatsappSeguro({
        telefonoCanonico: contactoElegido.telefono_canonico,
        mensajeTexto
    });

    return {
        success: true,
        enviado: true,
        cliente_id: codBunker,
        nombre_empresa: nombreEmpresa,
        contacto_id: contactoElegido.contacto_id,
        contacto_nombre: contactoElegido.nombre,
        telefono_mascara: contactoElegido.mascara,
        expires_in_seconds: OTP_TTL_MINUTES * 60,
        modo_laboratorio: modoLab,
        simulado: Boolean(envioRes.simulated)
    };
}

/**
 * Paso 2 Login Sin Clave: valida el código de 4 dígitos contra portal_b2b_otp
 * y devuelve token_hash de Supabase Auth (Producción) o perfil_lab (Laboratorio local).
 */
async function verificarAccesoWhatsapp({
    dbPool,
    supabaseAdmin,
    clienteId = '',
    contactoId = '',
    identificador = '',
    codigo = '',
    req = null
}) {
    await asegurarEsquemaPortalB2BOtp(dbPool);

    const codeClean = String(codigo || '').replace(/\D/g, '').trim();
    if (!/^\d{4}$/.test(codeClean)) {
        throw crearHttpError(400, 'Ingresá el código numérico de 4 dígitos que te llegó por WhatsApp.');
    }

    const busqueda = await buscarClienteYContactosPorIdentificador(dbPool, identificador, clienteId);
    if (!busqueda.cliente) {
        throw crearHttpError(404, 'No pudimos identificar la cuenta del cliente.');
    }

    const cli = busqueda.cliente;
    const codBunker = cli.codigo_bunker_cliente;
    const nombreEmpresa = cli.razon_social || cli.cliente_nombre || codBunker;

    let telefonoFiltro = null;
    if (contactoId) {
        const foundContact = busqueda.contactos.find(c => c.contacto_id === String(contactoId).trim());
        if (foundContact) telefonoFiltro = foundContact.telefono_canonico;
    } else if (busqueda.matchPorTelefono && busqueda.contactoDirecto) {
        telefonoFiltro = busqueda.contactoDirecto.telefono_canonico;
    }

    const params = [codBunker];
    let sqlOtp = `
        SELECT id, telefono_canonico, otp_hash, salt, intentos, max_intentos, expires_at
        FROM public.portal_b2b_otp
        WHERE cliente_id = $1
          AND COALESCE(proposito, 'login') = 'login'
          AND usado = FALSE
          AND expires_at > NOW()
    `;
    if (telefonoFiltro) {
        params.push(telefonoFiltro);
        sqlOtp += ` AND telefono_canonico = $2`;
    }
    sqlOtp += ` ORDER BY id DESC LIMIT 1`;

    const resOtp = await dbPool.query(sqlOtp, params);
    if (resOtp.rows.length === 0) {
        throw crearHttpError(400, 'El código expiró o ya fue utilizado. Pedí un código nuevo por WhatsApp.');
    }

    const otpRow = resOtp.rows[0];
    if (otpRow.intentos >= otpRow.max_intentos) {
        await dbPool.query(`UPDATE public.portal_b2b_otp SET usado = TRUE, usado_en = NOW() WHERE id = $1`, [otpRow.id]);
        throw crearHttpError(400, 'Superaste la cantidad de intentos permitidos. Solicitá un nuevo código por WhatsApp.');
    }

    const coincide = verificarOtpHash(codeClean, otpRow.salt, otpRow.otp_hash);
    if (!coincide) {
        const nuevosIntentos = otpRow.intentos + 1;
        const agotado = nuevosIntentos >= otpRow.max_intentos;
        await dbPool.query(
            `UPDATE public.portal_b2b_otp
             SET intentos = $2,
                 usado = CASE WHEN $3 THEN TRUE ELSE usado END,
                 usado_en = CASE WHEN $3 THEN NOW() ELSE usado_en END
             WHERE id = $1`,
            [otpRow.id, nuevosIntentos, agotado]
        );
        const restantes = Math.max(0, otpRow.max_intentos - nuevosIntentos);
        throw crearHttpError(
            401,
            agotado
                ? 'Código incorrecto. Se agotaron los intentos; solicitá un código nuevo.'
                : `Código incorrecto. Te quedan ${restantes} intento${restantes === 1 ? '' : 's'}.`
        );
    }

    // Marcar consumido de inmediato (anti-replay) y revocar invitaciones viejas sin usar del cliente
    await dbPool.query(
        `UPDATE public.portal_b2b_otp SET usado = TRUE, usado_en = NOW() WHERE id = $1`,
        [otpRow.id]
    );
    await revocarInvitacionesPreviasCliente({
        dbPool,
        supabaseAdmin,
        clienteId: codBunker,
        motivo: 'PRIMER_LOGIN'
    }).catch(() => {});

    const modoLab = esModoLaboratorioBloqueadoB2B();
    if (modoLab || !supabaseAdmin) {
        const perfilLab = await construirPerfilLabCliente(dbPool, cli);
        return {
            success: true,
            modo_laboratorio: true,
            cliente_id: codBunker,
            nombre_empresa: nombreEmpresa,
            perfil_lab: perfilLab
        };
    }

    const redirectOrigin = req ? resolverRedirectOriginB2B(req) : getPortalB2BUrl();
    const { targetEmail } = await resolverOAsegurarAuthEmailProduccion({ dbPool, supabaseAdmin, cliRow: cli });
    const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
        type: 'magiclink',
        email: targetEmail,
        options: { redirectTo: `${redirectOrigin}/` }
    });

    if (linkErr || !linkData?.properties?.hashed_token) {
        throw crearHttpError(500, 'No se pudo iniciar la sesión en Supabase Auth.');
    }

    return {
        success: true,
        modo_laboratorio: false,
        cliente_id: codBunker,
        nombre_empresa: nombreEmpresa,
        token_hash: linkData.properties.hashed_token,
        verification_type: 'magiclink'
    };
}

/**
 * Consulta segura de estado de invitación (?t=xxxxxx o token completo) sin exponer datos sensibles.
 */
async function consultarEstadoInvitacionSegura({ dbPool, supabaseAdmin, tokenRaw }) {
    const clean = String(tokenRaw || '').trim().toLowerCase();
    if (!/^[a-f0-9]{6,64}$/.test(clean)) {
        return { success: true, estado: 'INEXISTENTE', cliente_id: null, nombre_empresa: null, expires_at: null };
    }

    const isShort = clean.length === 6;
    const resInv = await dbPool.query(
        isShort
            ? `SELECT i.cliente_id, i.usado, i.expires_at,
                      COALESCE(bc.razon_social, bc.cliente_nombre, i.cliente_id) AS nombre_empresa
               FROM public.portal_invitaciones i
               LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = i.cliente_id
               WHERE LOWER(i.token) LIKE ($1 || '%')
               ORDER BY i.id DESC
               LIMIT 1`
            : `SELECT i.cliente_id, i.usado, i.expires_at,
                      COALESCE(bc.razon_social, bc.cliente_nombre, i.cliente_id) AS nombre_empresa
               FROM public.portal_invitaciones i
               LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = i.cliente_id
               WHERE LOWER(i.token) = $1
               ORDER BY i.id DESC
               LIMIT 1`,
        [clean]
    );

    if (resInv.rows.length > 0) {
        const inv = resInv.rows[0];
        let yaActivo = Boolean(inv.usado);

        if (!yaActivo) {
            // Verificar si existe otra invitación ya consumida realmente en la BD local (ignorar REVOCADA/EXPIRADA)
            await asegurarEsquemaPortalInvitaciones(dbPool);
            const resUsada = await dbPool.query(
                `SELECT EXISTS (
                     SELECT 1 FROM public.portal_invitaciones
                     WHERE cliente_id = $1
                       AND usado = TRUE
                       AND COALESCE(motivo_cierre, 'ONBOARDING') NOT IN ('REVOCADA', 'EXPIRADA')
                 ) AS tiene_usada`,
                [inv.cliente_id]
            );
            yaActivo = Boolean(resUsada.rows[0]?.tiene_usada);
        }

        if (!yaActivo && !esModoLaboratorioBloqueadoB2B() && supabaseAdmin) {
            try {
                const { data: profRows } = await supabaseAdmin
                    .from('clientes_b2b_perfiles')
                    .select('id')
                    .eq('cliente_id', inv.cliente_id)
                    .limit(1);
                if (Array.isArray(profRows) && profRows.length > 0) {
                    yaActivo = true;
                }
            } catch (_) {}
        }

        if (yaActivo) {
            return {
                success: true,
                estado: 'USADO',
                cliente_id: inv.cliente_id,
                nombre_empresa: inv.nombre_empresa,
                expires_at: inv.expires_at
            };
        }

        if (inv.expires_at && new Date(inv.expires_at) <= new Date()) {
            return {
                success: true,
                estado: 'EXPIRADO',
                cliente_id: inv.cliente_id,
                nombre_empresa: inv.nombre_empresa,
                expires_at: inv.expires_at
            };
        }

        return {
            success: true,
            estado: 'ACTIVO',
            cliente_id: inv.cliente_id,
            nombre_empresa: inv.nombre_empresa,
            expires_at: inv.expires_at
        };
    }

    // Fallback a Supabase Cloud en Producción si la invitación se creó fuera de la base local
    if (!esModoLaboratorioBloqueadoB2B() && supabaseAdmin) {
        try {
            const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('obtener_estado_invitacion_b2b', {
                p_codigo: clean
            });
            if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
                const r = rpcData[0];
                return {
                    success: true,
                    estado: r.estado || 'INEXISTENTE',
                    cliente_id: r.cliente_id || null,
                    nombre_empresa: r.nombre_empresa || null,
                    expires_at: r.expires_at || null
                };
            }
        } catch (_) {}
    }

    return { success: true, estado: 'INEXISTENTE', cliente_id: null, nombre_empresa: null, expires_at: null };
}

/**
 * Resuelve la identidad del cliente autenticado vía Supabase Bearer JWT o sesión Lab.
 */
async function autenticarClientePortalDesdeReq({ req, supabaseAdmin }) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ') && !esModoLaboratorioBloqueadoB2B() && supabaseAdmin) {
        const token = authHeader.slice(7).trim();
        const { data: userData, error } = await supabaseAdmin.auth.getUser(token);
        if (error || !userData?.user) {
            throw crearHttpError(401, 'Sesión inválida o expirada.');
        }
        const cid = userData.user.app_metadata?.cliente_id || userData.user.user_metadata?.cliente_id;
        if (!cid) {
            throw crearHttpError(403, 'El usuario no posee un cliente B2B asociado.');
        }
        return cid;
    }

    if (esEntornoLaboratorioRuntime()) {
        const bodyOrQueryCid = req.body?.clienteId || req.body?.cliente_id || req.query?.clienteId || req.query?.cliente_id;
        if (bodyOrQueryCid) return String(bodyOrQueryCid).trim();
        if (req.lamdaUser) throw crearHttpError(400, 'Debe especificar clienteId en modo laboratorio.');
    }

    if (authHeader.startsWith('Bearer ') && supabaseAdmin && !esModoLaboratorioBloqueadoB2B()) {
        throw crearHttpError(401, 'No autorizado.');
    }

    // Permitir en desarrollo local cuando el Bearer JWT es de usuario real o sin cloud guard
    if (authHeader.startsWith('Bearer ') && supabaseAdmin) {
        try {
            const token = authHeader.slice(7).trim();
            const { data: userData } = await supabaseAdmin.auth.getUser(token);
            const cid = userData?.user?.app_metadata?.cliente_id || userData?.user?.user_metadata?.cliente_id;
            if (cid) return cid;
        } catch (_) {}
    }

    if (!esEntornoLaboratorioRuntime()) {
        throw crearHttpError(401, 'Se requiere sesión activa del Portal B2B.');
    }
    throw crearHttpError(400, 'Identificador de cliente requerido.');
}

async function listarContactosAutorizadosAutenticado({ dbPool, supabaseAdmin, req }) {
    const clienteId = await autenticarClientePortalDesdeReq({ req, supabaseAdmin });
    const busqueda = await buscarClienteYContactosPorIdentificador(dbPool, '', clienteId);
    if (!busqueda.cliente) {
        throw crearHttpError(404, 'Cliente no encontrado.');
    }
    return {
        success: true,
        cliente_id: busqueda.cliente.codigo_bunker_cliente,
        nombre_empresa: busqueda.cliente.razon_social || busqueda.cliente.cliente_nombre,
        contactos: busqueda.contactos.map(contactoPublicoSinTelefono)
    };
}

async function enviarAccesoAContactoAutorizado({ dbPool, supabaseAdmin, req, contactoId }) {
    const clienteId = await autenticarClientePortalDesdeReq({ req, supabaseAdmin });
    if (!contactoId) {
        throw crearHttpError(400, 'Seleccioná un contacto autorizado para enviar el acceso.');
    }
    return solicitarAccesoWhatsapp({
        dbPool,
        supabaseAdmin,
        identificador: '',
        contactoId,
        clienteIdExplicito: clienteId,
        ipOrigen: req.ip || req.headers['x-forwarded-for'] || '',
        req
    });
}

function hashResetToken(token) {
    return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

/**
 * Paso 1 Recuperación de Clave Segura (Server-Side):
 * Emite OTP de 4 dígitos con scrypt en portal_b2b_otp (proposito='pwd_reset') por WhatsApp o Email real.
 */
async function solicitarRecuperacionClave({
    dbPool,
    identificador,
    canal = 'whatsapp',
    contactoId = '',
    clienteIdExplicito = '',
    ipOrigen = ''
}) {
    await asegurarEsquemaPortalB2BOtp(dbPool);

    const canalClean = String(canal || 'whatsapp').trim().toLowerCase() === 'email' ? 'email' : 'whatsapp';
    const busqueda = await buscarClienteYContactosPorIdentificador(dbPool, identificador, clienteIdExplicito);

    if (busqueda.multiplesEmpresas && busqueda.multiplesEmpresas.length > 1) {
        return {
            success: true,
            requiere_seleccion_empresa: true,
            empresas: busqueda.multiplesEmpresas
        };
    }

    if (!busqueda.cliente) {
        const prospPendiente = await buscarProspectoPendientePorIdentificador(dbPool, identificador);
        if (prospPendiente) {
            throw crearErrorProspectoPendiente(prospPendiente);
        }
        throw crearHttpError(404, 'No encontramos una cuenta registrada con ese dato.', {
            code: 'CLIENTE_NO_ENCONTRADO'
        });
    }

    const cli = busqueda.cliente;
    const codBunker = cli.codigo_bunker_cliente;
    const nombreEmpresa = cli.razon_social || cli.cliente_nombre || codBunker;
    const contactosWa = busqueda.contactos || [];
    const emailsAutorizados = extraerEmailsAutorizadosCliente(cli);

    const canalesDisponibles = [];
    if (contactosWa.length > 0) canalesDisponibles.push('whatsapp');
    if (emailsAutorizados.length > 0) canalesDisponibles.push('email');

    let destinoKey = '';
    let destinoMascara = '';
    let contactoNombre = nombreEmpresa;
    let contactoIdResuelto = '';
    let telefonoCanonicoDb = '';

    if (canalClean === 'email') {
        if (emailsAutorizados.length === 0) {
            throw crearHttpError(400, 'Esta cuenta no tiene un correo electrónico real registrado. Elegí WhatsApp para recibir el código.');
        }
        const emailTarget = emailsAutorizados[0];
        destinoKey = emailTarget.email;
        destinoMascara = emailTarget.mascara;
        contactoNombre = emailTarget.nombre || nombreEmpresa;
        telefonoCanonicoDb = `email:${emailTarget.email}`;
    } else {
        if (contactosWa.length === 0) {
            if (emailsAutorizados.length > 0) {
                throw crearHttpError(400, 'Esta cuenta no tiene un WhatsApp autorizado. Elegí Correo Electrónico para recibir el código.');
            }
            throw crearHttpError(400, 'Esta cuenta no posee contactos autorizados configurados. Comunicate con LAMDA.');
        }

        let elegido = null;
        if (contactoId) {
            elegido = contactosWa.find(c => c.contacto_id === String(contactoId).trim()) || null;
        } else if (busqueda.matchPorTelefono && busqueda.contactoDirecto) {
            elegido = busqueda.contactoDirecto;
        } else if (contactosWa.length === 1) {
            elegido = contactosWa[0];
        } else {
            return {
                success: true,
                requiere_seleccion_contacto: true,
                cliente_id: codBunker,
                nombre_empresa: nombreEmpresa,
                canales_disponibles: canalesDisponibles,
                email_mascara: emailsAutorizados[0]?.mascara || '',
                contactos: contactosWa.map(contactoPublicoSinTelefono)
            };
        }

        if (!elegido) {
            throw crearHttpError(400, 'El contacto seleccionado no está autorizado para esta cuenta.');
        }

        destinoKey = elegido.telefono_canonico;
        destinoMascara = elegido.mascara;
        contactoNombre = elegido.nombre;
        contactoIdResuelto = elegido.contacto_id;
        telefonoCanonicoDb = elegido.telefono_canonico;
    }

    // Rate limit por destino
    const rlRes = await dbPool.query(
        `SELECT COUNT(*)::int AS total,
                EXTRACT(EPOCH FROM (NOW() - MAX(created_at)))::int AS segundos_desde_ultimo
         FROM public.portal_b2b_otp
         WHERE telefono_canonico = $1
           AND proposito = 'pwd_reset'
           AND created_at > (NOW() - ($2::int * INTERVAL '1 minute'))`,
        [telefonoCanonicoDb, RATE_LIMIT_VENTANA_MIN]
    );
    const totalVentana = rlRes.rows[0]?.total || 0;
    const segsUltimo = rlRes.rows[0]?.segundos_desde_ultimo;
    if (segsUltimo !== null && segsUltimo !== undefined && segsUltimo < RATE_LIMIT_COOLDOWN_SEG) {
        const espera = RATE_LIMIT_COOLDOWN_SEG - segsUltimo;
        throw crearHttpError(429, `Esperá ${espera} segundos antes de solicitar otro código.`, { retryAfterSeconds: espera });
    }
    if (totalVentana >= RATE_LIMIT_MAX_EN_VENTANA) {
        throw crearHttpError(429, 'Alcanzaste el límite de envíos recientes. Esperá unos minutos e intentá nuevamente.');
    }

    // Invalidar OTPs de reset previos del mismo cliente/destino
    await dbPool.query(
        `UPDATE public.portal_b2b_otp
         SET usado = TRUE, usado_en = NOW()
         WHERE cliente_id = $1 AND proposito = 'pwd_reset' AND usado = FALSE`,
        [codBunker]
    );

    const otpCode = String(crypto.randomInt(1000, 10000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashearOtp(otpCode, salt);
    const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000);

    await dbPool.query(
        `INSERT INTO public.portal_b2b_otp
         (cliente_id, telefono_canonico, contacto_nombre, otp_hash, salt, canal, proposito, destino_contacto, ip_origen, max_intentos, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'pwd_reset', $7, $8, $9, $10)`,
        [
            codBunker,
            telefonoCanonicoDb,
            contactoNombre,
            otpHash,
            salt,
            canalClean,
            destinoKey,
            String(ipOrigen || '').slice(0, 80) || null,
            OTP_MAX_INTENTOS,
            expiresAt
        ]
    );

    const esLab = esEntornoLaboratorioRuntime();
    let simulado = esLab;

    if (canalClean === 'whatsapp') {
        const mensajeTexto =
            `🔑 *Recuperar Contraseña — Portal B2B LAMDA*\n` +
            `Tu código de verificación de 4 dígitos es: *${otpCode}*\n\n` +
            `_Válido por ${OTP_TTL_MINUTES} minutos. Si no lo pediste, ignorá este mensaje._`;
        const envioWa = await despacharMensajeWhatsappSeguro({
            telefonoCanonico: destinoKey,
            mensajeTexto
        });
        simulado = Boolean(envioWa.simulated);
    } else if (!esLab) {
        const emailService = require('../../facturacion/services/emailService');
        const resMail = await emailService.enviarEmail({
            to: destinoKey,
            subject: `Código de verificación Portal B2B: ${otpCode}`,
            htmlBody: `
                <div style="font-family: Arial, sans-serif; max-width: 500px; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background-color: #ffffff; margin: 0 auto;">
                  <h2 style="color: #4f46e5; margin: 0 0 8px 0;">Portal B2B LAMDA</h2>
                  <p style="font-size: 14px; color: #334155;">Hola <b>${nombreEmpresa}</b>, tu código de 4 dígitos para restablecer la contraseña es:</p>
                  <div style="text-align: center; margin: 22px 0;">
                    <span style="font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #4f46e5; background: #e0e7ff; padding: 12px 24px; border-radius: 10px; display: inline-block;">${otpCode}</span>
                  </div>
                  <p style="font-size: 12px; color: #64748b; text-align: center;">Válido por ${OTP_TTL_MINUTES} minutos. Si no solicitaste este código, ignorá este correo.</p>
                </div>
            `
        });
        if (!resMail || !resMail.success) {
            throw crearHttpError(503, 'No pudimos enviar el correo en este momento. Probá con WhatsApp.');
        }
        simulado = false;
    }

    return {
        success: true,
        enviado: true,
        cliente_id: codBunker,
        nombre_empresa: nombreEmpresa,
        canal: canalClean,
        contacto_id: contactoIdResuelto,
        destino_mascara: destinoMascara,
        canales_disponibles: canalesDisponibles,
        email_mascara: emailsAutorizados[0]?.mascara || '',
        expires_in_seconds: OTP_TTL_MINUTES * 60,
        modo_laboratorio: esLab,
        simulado
    };
}

/**
 * Paso 2 Recuperación de Clave Segura (Server-Side):
 * Verifica el código de 4 dígitos y emite un reset_token efímero de un solo uso (10 min).
 */
async function verificarOtpRecuperacionClave({
    dbPool,
    clienteId = '',
    identificador = '',
    codigo = ''
}) {
    await asegurarEsquemaPortalB2BOtp(dbPool);

    const codeClean = String(codigo || '').replace(/\D/g, '').trim();
    if (!/^\d{4}$/.test(codeClean)) {
        throw crearHttpError(400, 'Ingresá el código numérico de 4 dígitos.');
    }

    const busqueda = await buscarClienteYContactosPorIdentificador(dbPool, identificador, clienteId);
    if (!busqueda.cliente) {
        throw crearHttpError(404, 'No pudimos identificar la cuenta del cliente.');
    }

    const codBunker = busqueda.cliente.codigo_bunker_cliente;
    const nombreEmpresa = busqueda.cliente.razon_social || busqueda.cliente.cliente_nombre || codBunker;

    const resOtp = await dbPool.query(
        `SELECT id, otp_hash, salt, intentos, max_intentos, expires_at
         FROM public.portal_b2b_otp
         WHERE cliente_id = $1
           AND proposito = 'pwd_reset'
           AND usado = FALSE
           AND expires_at > NOW()
         ORDER BY id DESC
         LIMIT 1`,
        [codBunker]
    );
    if (resOtp.rows.length === 0) {
        throw crearHttpError(400, 'El código expiró o ya fue utilizado. Solicitá uno nuevo.');
    }

    const otpRow = resOtp.rows[0];
    if (otpRow.intentos >= otpRow.max_intentos) {
        await dbPool.query(`UPDATE public.portal_b2b_otp SET usado = TRUE, usado_en = NOW() WHERE id = $1`, [otpRow.id]);
        throw crearHttpError(400, 'Superaste el máximo de intentos. Solicitá un nuevo código.');
    }

    const coincide = verificarOtpHash(codeClean, otpRow.salt, otpRow.otp_hash);
    if (!coincide) {
        const nuevosIntentos = otpRow.intentos + 1;
        const agotado = nuevosIntentos >= otpRow.max_intentos;
        await dbPool.query(
            `UPDATE public.portal_b2b_otp
             SET intentos = $2,
                 usado = CASE WHEN $3 THEN TRUE ELSE usado END,
                 usado_en = CASE WHEN $3 THEN NOW() ELSE usado_en END
             WHERE id = $1`,
            [otpRow.id, nuevosIntentos, agotado]
        );
        const restantes = Math.max(0, otpRow.max_intentos - nuevosIntentos);
        throw crearHttpError(
            401,
            agotado
                ? 'Código incorrecto. Se agotaron los intentos; solicitá uno nuevo.'
                : `Código incorrecto. Te quedan ${restantes} intento${restantes === 1 ? '' : 's'}.`
        );
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = hashResetToken(resetToken);
    const resetExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await dbPool.query(
        `UPDATE public.portal_b2b_otp
         SET usado = TRUE,
             usado_en = NOW(),
             reset_token_hash = $2,
             reset_expires_at = $3,
             reset_usado = FALSE
         WHERE id = $1`,
        [otpRow.id, resetTokenHash, resetExpiresAt]
    );

    return {
        success: true,
        cliente_id: codBunker,
        nombre_empresa: nombreEmpresa,
        reset_token: resetToken,
        expires_in_seconds: 600
    };
}

/**
 * Paso 3 Recuperación de Clave Segura (Server-Side):
 * Consume atómicamente reset_token y actualiza la contraseña en Supabase Auth (Producción) o simula en Laboratorio.
 */
async function confirmarNuevaClaveRecuperacion({
    dbPool,
    supabaseAdmin,
    resetToken,
    password,
    req = null
}) {
    await asegurarEsquemaPortalB2BOtp(dbPool);

    const tokenClean = String(resetToken || '').trim().toLowerCase();
    const passClean = String(password || '');

    if (!/^[a-f0-9]{64}$/.test(tokenClean)) {
        throw crearHttpError(400, 'Token de recuperación inválido o expirado.');
    }
    if (passClean.length < 6) {
        throw crearHttpError(400, 'La nueva contraseña debe tener al menos 6 caracteres.');
    }

    const tokenHash = hashResetToken(tokenClean);
    const consumeRes = await dbPool.query(
        `UPDATE public.portal_b2b_otp
         SET reset_usado = TRUE
         WHERE reset_token_hash = $1
           AND proposito = 'pwd_reset'
           AND usado = TRUE
           AND reset_usado = FALSE
           AND reset_expires_at > NOW()
         RETURNING id, cliente_id`,
        [tokenHash]
    );

    if (consumeRes.rows.length === 0) {
        throw crearHttpError(400, 'El enlace de cambio de contraseña expiró o ya fue utilizado. Iniciá el proceso nuevamente.');
    }

    const codBunker = consumeRes.rows[0].cliente_id;
    const resCli = await dbPool.query(`${SQL_SELECT_BUNKER_BASE} AND UPPER(bc.codigo_bunker_cliente) = $1 LIMIT 1`, [codBunker.toUpperCase()]);
    const cli = resCli.rows[0];
    if (!cli) {
        throw crearHttpError(404, 'Cliente no encontrado.');
    }
    const nombreEmpresa = cli.razon_social || cli.cliente_nombre || codBunker;

    const modoLab = esModoLaboratorioBloqueadoB2B();
    if (modoLab || !supabaseAdmin) {
        const emailLab = sanitizarEmailReal(cli.email_portal) || `${codBunker.toLowerCase()}@lamdaclientes.com`;
        await revocarInvitacionesPreviasCliente({ dbPool, clienteId: codBunker, motivo: 'PRIMER_LOGIN' }).catch(() => {});
        return {
            success: true,
            modo_laboratorio: true,
            cliente_id: codBunker,
            nombre_empresa: nombreEmpresa,
            email_login: emailLab,
            message: 'Contraseña actualizada correctamente (simulación de Laboratorio).'
        };
    }

    const { targetEmail } = await resolverOAsegurarAuthEmailProduccion({ dbPool, supabaseAdmin, cliRow: cli });
    const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
    const authUser = (usersData?.users || []).find(u =>
        u.app_metadata?.cliente_id === codBunker ||
        (targetEmail && u.email?.toLowerCase() === targetEmail)
    );

    if (!authUser) {
        throw crearHttpError(500, 'No se pudo localizar el usuario en el motor de autenticación.');
    }

    const { error: updErr } = await supabaseAdmin.auth.admin.updateUserById(authUser.id, {
        password: passClean,
        email_confirm: true
    });
    if (updErr) {
        throw crearHttpError(500, updErr.message || 'No se pudo actualizar la contraseña.');
    }

    await revocarInvitacionesPreviasCliente({
        dbPool,
        supabaseAdmin,
        clienteId: codBunker,
        motivo: 'PRIMER_LOGIN'
    }).catch(() => {});

    let tokenHashMagic = null;
    try {
        const redirectOrigin = req ? resolverRedirectOriginB2B(req) : getPortalB2BUrl();
        const { data: linkData } = await supabaseAdmin.auth.admin.generateLink({
            type: 'magiclink',
            email: authUser.email || targetEmail,
            options: { redirectTo: `${redirectOrigin}/` }
        });
        if (linkData?.properties?.hashed_token) {
            tokenHashMagic = linkData.properties.hashed_token;
        }
    } catch (_) {}

    return {
        success: true,
        modo_laboratorio: false,
        cliente_id: codBunker,
        nombre_empresa: nombreEmpresa,
        email_login: authUser.email || targetEmail,
        token_hash: tokenHashMagic,
        verification_type: 'magiclink',
        message: 'Contraseña actualizada con éxito.'
    };
}

module.exports = {
    esEntornoLaboratorioRuntime,
    despacharMensajeWhatsappSeguro,
    asegurarEsquemaPortalB2BOtp,
    extraerContactosWhatsappAutorizados,
    extraerEmailsAutorizadosCliente,
    buscarClienteYContactosPorIdentificador,
    buscarProspectoPendientePorIdentificador,
    solicitarAccesoWhatsapp,
    verificarAccesoWhatsapp,
    solicitarRecuperacionClave,
    verificarOtpRecuperacionClave,
    confirmarNuevaClaveRecuperacion,
    consultarEstadoInvitacionSegura,
    listarContactosAutorizadosAutenticado,
    enviarAccesoAContactoAutorizado
};
