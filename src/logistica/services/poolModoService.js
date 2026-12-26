'use strict';

/**
 * Servicio de configuración de modo de operación ("PROXIMAMENTE" | "ACTIVO")
 * y captura del Termómetro de Interés B2B para Pool Mayorista.
 */

const { esModoLaboratorioPool } = require('./poolAuthService');

const MODOS_VALIDOS = new Set(['PROXIMAMENTE', 'PILOTO_CONTROLADO', 'ACTIVO']);
const VOTOS_VALIDOS = new Set(['INTERESADO', 'NO_INTERESADO']);
const FILTROS_VALIDOS = new Set(['TODOS', 'INTERESADO', 'CON_COMENTARIO', 'NO_INTERESADO', 'SIN_VOTAR', 'PILOTO']);
const ORIGENES_PILOTO_VALIDOS = new Set([
    'MANUAL',
    'TERMOMETRO_INTERES',
    'SEED_LAB',
    'PASE_NOMINAL_POOL',
    'AUTO_CUIT_POOL',
    'ALTA_DIFERIDA_POOL'
]);

let esquemaAsegurado = false;
let promesaEsquema = null;

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

function detectarDispositivo(userAgent = '') {
    const ua = String(userAgent || '');
    return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i.test(ua)
        ? 'MOVIL'
        : 'PC';
}

async function asegurarTablasModoInteres(db) {
    if (esquemaAsegurado) return;
    if (promesaEsquema) return promesaEsquema;

    promesaEsquema = (async () => {
        await db.query(`
            CREATE TABLE IF NOT EXISTS public.pool_configuracion (
                id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
                modo_operacion TEXT NOT NULL DEFAULT 'PROXIMAMENTE' CHECK (modo_operacion IN ('PROXIMAMENTE', 'PILOTO_CONTROLADO', 'ACTIVO')),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_by_usuario_id INTEGER,
                updated_by_nombre TEXT,
                nota_cambio TEXT
            );

            CREATE TABLE IF NOT EXISTS public.pool_clientes_piloto (
                id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
                bunker_cliente_id INTEGER NOT NULL UNIQUE REFERENCES public.bunker_clientes(id) ON DELETE CASCADE,
                codigo_bunker_cliente TEXT NOT NULL,
                razon_social TEXT,
                habilitado BOOLEAN NOT NULL DEFAULT TRUE,
                origen TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origen IN ('MANUAL', 'TERMOMETRO_INTERES', 'SEED_LAB', 'PASE_NOMINAL_POOL', 'AUTO_CUIT_POOL', 'ALTA_DIFERIDA_POOL')),
                nota TEXT,
                habilitado_por_usuario_id INTEGER,
                habilitado_por_nombre TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_pool_clientes_piloto_activos
                ON public.pool_clientes_piloto (bunker_cliente_id)
                WHERE habilitado = TRUE;

            CREATE TABLE IF NOT EXISTS public.pool_interes_clientes (
                id SERIAL PRIMARY KEY,
                bunker_cliente_id INTEGER NOT NULL UNIQUE REFERENCES public.bunker_clientes(id) ON DELETE CASCADE,
                codigo_bunker_cliente TEXT NOT NULL,
                razon_social TEXT,
                email_usuario_portal TEXT,
                cantidad_visitas INTEGER NOT NULL DEFAULT 1,
                primera_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                ultima_vista_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                voto TEXT CHECK (voto IS NULL OR voto IN ('INTERESADO', 'NO_INTERESADO')),
                voto_at TIMESTAMPTZ,
                voto_updated_at TIMESTAMPTZ,
                origen_dispositivo TEXT CHECK (origen_dispositivo IS NULL OR origen_dispositivo IN ('MOVIL', 'PC')),
                ultimo_user_agent TEXT,
                comentario TEXT,
                comentario_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            ALTER TABLE public.pool_interes_clientes
                ADD COLUMN IF NOT EXISTS comentario TEXT,
                ADD COLUMN IF NOT EXISTS comentario_at TIMESTAMPTZ;

            CREATE INDEX IF NOT EXISTS idx_pool_interes_clientes_voto
                ON public.pool_interes_clientes (voto);

            CREATE INDEX IF NOT EXISTS idx_pool_interes_clientes_ultima_vista
                ON public.pool_interes_clientes (ultima_vista_at DESC);
        `);

        const modoInicial = esModoLaboratorioPool() ? 'ACTIVO' : 'PROXIMAMENTE';
        await db.query(
            `INSERT INTO public.pool_configuracion (id, modo_operacion, updated_by_nombre, nota_cambio)
             VALUES (1, $1, 'Sistema LAMDA', 'Inicialización automática por entorno')
             ON CONFLICT (id) DO NOTHING`,
            [modoInicial]
        );
        esquemaAsegurado = true;
    })().finally(() => {
        promesaEsquema = null;
    });

    return promesaEsquema;
}

const ESCALA_COMISION_LAMDA_DEFAULT = [
    { min_cajas: 1, max_cajas: 2, comision_pct: 10 },
    { min_cajas: 3, max_cajas: 5, comision_pct: 8 },
    { min_cajas: 6, max_cajas: null, comision_pct: 6 }
];

function formatearConfig(row) {
    const modo = MODOS_VALIDOS.has(row?.modo_operacion) ? row.modo_operacion : 'PROXIMAMENTE';
    let escalaDef = row?.escala_comision_lamda_default_json;
    if (typeof escalaDef === 'string') {
        try { escalaDef = JSON.parse(escalaDef); } catch { escalaDef = ESCALA_COMISION_LAMDA_DEFAULT; }
    }
    if (!Array.isArray(escalaDef) || escalaDef.length === 0) {
        escalaDef = ESCALA_COMISION_LAMDA_DEFAULT;
    }
    return {
        modo_operacion: modo,
        es_proximamente: modo === 'PROXIMAMENTE',
        es_piloto_controlado: modo === 'PILOTO_CONTROLADO',
        es_activo_general: modo === 'ACTIVO',
        es_laboratorio: esModoLaboratorioPool(),
        deposito_lamda: {
            direccion: row?.deposito_lamda_direccion || 'Av. 19 N° 406, La Plata, Buenos Aires',
            lat: row?.deposito_lamda_lat !== undefined && row?.deposito_lamda_lat !== null ? Number(row.deposito_lamda_lat) : -34.9185940,
            lng: row?.deposito_lamda_lng !== undefined && row?.deposito_lamda_lng !== null ? Number(row.deposito_lamda_lng) : -57.9717865,
            horario_recepcion: row?.deposito_lamda_horario_recepcion || 'Lunes a Viernes de 08:00 a 15:00 hs',
            referencia_acceso: row?.deposito_lamda_referencia_acceso || 'Depósito central LAMDA · Av. 19 entre 40 y 41 (descarga directa en portón)'
        },
        escala_comision_lamda_default: escalaDef,
        updated_at: row?.updated_at || null,
        updated_by_usuario_id: row?.updated_by_usuario_id ? Number(row.updated_by_usuario_id) : null,
        updated_by_nombre: row?.updated_by_nombre || 'Sistema LAMDA',
        nota_cambio: row?.nota_cambio || null
    };
}

async function actualizarConfiguracionOperativaPool(db, payload = {}, actor = {}) {
    await asegurarTablasModoInteres(db);
    const PoolOla1 = require('./poolOla1Service');
    const dir = payload.deposito_lamda_direccion !== undefined ? String(payload.deposito_lamda_direccion || '').trim() : null;
    const lat = payload.deposito_lamda_lat !== undefined && payload.deposito_lamda_lat !== '' && payload.deposito_lamda_lat !== null
        ? Number(payload.deposito_lamda_lat)
        : null;
    const lng = payload.deposito_lamda_lng !== undefined && payload.deposito_lamda_lng !== '' && payload.deposito_lamda_lng !== null
        ? Number(payload.deposito_lamda_lng)
        : null;
    const horario = payload.deposito_lamda_horario_recepcion !== undefined ? String(payload.deposito_lamda_horario_recepcion || '').trim() : null;
    const ref = payload.deposito_lamda_referencia_acceso !== undefined ? String(payload.deposito_lamda_referencia_acceso || '').trim() : null;

    let escalaJson = null;
    if (payload.escala_comision_lamda_default_json !== undefined || payload.escala_comision_lamda_default !== undefined) {
        const rawEsc = payload.escala_comision_lamda_default_json ?? payload.escala_comision_lamda_default;
        const norm = PoolOla1.normalizarEscalaComisionLamda(rawEsc);
        if (norm.length === 0) {
            throw crearErrorHttp(400, 'Indicá al menos un tramo válido para la escala de gestión LAMDA.');
        }
        escalaJson = JSON.stringify(norm);
    }

    const res = await db.query(
        `UPDATE public.pool_configuracion
         SET deposito_lamda_direccion = COALESCE(NULLIF($1, ''), deposito_lamda_direccion),
             deposito_lamda_lat = COALESCE($2, deposito_lamda_lat),
             deposito_lamda_lng = COALESCE($3, deposito_lamda_lng),
             deposito_lamda_horario_recepcion = COALESCE(NULLIF($4, ''), deposito_lamda_horario_recepcion),
             deposito_lamda_referencia_acceso = COALESCE(NULLIF($5, ''), deposito_lamda_referencia_acceso),
             escala_comision_lamda_default_json = COALESCE($6::jsonb, escala_comision_lamda_default_json),
             updated_at = NOW(),
             updated_by_usuario_id = $7,
             updated_by_nombre = $8
         WHERE id = 1
         RETURNING *`,
        [
            dir,
            Number.isFinite(lat) ? lat : null,
            Number.isFinite(lng) ? lng : null,
            horario,
            ref,
            escalaJson,
            actor?.id ? Number(actor.id) : null,
            String(actor?.usuario || 'Operador LAMDA').slice(0, 140)
        ]
    );
    return formatearConfig(res.rows[0]);
}

async function esClientePilotoHabilitado(db, bunkerClienteId) {
    if (!bunkerClienteId) return false;
    await asegurarTablasModoInteres(db);
    const res = await db.query(
        `SELECT habilitado FROM public.pool_clientes_piloto WHERE bunker_cliente_id = $1 LIMIT 1`,
        [Number(bunkerClienteId)]
    );
    return Boolean(res.rows[0]?.habilitado === true);
}

async function resolverAccesoModuloParaClienteB2B(db, bunkerClienteId) {
    const cfg = await obtenerConfiguracionModoPool(db);
    const esPiloto = bunkerClienteId ? await esClientePilotoHabilitado(db, bunkerClienteId) : false;

    if (cfg.modo_operacion === 'ACTIVO') {
        return {
            modo_sistema_real: 'ACTIVO',
            modo_efectivo_cliente: 'ACTIVO',
            es_proximamente: false,
            es_piloto_controlado: false,
            es_cliente_piloto: esPiloto,
            configuracion: cfg
        };
    }

    if (cfg.modo_operacion === 'PILOTO_CONTROLADO') {
        return {
            modo_sistema_real: 'PILOTO_CONTROLADO',
            modo_efectivo_cliente: esPiloto ? 'ACTIVO' : 'PROXIMAMENTE',
            es_proximamente: !esPiloto,
            es_piloto_controlado: true,
            es_cliente_piloto: esPiloto,
            configuracion: cfg
        };
    }

    return {
        modo_sistema_real: 'PROXIMAMENTE',
        modo_efectivo_cliente: 'PROXIMAMENTE',
        es_proximamente: true,
        es_piloto_controlado: false,
        es_cliente_piloto: esPiloto,
        configuracion: cfg
    };
}

async function toggleClientePilotoPool(db, {
    bunkerClienteId,
    habilitado = true,
    origen = 'MANUAL',
    nota = '',
    usuarioId = null,
    usuarioNombre = 'Operador LAMDA'
}) {
    await asegurarTablasModoInteres(db);
    const cid = Number(bunkerClienteId);
    if (!Number.isInteger(cid) || cid <= 0) {
        throw crearErrorHttp(400, 'bunker_cliente_id inválido.');
    }
    const cliRes = await db.query(
        `SELECT id, codigo_bunker_cliente, razon_social, cliente_nombre
         FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
        [cid]
    );
    if (cliRes.rowCount === 0) {
        throw crearErrorHttp(404, 'Cliente Búnker no encontrado.');
    }
    const cli = cliRes.rows[0];
    const origenNorm = ORIGENES_PILOTO_VALIDOS.has(String(origen || '').trim().toUpperCase())
        ? String(origen).trim().toUpperCase()
        : 'MANUAL';

    const res = await db.query(
        `INSERT INTO public.pool_clientes_piloto (
            bunker_cliente_id, codigo_bunker_cliente, razon_social,
            habilitado, origen, nota, habilitado_por_usuario_id, habilitado_por_nombre,
            created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW())
        ON CONFLICT (bunker_cliente_id) DO UPDATE SET
            codigo_bunker_cliente = EXCLUDED.codigo_bunker_cliente,
            razon_social = COALESCE(EXCLUDED.razon_social, public.pool_clientes_piloto.razon_social),
            habilitado = EXCLUDED.habilitado,
            origen = CASE WHEN EXCLUDED.habilitado THEN EXCLUDED.origen ELSE public.pool_clientes_piloto.origen END,
            nota = COALESCE(NULLIF(EXCLUDED.nota, ''), public.pool_clientes_piloto.nota),
            habilitado_por_usuario_id = EXCLUDED.habilitado_por_usuario_id,
            habilitado_por_nombre = EXCLUDED.habilitado_por_nombre,
            updated_at = NOW()
        RETURNING *`,
        [
            cid,
            String(cli.codigo_bunker_cliente || `ID-${cid}`).trim(),
            String(cli.razon_social || cli.cliente_nombre || '').trim() || null,
            Boolean(habilitado),
            origenNorm,
            String(nota || '').trim().slice(0, 300) || null,
            usuarioId ? Number(usuarioId) : null,
            String(usuarioNombre || 'Operador LAMDA').slice(0, 140)
        ]
    );
    return res.rows[0];
}

async function listarClientesPilotoPool(db) {
    await asegurarTablasModoInteres(db);
    const res = await db.query(
        `SELECT pcp.*, bc.cliente_nombre, bc.cuit_cuil, bc.condicion_iva,
                bc.whatsapp_facturas, bc.email_portal, bc.email_facturas
         FROM public.pool_clientes_piloto pcp
         LEFT JOIN public.bunker_clientes bc ON bc.id = pcp.bunker_cliente_id
         ORDER BY pcp.habilitado DESC, pcp.updated_at DESC`
    );
    return res.rows;
}

async function obtenerConfiguracionModoPool(db) {
    await asegurarTablasModoInteres(db);
    const res = await db.query(`SELECT * FROM public.pool_configuracion WHERE id = 1 LIMIT 1`);
    return formatearConfig(res.rows[0]);
}

async function actualizarModoOperacionPool(db, {
    modoOperacion,
    usuarioId = null,
    usuarioNombre = 'Operador LAMDA',
    nota = ''
}) {
    await asegurarTablasModoInteres(db);
    const modoNorm = String(modoOperacion || '').trim().toUpperCase();
    if (!MODOS_VALIDOS.has(modoNorm)) {
        throw crearErrorHttp(400, `Modo inválido (${modoNorm}). Debe ser PROXIMAMENTE, PILOTO_CONTROLADO o ACTIVO.`);
    }

    const res = await db.query(
        `UPDATE public.pool_configuracion
         SET modo_operacion = $1,
             updated_at = NOW(),
             updated_by_usuario_id = $2,
             updated_by_nombre = $3,
             nota_cambio = $4
         WHERE id = 1
         RETURNING *`,
        [
            modoNorm,
            usuarioId ? Number(usuarioId) : null,
            String(usuarioNombre || 'Operador LAMDA').slice(0, 140),
            String(nota || '').trim().slice(0, 300) || null
        ]
    );
    return formatearConfig(res.rows[0]);
}

function formatearFilaInteres(row) {
    if (!row) return null;
    return {
        id: Number(row.id),
        bunker_cliente_id: Number(row.bunker_cliente_id),
        codigo_bunker_cliente: row.codigo_bunker_cliente,
        razon_social: row.razon_social || null,
        email_usuario_portal: row.email_usuario_portal || null,
        cantidad_visitas: Number(row.cantidad_visitas || 0),
        primera_vista_at: row.primera_vista_at,
        ultima_vista_at: row.ultima_vista_at,
        voto: row.voto || null,
        voto_at: row.voto_at || null,
        voto_updated_at: row.voto_updated_at || null,
        comentario: row.comentario || null,
        comentario_at: row.comentario_at || null,
        origen_dispositivo: row.origen_dispositivo || null,
        es_cliente_piloto: Boolean(row.es_cliente_piloto)
    };
}

async function obtenerInteresCliente(db, bunkerClienteId) {
    await asegurarTablasModoInteres(db);
    const res = await db.query(
        `SELECT * FROM public.pool_interes_clientes WHERE bunker_cliente_id = $1 LIMIT 1`,
        [Number(bunkerClienteId)]
    );
    return formatearFilaInteres(res.rows[0] || null);
}

function extraerIdentidadClienteInteres(cliente, user, userAgent) {
    const codigo = String(cliente?.codigo_bunker_cliente || cliente?.id || '').trim() || `ID-${cliente?.id}`;
    const razon = String(cliente?.razon_social || cliente?.cliente_nombre || '').trim().slice(0, 200) || null;
    const email = String(user?.email || cliente?.email_portal || cliente?.email_facturas || '').trim().slice(0, 180) || null;
    const dispositivo = detectarDispositivo(userAgent);
    const uaClean = String(userAgent || '').trim().slice(0, 300) || null;
    return { codigo, razon, email, dispositivo, uaClean };
}

async function registrarVisitaInteresCliente(db, { cliente, user = null, userAgent = '' }) {
    await asegurarTablasModoInteres(db);
    const { codigo, razon, email, dispositivo, uaClean } = extraerIdentidadClienteInteres(cliente, user, userAgent);

    const res = await db.query(
        `INSERT INTO public.pool_interes_clientes (
            bunker_cliente_id, codigo_bunker_cliente, razon_social, email_usuario_portal,
            cantidad_visitas, primera_vista_at, ultima_vista_at,
            origen_dispositivo, ultimo_user_agent, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 1, NOW(), NOW(), $5, $6, NOW(), NOW())
        ON CONFLICT (bunker_cliente_id) DO UPDATE SET
            codigo_bunker_cliente = EXCLUDED.codigo_bunker_cliente,
            razon_social = COALESCE(EXCLUDED.razon_social, public.pool_interes_clientes.razon_social),
            email_usuario_portal = COALESCE(EXCLUDED.email_usuario_portal, public.pool_interes_clientes.email_usuario_portal),
            cantidad_visitas = CASE
                WHEN public.pool_interes_clientes.ultima_vista_at < NOW() - INTERVAL '10 seconds'
                    THEN public.pool_interes_clientes.cantidad_visitas + 1
                ELSE public.pool_interes_clientes.cantidad_visitas
            END,
            ultima_vista_at = NOW(),
            origen_dispositivo = EXCLUDED.origen_dispositivo,
            ultimo_user_agent = COALESCE(EXCLUDED.ultimo_user_agent, public.pool_interes_clientes.ultimo_user_agent),
            updated_at = NOW()
        RETURNING *`,
        [Number(cliente.id), codigo, razon, email, dispositivo, uaClean]
    );
    return formatearFilaInteres(res.rows[0]);
}

async function registrarVotoInteresCliente(db, { cliente, user = null, voto = 'INTERESADO', comentario = undefined, userAgent = '' }) {
    await asegurarTablasModoInteres(db);
    const tieneComentarioParam = comentario !== undefined;
    const votoRaw = voto || (tieneComentarioParam ? 'INTERESADO' : '');
    const votoNorm = String(votoRaw || '').trim().toUpperCase();
    if (!VOTOS_VALIDOS.has(votoNorm)) {
        throw crearErrorHttp(400, 'Voto inválido. Debe ser INTERESADO o NO_INTERESADO.');
    }

    const comentarioLimpio = tieneComentarioParam
        ? (String(comentario || '').trim().slice(0, 400) || null)
        : null;

    const { codigo, razon, email, dispositivo, uaClean } = extraerIdentidadClienteInteres(cliente, user, userAgent);

    const res = await db.query(
        `INSERT INTO public.pool_interes_clientes (
            bunker_cliente_id, codigo_bunker_cliente, razon_social, email_usuario_portal,
            cantidad_visitas, primera_vista_at, ultima_vista_at,
            voto, voto_at, voto_updated_at,
            comentario, comentario_at,
            origen_dispositivo, ultimo_user_agent, created_at, updated_at
        ) VALUES (
            $1, $2, $3, $4,
            1, NOW(), NOW(),
            $5, NOW(), NOW(),
            CASE WHEN $8::boolean THEN $9::text ELSE NULL END,
            CASE WHEN $8::boolean AND $9::text IS NOT NULL THEN NOW() ELSE NULL END,
            $6, $7, NOW(), NOW()
        )
        ON CONFLICT (bunker_cliente_id) DO UPDATE SET
            codigo_bunker_cliente = EXCLUDED.codigo_bunker_cliente,
            razon_social = COALESCE(EXCLUDED.razon_social, public.pool_interes_clientes.razon_social),
            email_usuario_portal = COALESCE(EXCLUDED.email_usuario_portal, public.pool_interes_clientes.email_usuario_portal),
            ultima_vista_at = NOW(),
            voto = EXCLUDED.voto,
            voto_at = COALESCE(public.pool_interes_clientes.voto_at, NOW()),
            voto_updated_at = NOW(),
            comentario = CASE
                WHEN $8::boolean THEN $9::text
                ELSE public.pool_interes_clientes.comentario
            END,
            comentario_at = CASE
                WHEN $8::boolean AND $9::text IS NOT NULL THEN NOW()
                WHEN $8::boolean AND $9::text IS NULL THEN NULL
                ELSE public.pool_interes_clientes.comentario_at
            END,
            origen_dispositivo = EXCLUDED.origen_dispositivo,
            ultimo_user_agent = COALESCE(EXCLUDED.ultimo_user_agent, public.pool_interes_clientes.ultimo_user_agent),
            updated_at = NOW()
        RETURNING *`,
        [Number(cliente.id), codigo, razon, email, votoNorm, dispositivo, uaClean, tieneComentarioParam, comentarioLimpio]
    );
    return formatearFilaInteres(res.rows[0]);
}

async function obtenerTermometroInteres(db, { filtro = 'TODOS', busqueda = '' } = {}) {
    await asegurarTablasModoInteres(db);
    const configuracion = await obtenerConfiguracionModoPool(db);

    const [kpisRes, pilotoCountRes] = await Promise.all([
        db.query(`
            SELECT
                COUNT(*)::int AS total_visitantes,
                COUNT(*) FILTER (WHERE voto = 'INTERESADO')::int AS total_interesados,
                COUNT(*) FILTER (WHERE voto = 'NO_INTERESADO')::int AS total_no_interesados,
                COUNT(*) FILTER (WHERE voto IS NULL)::int AS total_sin_votar,
                COUNT(*) FILTER (WHERE NULLIF(TRIM(COALESCE(comentario, '')), '') IS NOT NULL)::int AS total_con_comentario,
                COALESCE(SUM(cantidad_visitas), 0)::int AS total_visitas_acumuladas
            FROM public.pool_interes_clientes
        `),
        db.query(`
            SELECT COUNT(*)::int AS activos
            FROM public.pool_clientes_piloto
            WHERE habilitado = TRUE
        `)
    ]);

    const kRaw = kpisRes.rows[0] || {};
    const total = Number(kRaw.total_visitantes || 0);
    const pct = (part) => (total > 0 ? Math.round((Number(part || 0) / total) * 1000) / 10 : 0);

    const kpis = {
        total_visitantes: total,
        total_interesados: Number(kRaw.total_interesados || 0),
        pct_interesados: pct(kRaw.total_interesados),
        total_no_interesados: Number(kRaw.total_no_interesados || 0),
        pct_no_interesados: pct(kRaw.total_no_interesados),
        total_sin_votar: Number(kRaw.total_sin_votar || 0),
        pct_sin_votar: pct(kRaw.total_sin_votar),
        total_con_comentario: Number(kRaw.total_con_comentario || 0),
        pct_con_comentario: pct(kRaw.total_con_comentario),
        total_visitas_acumuladas: Number(kRaw.total_visitas_acumuladas || 0),
        total_clientes_piloto_activos: Number(pilotoCountRes.rows[0]?.activos || 0)
    };

    const filtroNorm = FILTROS_VALIDOS.has(String(filtro || '').trim().toUpperCase())
        ? String(filtro).trim().toUpperCase()
        : 'TODOS';
    const qClean = String(busqueda || '').trim();

    const whereClauses = [];
    const params = [];

    if (filtroNorm === 'INTERESADO') {
        whereClauses.push(`pic.voto = 'INTERESADO'`);
    } else if (filtroNorm === 'CON_COMENTARIO') {
        whereClauses.push(`NULLIF(TRIM(COALESCE(pic.comentario, '')), '') IS NOT NULL`);
    } else if (filtroNorm === 'NO_INTERESADO') {
        whereClauses.push(`pic.voto = 'NO_INTERESADO'`);
    } else if (filtroNorm === 'SIN_VOTAR') {
        whereClauses.push(`pic.voto IS NULL`);
    } else if (filtroNorm === 'PILOTO') {
        whereClauses.push(`COALESCE(pcp.habilitado, FALSE) = TRUE`);
    }

    if (qClean) {
        params.push(`%${qClean}%`);
        const pIdx = params.length;
        whereClauses.push(`(
            pic.codigo_bunker_cliente ILIKE $${pIdx}
            OR COALESCE(pic.razon_social, '') ILIKE $${pIdx}
            OR COALESCE(pic.email_usuario_portal, '') ILIKE $${pIdx}
            OR COALESCE(pic.comentario, '') ILIKE $${pIdx}
        )`);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const listRes = await db.query(
        `SELECT pic.*, COALESCE(pcp.habilitado, FALSE) AS es_cliente_piloto
         FROM public.pool_interes_clientes pic
         LEFT JOIN public.pool_clientes_piloto pcp ON pcp.bunker_cliente_id = pic.bunker_cliente_id
         ${whereSql}
         ORDER BY pic.ultima_vista_at DESC, pic.id DESC`,
        params
    );

    const clientesPiloto = await listarClientesPilotoPool(db);

    return {
        configuracion,
        kpis,
        clientes: listRes.rows.map(formatearFilaInteres),
        clientes_piloto: clientesPiloto
    };
}

module.exports = {
    MODOS_VALIDOS,
    VOTOS_VALIDOS,
    ESCALA_COMISION_LAMDA_DEFAULT,
    asegurarTablasModoInteres,
    obtenerConfiguracionModoPool,
    actualizarModoOperacionPool,
    actualizarConfiguracionOperativaPool,
    esClientePilotoHabilitado,
    resolverAccesoModuloParaClienteB2B,
    toggleClientePilotoPool,
    listarClientesPilotoPool,
    obtenerInteresCliente,
    registrarVisitaInteresCliente,
    registrarVotoInteresCliente,
    obtenerTermometroInteres
};
