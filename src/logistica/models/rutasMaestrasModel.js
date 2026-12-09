'use strict';

/**
 * Modelo de Rutas Maestras LAMDA (`public.logistica_rutas_maestras*`)
 * -------------------------------------------------------------------
 * - Catálogo territorial maestro desacoplado de `contacto_calle_*`, `bunker_prospectos`
 *   y del radar barrial `nodos_reparto_radar`.
 * - Soporta múltiples zonas poligonales por ruta, cortes horarios y excepciones de feriado,
 *   habilitación N:M hacia `nodos_maestro`, inclusiones/exclusiones explícitas de vecinos
 *   (`nodos_vecinos`) y resolución determinista multi-ruta en modo Marca Blanca estricta.
 */

const fs = require('fs');
const path = require('path');
const { pool, ejecutarTransaccion } = require('../config/database');
const GeoPoligonoHelper = require('../../shared/geoPoligonoHelper');
const CalendarioHelper = require('../../shared/rutasMaestrasCalendarioHelper');
const FranjaHelper = require('../../shared/franjaHorariaHelper');

const MIGRACION_SQL_PATH = path.resolve(__dirname, '../../../migrations/12_logistica_rutas_maestras.sql');
const MIGRACION_13_SQL_PATH = path.resolve(__dirname, '../../../migrations/13_nodos_vecinos_domicilios.sql');
const MIGRACION_14_SQL_PATH = path.resolve(__dirname, '../../../migrations/14_rutas_asignaciones_por_domicilio.sql');
const MODOS_COEXISTENCIA_VALIDOS = new Set(['SOLO_RUTA_LOCAL', 'REEMPLAZAR_POSTAL', 'PRIORIZAR_CON_POSTAL']);
const TIPOS_REGLA_ASIGNACION = new Set(['INCLUIR', 'EXCLUIR']);

class HttpError extends Error {
    constructor(statusCode, message, details = null) {
        super(message);
        this.name = 'HttpError';
        this.statusCode = statusCode;
        this.details = details;
    }
}

let _esquemaListoPromise = null;

function normalizarCodigo(raw) {
    return String(raw || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40);
}

function normalizarEnteroNullable(val) {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    if (!Number.isInteger(n) || n <= 0) return null;
    return n;
}

function normalizarMontoNullable(val, campoNombre = 'monto') {
    if (val === null || val === undefined || val === '') return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) {
        throw new HttpError(400, `El campo "${campoNombre}" debe ser un número mayor o igual a 0.`);
    }
    return Number(n.toFixed(2));
}

function normalizarDiaObligatorio(val, campoNombre) {
    const d = CalendarioHelper.normalizarDiaSemana0a6(val);
    if (d === null) {
        throw new HttpError(400, `El campo "${campoNombre}" debe usar la convención 0..6 (0=Domingo .. 6=Sábado).`);
    }
    return d;
}

function normalizarDiaNullable(val, campoNombre) {
    if (val === null || val === undefined || val === '') return null;
    return normalizarDiaObligatorio(val, campoNombre);
}

function normalizarHoraObligatoria(val, campoNombre) {
    const h = CalendarioHelper.validarHoraHHMM(val);
    if (!h) {
        throw new HttpError(400, `El campo "${campoNombre}" debe tener formato HH:MM (24 hs).`);
    }
    return h;
}

function normalizarHoraNullable(val, campoNombre) {
    if (val === null || val === undefined || val === '') return null;
    return normalizarHoraObligatoria(val, campoNombre);
}

function validarTituloMarcaBlanca(titulo) {
    if (titulo !== null && titulo !== undefined && String(titulo).trim() !== '') {
        if (CalendarioHelper.contieneMencionLamda(titulo)) {
            throw new HttpError(
                400,
                'Regla de Marca Blanca: el título visible para el comprador no puede mencionar "LAMDA".'
            );
        }
        return String(titulo).trim().slice(0, 120);
    }
    return null;
}

function normalizarWaypoints(raw) {
    let arr = raw;
    if (typeof raw === 'string') {
        try {
            arr = JSON.parse(raw);
        } catch (_) {
            return [];
        }
    }
    if (!Array.isArray(arr)) return [];
    return arr.map(GeoPoligonoHelper.normalizarPunto).filter(Boolean);
}

function extraerCoordenadas(latRaw, lngRaw) {
    if (latRaw === null || latRaw === undefined || latRaw === '' || lngRaw === null || lngRaw === undefined || lngRaw === '') {
        return { valida: false, lat: null, lng: null };
    }
    const p = GeoPoligonoHelper.normalizarPunto({ lat: latRaw, lng: lngRaw });
    if (!p) return { valida: false, lat: null, lng: null };
    return { valida: true, lat: p.lat, lng: p.lng };
}

class RutasMaestrasModel {
    static async asegurarEsquema() {
        if (_esquemaListoPromise) {
            return _esquemaListoPromise;
        }
        _esquemaListoPromise = (async () => {
            const sql12 = fs.readFileSync(MIGRACION_SQL_PATH, 'utf8');
            const sql13 = fs.existsSync(MIGRACION_13_SQL_PATH) ? fs.readFileSync(MIGRACION_13_SQL_PATH, 'utf8') : '';
            const sql14 = fs.existsSync(MIGRACION_14_SQL_PATH) ? fs.readFileSync(MIGRACION_14_SQL_PATH, 'utf8') : '';
            await ejecutarTransaccion(async (client) => {
                await client.query(`SELECT pg_advisory_xact_lock(8812012)`);
                await client.query(sql12);
                if (sql13) await client.query(sql13);
                if (sql14) await client.query(sql14);
            });
            return true;
        })().catch(err => {
            _esquemaListoPromise = null;
            throw err;
        });
        return _esquemaListoPromise;
    }

    static async listarRutas({ incluirInactivas = false, incluirZonas = false } = {}) {
        await this.asegurarEsquema();
        const whereSql = incluirInactivas ? '' : 'WHERE rm.activo = true';
        const res = await pool.query(`
            SELECT
                rm.*,
                pb.nombre AS punto_base_nombre,
                pb.alias AS punto_base_alias,
                pb.latitud AS punto_base_latitud,
                pb.longitud AS punto_base_longitud,
                u.nombre_completo AS chofer_default_nombre,
                COALESCE(zc.cnt_zonas, 0)::int AS cantidad_zonas,
                COALESCE(nc.cnt_nodos, 0)::int AS cantidad_nodos,
                COALESCE(ac.cnt_asignaciones, 0)::int AS cantidad_asignaciones
            FROM public.logistica_rutas_maestras rm
            LEFT JOIN public.puntos_base pb ON pb.id = rm.punto_base_salida_id
            LEFT JOIN public.usuarios u ON u.id = rm.chofer_default_id
            LEFT JOIN (
                SELECT ruta_maestra_id, COUNT(*) AS cnt_zonas
                FROM public.logistica_rutas_maestras_zonas
                WHERE activo = true
                GROUP BY ruta_maestra_id
            ) zc ON zc.ruta_maestra_id = rm.id
            LEFT JOIN (
                SELECT ruta_maestra_id, COUNT(*) AS cnt_nodos
                FROM public.logistica_rutas_maestras_nodos
                WHERE autorizado_lamda = true AND activo_nodo = true
                GROUP BY ruta_maestra_id
            ) nc ON nc.ruta_maestra_id = rm.id
            LEFT JOIN (
                SELECT ruta_maestra_id, COUNT(*) AS cnt_asignaciones
                FROM public.logistica_rutas_maestras_asignaciones
                WHERE nodo_vecino_id IS NOT NULL OR nodo_vecino_domicilio_id IS NOT NULL
                GROUP BY ruta_maestra_id
            ) ac ON ac.ruta_maestra_id = rm.id
            ${whereSql}
            ORDER BY rm.activo DESC, rm.dia_semana_entrega ASC, rm.id ASC
        `);

        const zonasPorRuta = new Map();
        if (incluirZonas && res.rows.length > 0) {
            const rutaIds = res.rows.map(r => r.id);
            const zonasRes = await pool.query(`
                SELECT id, ruta_maestra_id, codigo, nombre, poligono_json, codigos_postales, orden, activo
                FROM public.logistica_rutas_maestras_zonas
                WHERE ruta_maestra_id = ANY($1::int[])
                ORDER BY ruta_maestra_id ASC, orden ASC, id ASC
            `, [rutaIds]);
            for (const z of zonasRes.rows) {
                if (!zonasPorRuta.has(z.ruta_maestra_id)) zonasPorRuta.set(z.ruta_maestra_id, []);
                zonasPorRuta.get(z.ruta_maestra_id).push(z);
            }
        }

        return res.rows.map(row => ({
            ...row,
            tarifa_neta_default: Number(row.tarifa_neta_default || 0),
            envio_gratis_desde_default: Number(row.envio_gratis_desde_default || 0),
            dia_entrega_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[row.dia_semana_entrega] || null,
            cierre_dia_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[row.cierre_dia_semana] || null,
            calendario_actual: CalendarioHelper.calcularProximasSalidasRuta(row),
            ...(incluirZonas ? { zonas: zonasPorRuta.get(row.id) || [] } : {})
        }));
    }

    static async obtenerRutaPorId(idRaw) {
        await this.asegurarEsquema();
        const id = Number(idRaw);
        if (!Number.isInteger(id) || id <= 0) {
            throw new HttpError(400, 'ID de ruta maestra inválido.');
        }

        const rutaRes = await pool.query(`
            SELECT
                rm.*,
                pb.nombre AS punto_base_nombre,
                pb.alias AS punto_base_alias,
                pb.latitud AS punto_base_latitud,
                pb.longitud AS punto_base_longitud,
                u.nombre_completo AS chofer_default_nombre
            FROM public.logistica_rutas_maestras rm
            LEFT JOIN public.puntos_base pb ON pb.id = rm.punto_base_salida_id
            LEFT JOIN public.usuarios u ON u.id = rm.chofer_default_id
            WHERE rm.id = $1
            LIMIT 1
        `, [id]);

        if (rutaRes.rows.length === 0) {
            throw new HttpError(404, `Ruta maestra #${id} no encontrada.`);
        }
        const ruta = rutaRes.rows[0];

        const [zonasRes, nodosRes, asigRes] = await Promise.all([
            pool.query(`
                SELECT *
                FROM public.logistica_rutas_maestras_zonas
                WHERE ruta_maestra_id = $1
                ORDER BY orden ASC, id ASC
            `, [id]),
            pool.query(`
                SELECT
                    lrmn.*,
                    nm.codigo_nodo,
                    nm.slug,
                    nm.nombre_marca,
                    nm.perfil_operativo,
                    nm.activo AS nodo_activo_global
                FROM public.logistica_rutas_maestras_nodos lrmn
                JOIN public.nodos_maestro nm ON nm.id = lrmn.nodo_id
                WHERE lrmn.ruta_maestra_id = $1
                ORDER BY lrmn.prioridad ASC, nm.nombre_marca ASC
            `, [id]),
            pool.query(`
                SELECT
                    a.id,
                    a.ruta_maestra_id,
                    a.nodo_vecino_id,
                    a.nodo_vecino_domicilio_id,
                    a.tipo_regla,
                    a.motivo,
                    a.creado_en,
                    nv.id AS vecino_id_real,
                    nv.nodo_id,
                    nm.slug AS nodo_slug,
                    nm.nombre_marca AS nodo_marca,
                    nv.nombre_completo,
                    nv.telefono_whatsapp,
                    nv.direccion_calle,
                    nv.cp_habitual,
                    nvd.alias AS domicilio_alias,
                    nvd.icono AS domicilio_icono,
                    nvd.calle AS domicilio_calle,
                    nvd.altura AS domicilio_altura,
                    nvd.sin_numero AS domicilio_sin_numero,
                    nvd.localidad AS domicilio_localidad,
                    nvd.franja_horaria_preferida AS domicilio_franja,
                    COALESCE(nvd.latitud, nv.latitud) AS latitud,
                    COALESCE(nvd.longitud, nv.longitud) AS longitud
                FROM public.logistica_rutas_maestras_asignaciones a
                LEFT JOIN public.nodos_vecinos_domicilios nvd ON nvd.id = a.nodo_vecino_domicilio_id
                JOIN public.nodos_vecinos nv ON nv.id = COALESCE(a.nodo_vecino_id, nvd.vecino_id)
                JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
                WHERE a.ruta_maestra_id = $1
                  AND (a.nodo_vecino_id IS NOT NULL OR a.nodo_vecino_domicilio_id IS NOT NULL)
                ORDER BY a.tipo_regla ASC, nv.nombre_completo ASC, a.id ASC
            `, [id])
        ]);

        return {
            ...ruta,
            tarifa_neta_default: Number(ruta.tarifa_neta_default || 0),
            envio_gratis_desde_default: Number(ruta.envio_gratis_desde_default || 0),
            dia_entrega_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[ruta.dia_semana_entrega] || null,
            cierre_dia_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[ruta.cierre_dia_semana] || null,
            calendario_actual: CalendarioHelper.calcularProximasSalidasRuta(ruta),
            zonas: zonasRes.rows.map(z => ({
                ...z,
                tarifa_neta_override: z.tarifa_neta_override !== null ? Number(z.tarifa_neta_override) : null,
                envio_gratis_desde_override: z.envio_gratis_desde_override !== null ? Number(z.envio_gratis_desde_override) : null
            })),
            nodos: nodosRes.rows.map(n => ({
                ...n,
                tarifa_neta_override: n.tarifa_neta_override !== null ? Number(n.tarifa_neta_override) : null,
                envio_gratis_desde_override: n.envio_gratis_desde_override !== null ? Number(n.envio_gratis_desde_override) : null
            })),
            asignaciones_vecinos: asigRes.rows.map(a => {
                const tieneDom = Boolean(a.nodo_vecino_domicilio_id);
                const icoNorm = String(a.domicilio_icono || 'CASA').toUpperCase();
                const icoMeta = FranjaHelper.ICONOS_DOMICILIO_META[icoNorm] || FranjaHelper.ICONOS_DOMICILIO_META.CASA;
                return {
                    ...a,
                    alcance: tieneDom ? 'DOMICILIO' : 'VECINO',
                    domicilio_alias: tieneDom ? FranjaHelper.sanitizarAliasDomicilioLegible(a.domicilio_alias, icoNorm) : null,
                    domicilio_emoji: tieneDom ? icoMeta.emoji : null,
                    domicilio_direccion_legible: tieneDom
                        ? FranjaHelper.formatearDireccionCalleAlturaLegible(a.domicilio_calle, a.domicilio_altura, Boolean(a.domicilio_sin_numero))
                        : (a.direccion_calle || null)
                };
            })
        };
    }

    static async crearRuta(payload = {}) {
        await this.asegurarEsquema();
        const nombre = String(payload.nombre || '').trim();
        if (!nombre) {
            throw new HttpError(400, 'El nombre de la ruta maestra es obligatorio.');
        }

        const codigo = normalizarCodigo(payload.codigo || nombre);
        if (!codigo) {
            throw new HttpError(400, 'El código de la ruta maestra es inválido.');
        }

        const diaEntrega = normalizarDiaObligatorio(payload.dia_semana_entrega, 'dia_semana_entrega');
        const cierreDia = normalizarDiaObligatorio(payload.cierre_dia_semana, 'cierre_dia_semana');
        const cierreHora = normalizarHoraObligatoria(payload.cierre_hora || '10:00', 'cierre_hora');
        const franja = String(payload.franja_horaria_entrega || `${CalendarioHelper.DIAS_SEMANA_0_A_6[diaEntrega]} de 09:00 a 16:00 hs`).trim();
        const color = /^#[0-9a-f]{3,8}$/i.test(String(payload.color || '').trim())
            ? String(payload.color).trim()
            : '#0ea5e9';
        const excepciones = CalendarioHelper.normalizarExcepcionesCalendario(payload.excepciones_calendario || []);
        const puntoBaseSalidaId = normalizarEnteroNullable(payload.punto_base_salida_id);
        const choferDefaultId = normalizarEnteroNullable(payload.chofer_default_id);
        const vehiculoDefault = payload.vehiculo_default ? String(payload.vehiculo_default).trim().slice(0, 30) : null;
        const tarifaNeta = normalizarMontoNullable(payload.tarifa_neta_default ?? 0, 'tarifa_neta_default') ?? 0;
        const envioGratisDesde = normalizarMontoNullable(payload.envio_gratis_desde_default ?? 0, 'envio_gratis_desde_default') ?? 0;
        const capacidadMax = normalizarEnteroNullable(payload.capacidad_max_paradas);
        const activo = payload.activo !== false;

        try {
            const res = await pool.query(`
                INSERT INTO public.logistica_rutas_maestras (
                    codigo, nombre, descripcion, color,
                    dia_semana_entrega, franja_horaria_entrega,
                    cierre_dia_semana, cierre_hora, excepciones_calendario,
                    punto_base_salida_id, chofer_default_id, vehiculo_default,
                    tarifa_neta_default, envio_gratis_desde_default, capacidad_max_paradas,
                    activo
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16)
                RETURNING id
            `, [
                codigo,
                nombre.slice(0, 120),
                payload.descripcion ? String(payload.descripcion).trim() : null,
                color,
                diaEntrega,
                franja.slice(0, 80),
                cierreDia,
                cierreHora,
                JSON.stringify(excepciones),
                puntoBaseSalidaId,
                choferDefaultId,
                vehiculoDefault,
                tarifaNeta,
                envioGratisDesde,
                capacidadMax,
                activo
            ]);
            return await this.obtenerRutaPorId(res.rows[0].id);
        } catch (err) {
            if (err.code === '23505') {
                throw new HttpError(409, `Ya existe una ruta maestra con código "${codigo}".`);
            }
            if (err.code === '23503') {
                throw new HttpError(400, 'Alguno de los IDs referenciados (punto base o chofer) no existe.');
            }
            throw err;
        }
    }

    static async actualizarRuta(idRaw, payload = {}) {
        const actual = await this.obtenerRutaPorId(idRaw);

        const codigo = payload.codigo !== undefined ? normalizarCodigo(payload.codigo) : actual.codigo;
        if (!codigo) throw new HttpError(400, 'El código no puede quedar vacío.');

        const nombre = payload.nombre !== undefined ? String(payload.nombre).trim() : actual.nombre;
        if (!nombre) throw new HttpError(400, 'El nombre no puede quedar vacío.');

        const diaEntrega = payload.dia_semana_entrega !== undefined
            ? normalizarDiaObligatorio(payload.dia_semana_entrega, 'dia_semana_entrega')
            : actual.dia_semana_entrega;
        const cierreDia = payload.cierre_dia_semana !== undefined
            ? normalizarDiaObligatorio(payload.cierre_dia_semana, 'cierre_dia_semana')
            : actual.cierre_dia_semana;
        const cierreHora = payload.cierre_hora !== undefined
            ? normalizarHoraObligatoria(payload.cierre_hora, 'cierre_hora')
            : actual.cierre_hora;
        const franja = payload.franja_horaria_entrega !== undefined
            ? String(payload.franja_horaria_entrega || '').trim().slice(0, 80)
            : actual.franja_horaria_entrega;
        if (!franja) throw new HttpError(400, 'La franja horaria no puede quedar vacía.');

        const color = payload.color !== undefined
            ? (/^#[0-9a-f]{3,8}$/i.test(String(payload.color).trim()) ? String(payload.color).trim() : actual.color)
            : actual.color;
        const excepciones = payload.excepciones_calendario !== undefined
            ? CalendarioHelper.normalizarExcepcionesCalendario(payload.excepciones_calendario)
            : actual.excepciones_calendario;
        const puntoBaseSalidaId = payload.punto_base_salida_id !== undefined
            ? normalizarEnteroNullable(payload.punto_base_salida_id)
            : actual.punto_base_salida_id;
        const choferDefaultId = payload.chofer_default_id !== undefined
            ? normalizarEnteroNullable(payload.chofer_default_id)
            : actual.chofer_default_id;
        const vehiculoDefault = payload.vehiculo_default !== undefined
            ? (payload.vehiculo_default ? String(payload.vehiculo_default).trim().slice(0, 30) : null)
            : actual.vehiculo_default;
        const tarifaNeta = payload.tarifa_neta_default !== undefined
            ? (normalizarMontoNullable(payload.tarifa_neta_default, 'tarifa_neta_default') ?? 0)
            : actual.tarifa_neta_default;
        const envioGratisDesde = payload.envio_gratis_desde_default !== undefined
            ? (normalizarMontoNullable(payload.envio_gratis_desde_default, 'envio_gratis_desde_default') ?? 0)
            : actual.envio_gratis_desde_default;
        const capacidadMax = payload.capacidad_max_paradas !== undefined
            ? normalizarEnteroNullable(payload.capacidad_max_paradas)
            : actual.capacidad_max_paradas;
        const activo = payload.activo !== undefined ? Boolean(payload.activo) : actual.activo;
        const descripcion = payload.descripcion !== undefined
            ? (payload.descripcion ? String(payload.descripcion).trim() : null)
            : actual.descripcion;

        try {
            await pool.query(`
                UPDATE public.logistica_rutas_maestras
                SET
                    codigo = $2,
                    nombre = $3,
                    descripcion = $4,
                    color = $5,
                    dia_semana_entrega = $6,
                    franja_horaria_entrega = $7,
                    cierre_dia_semana = $8,
                    cierre_hora = $9,
                    excepciones_calendario = $10::jsonb,
                    punto_base_salida_id = $11,
                    chofer_default_id = $12,
                    vehiculo_default = $13,
                    tarifa_neta_default = $14,
                    envio_gratis_desde_default = $15,
                    capacidad_max_paradas = $16,
                    activo = $17,
                    actualizado_en = NOW()
                WHERE id = $1
            `, [
                actual.id, codigo, nombre.slice(0, 120), descripcion, color,
                diaEntrega, franja, cierreDia, cierreHora, JSON.stringify(excepciones),
                puntoBaseSalidaId, choferDefaultId, vehiculoDefault,
                tarifaNeta, envioGratisDesde, capacidadMax, activo
            ]);
            return await this.obtenerRutaPorId(actual.id);
        } catch (err) {
            if (err.code === '23505') {
                throw new HttpError(409, `Ya existe otra ruta maestra con código "${codigo}".`);
            }
            if (err.code === '23503') {
                throw new HttpError(400, 'Alguno de los IDs referenciados (punto base o chofer) no existe.');
            }
            throw err;
        }
    }

    static async eliminarRuta(idRaw, { hard = false } = {}) {
        const actual = await this.obtenerRutaPorId(idRaw);

        if (!hard) {
            await pool.query(`
                UPDATE public.logistica_rutas_maestras
                SET activo = false, actualizado_en = NOW()
                WHERE id = $1
            `, [actual.id]);
            return { ok: true, id: actual.id, modo: 'ARCHIVADA' };
        }

        const deps = await pool.query(`
            SELECT
                (SELECT COUNT(*)::int FROM public.rutas WHERE ruta_maestra_id = $1) AS rutas_op,
                (SELECT COUNT(*)::int FROM public.nodos_pedidos_vecinos WHERE ruta_maestra_id = $1) AS pedidos_nodo
        `, [actual.id]);

        const { rutas_op: rutasOp, pedidos_nodo: pedidosNodo } = deps.rows[0];
        if (rutasOp > 0 || pedidosNodo > 0) {
            throw new HttpError(
                409,
                `No se puede eliminar físicamente la ruta "${actual.nombre}" porque posee historial operativo (${rutasOp} recorridos y ${pedidosNodo} pedidos). Podés desactivarla.`,
                { rutas_operativas: rutasOp, pedidos_nodo: pedidosNodo }
            );
        }

        await pool.query(`DELETE FROM public.logistica_rutas_maestras WHERE id = $1`, [actual.id]);
        return { ok: true, id: actual.id, modo: 'ELIMINADA' };
    }

    static async guardarZona(rutaMaestraIdRaw, payload = {}, zonaIdForzada = null) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        const zonaId = normalizarEnteroNullable(zonaIdForzada ?? payload.id);

        let existente = null;
        if (zonaId) {
            existente = ruta.zonas.find(z => Number(z.id) === zonaId) || null;
            if (!existente) {
                throw new HttpError(404, `Zona #${zonaId} no pertenece a la ruta maestra #${ruta.id}.`);
            }
        }

        const nombre = payload.nombre !== undefined
            ? String(payload.nombre).trim()
            : (existente ? existente.nombre : '');
        if (!nombre) {
            throw new HttpError(400, 'El nombre de la zona es obligatorio.');
        }

        const codigo = payload.codigo !== undefined
            ? normalizarCodigo(payload.codigo)
            : (existente ? existente.codigo : normalizarCodigo(nombre));
        if (!codigo) {
            throw new HttpError(400, 'El código de la zona es inválido.');
        }

        const anchoMetros = payload.ancho_metros !== undefined
            ? Math.max(50, Math.round(Number(payload.ancho_metros) || 500))
            : (existente ? Number(existente.ancho_metros || 500) : 500);

        const waypoints = payload.waypoints_json !== undefined
            ? normalizarWaypoints(payload.waypoints_json)
            : (existente && Array.isArray(existente.waypoints_json) ? existente.waypoints_json : []);

        let poligono = [];
        if (payload.poligono_json !== undefined) {
            poligono = GeoPoligonoHelper.normalizarPoligono(payload.poligono_json);
            if (poligono.length === 0 && waypoints.length >= 2 && payload.generar_desde_waypoints !== false) {
                poligono = GeoPoligonoHelper.generarPoligonoBufferDeCamino(waypoints, anchoMetros);
            }
        } else if (waypoints.length >= 2 && (payload.regenerar_desde_waypoints || !existente)) {
            poligono = GeoPoligonoHelper.generarPoligonoBufferDeCamino(waypoints, anchoMetros);
        } else if (existente) {
            poligono = GeoPoligonoHelper.normalizarPoligono(existente.poligono_json);
        }

        const cps = payload.codigos_postales !== undefined
            ? GeoPoligonoHelper.normalizarCodigosPostales(payload.codigos_postales)
            : (existente ? (existente.codigos_postales || []) : []);

        if (poligono.length < 3 && cps.length === 0) {
            throw new HttpError(400, 'La zona debe definir un polígono de al menos 3 vértices (o waypoints) o códigos postales.');
        }

        const geo = GeoPoligonoHelper.calcularBboxYCentroide(poligono);
        const tarifaOverride = payload.tarifa_neta_override !== undefined
            ? normalizarMontoNullable(payload.tarifa_neta_override, 'tarifa_neta_override')
            : (existente ? existente.tarifa_neta_override : null);
        const gratisOverride = payload.envio_gratis_desde_override !== undefined
            ? normalizarMontoNullable(payload.envio_gratis_desde_override, 'envio_gratis_desde_override')
            : (existente ? existente.envio_gratis_desde_override : null);
        const orden = payload.orden !== undefined
            ? Math.max(1, Math.round(Number(payload.orden) || 1))
            : (existente ? Number(existente.orden || 1) : (ruta.zonas.length + 1));
        const activo = payload.activo !== undefined
            ? Boolean(payload.activo)
            : (existente ? existente.activo : true);

        try {
            let zonaGuardada;
            if (existente) {
                const upd = await pool.query(`
                    UPDATE public.logistica_rutas_maestras_zonas
                    SET
                        codigo = $2,
                        nombre = $3,
                        waypoints_json = $4::jsonb,
                        ancho_metros = $5,
                        poligono_json = $6::jsonb,
                        bbox_min_lat = $7,
                        bbox_max_lat = $8,
                        bbox_min_lng = $9,
                        bbox_max_lng = $10,
                        centroide_lat = $11,
                        centroide_lng = $12,
                        codigos_postales = $13::text[],
                        tarifa_neta_override = $14,
                        envio_gratis_desde_override = $15,
                        orden = $16,
                        activo = $17,
                        actualizado_en = NOW()
                    WHERE id = $1
                    RETURNING *
                `, [
                    existente.id, codigo, nombre.slice(0, 120),
                    JSON.stringify(waypoints), anchoMetros, JSON.stringify(poligono),
                    geo.bbox_min_lat, geo.bbox_max_lat, geo.bbox_min_lng, geo.bbox_max_lng,
                    geo.centroide_lat, geo.centroide_lng, cps,
                    tarifaOverride, gratisOverride, orden, activo
                ]);
                zonaGuardada = upd.rows[0];
            } else {
                const ins = await pool.query(`
                    INSERT INTO public.logistica_rutas_maestras_zonas (
                        ruta_maestra_id, codigo, nombre,
                        waypoints_json, ancho_metros, poligono_json,
                        bbox_min_lat, bbox_max_lat, bbox_min_lng, bbox_max_lng,
                        centroide_lat, centroide_lng, codigos_postales,
                        tarifa_neta_override, envio_gratis_desde_override,
                        orden, activo
                    ) VALUES ($1,$2,$3,$4::jsonb,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13::text[],$14,$15,$16,$17)
                    RETURNING *
                `, [
                    ruta.id, codigo, nombre.slice(0, 120),
                    JSON.stringify(waypoints), anchoMetros, JSON.stringify(poligono),
                    geo.bbox_min_lat, geo.bbox_max_lat, geo.bbox_min_lng, geo.bbox_max_lng,
                    geo.centroide_lat, geo.centroide_lng, cps,
                    tarifaOverride, gratisOverride, orden, activo
                ]);
                zonaGuardada = ins.rows[0];
            }
            return zonaGuardada;
        } catch (err) {
            if (err.code === '23505') {
                throw new HttpError(409, `Ya existe una zona con código "${codigo}" en la ruta maestra #${ruta.id}.`);
            }
            throw err;
        }
    }

    static async eliminarZona(rutaMaestraIdRaw, zonaIdRaw) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        const zonaId = normalizarEnteroNullable(zonaIdRaw);
        if (!zonaId) throw new HttpError(400, 'ID de zona inválido.');

        const usadaRes = await pool.query(
            `SELECT COUNT(*)::int AS c FROM public.nodos_pedidos_vecinos WHERE ruta_maestra_zona_id = $1`,
            [zonaId]
        );
        if (usadaRes.rows[0].c > 0) {
            const upd = await pool.query(
                `UPDATE public.logistica_rutas_maestras_zonas SET activo = false, actualizado_en = NOW() WHERE id = $1 AND ruta_maestra_id = $2 RETURNING id`,
                [zonaId, ruta.id]
            );
            if (upd.rows.length === 0) throw new HttpError(404, `Zona #${zonaId} no encontrada en ruta #${ruta.id}.`);
            return { ok: true, id: zonaId, modo: 'DESACTIVADA_POR_HISTORIAL' };
        }

        const del = await pool.query(
            `DELETE FROM public.logistica_rutas_maestras_zonas WHERE id = $1 AND ruta_maestra_id = $2 RETURNING id`,
            [zonaId, ruta.id]
        );
        if (del.rows.length === 0) {
            throw new HttpError(404, `Zona #${zonaId} no encontrada en ruta #${ruta.id}.`);
        }
        return { ok: true, id: zonaId, modo: 'ELIMINADA' };
    }

    static async vincularNodoARuta(rutaMaestraIdRaw, payload = {}) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        const nodoId = normalizarEnteroNullable(payload.nodo_id);
        if (!nodoId) throw new HttpError(400, 'Debe especificar un nodo_id válido.');

        const nodoCheck = await pool.query(`SELECT id, nombre_marca FROM public.nodos_maestro WHERE id = $1 LIMIT 1`, [nodoId]);
        if (nodoCheck.rows.length === 0) {
            throw new HttpError(404, `Nodo comercial #${nodoId} no encontrado.`);
        }

        const modoCoexistencia = String(payload.modo_coexistencia_postal || 'SOLO_RUTA_LOCAL').trim().toUpperCase();
        if (!MODOS_COEXISTENCIA_VALIDOS.has(modoCoexistencia)) {
            throw new HttpError(400, `modo_coexistencia_postal inválido (${modoCoexistencia}).`);
        }

        const tituloOverride = validarTituloMarcaBlanca(payload.titulo_checkout_override);
        const cierreDiaOverride = normalizarDiaNullable(payload.cierre_dia_override, 'cierre_dia_override');
        const cierreHoraOverride = normalizarHoraNullable(payload.cierre_hora_override, 'cierre_hora_override');
        const tarifaOverride = normalizarMontoNullable(payload.tarifa_neta_override, 'tarifa_neta_override');
        const gratisOverride = normalizarMontoNullable(payload.envio_gratis_desde_override, 'envio_gratis_desde_override');
        const autorizadoLamda = payload.autorizado_lamda !== false;
        const activoNodo = payload.activo_nodo !== false;
        const prioridad = payload.prioridad !== undefined ? Math.max(1, Math.min(999, Math.round(Number(payload.prioridad) || 10))) : 10;

        const res = await pool.query(`
            INSERT INTO public.logistica_rutas_maestras_nodos (
                ruta_maestra_id, nodo_id, autorizado_lamda, activo_nodo,
                modo_coexistencia_postal, cierre_dia_override, cierre_hora_override,
                tarifa_neta_override, envio_gratis_desde_override,
                titulo_checkout_override, prioridad
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
            ON CONFLICT (ruta_maestra_id, nodo_id) DO UPDATE SET
                autorizado_lamda = EXCLUDED.autorizado_lamda,
                activo_nodo = EXCLUDED.activo_nodo,
                modo_coexistencia_postal = EXCLUDED.modo_coexistencia_postal,
                cierre_dia_override = EXCLUDED.cierre_dia_override,
                cierre_hora_override = EXCLUDED.cierre_hora_override,
                tarifa_neta_override = EXCLUDED.tarifa_neta_override,
                envio_gratis_desde_override = EXCLUDED.envio_gratis_desde_override,
                titulo_checkout_override = EXCLUDED.titulo_checkout_override,
                prioridad = EXCLUDED.prioridad,
                actualizado_en = NOW()
            RETURNING *
        `, [
            ruta.id, nodoId, autorizadoLamda, activoNodo,
            modoCoexistencia, cierreDiaOverride, cierreHoraOverride,
            tarifaOverride, gratisOverride, tituloOverride, prioridad
        ]);

        return res.rows[0];
    }

    static async desvincularNodoDeRuta(rutaMaestraIdRaw, nodoIdRaw) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        const nodoId = normalizarEnteroNullable(nodoIdRaw);
        if (!nodoId) throw new HttpError(400, 'nodo_id inválido.');

        const del = await pool.query(
            `DELETE FROM public.logistica_rutas_maestras_nodos WHERE ruta_maestra_id = $1 AND nodo_id = $2 RETURNING id`,
            [ruta.id, nodoId]
        );
        if (del.rows.length === 0) {
            throw new HttpError(404, `El nodo #${nodoId} no está vinculado a la ruta maestra #${ruta.id}.`);
        }
        return { ok: true, ruta_maestra_id: ruta.id, nodo_id: nodoId };
    }

    static async listarRutasDeNodo(nodoIdRaw, { soloActivas = true } = {}) {
        await this.asegurarEsquema();
        const nodoId = normalizarEnteroNullable(nodoIdRaw);
        if (!nodoId) throw new HttpError(400, 'nodo_id inválido.');

        const filtroActivo = soloActivas
            ? 'AND rm.activo = true AND lrmn.autorizado_lamda = true AND lrmn.activo_nodo = true'
            : '';

        const res = await pool.query(`
            SELECT
                lrmn.*,
                rm.codigo AS ruta_codigo,
                rm.nombre AS ruta_nombre,
                rm.color AS ruta_color,
                rm.dia_semana_entrega,
                rm.franja_horaria_entrega,
                rm.cierre_dia_semana,
                rm.cierre_hora,
                rm.excepciones_calendario,
                rm.tarifa_neta_default,
                rm.envio_gratis_desde_default,
                rm.activo AS ruta_activa
            FROM public.logistica_rutas_maestras_nodos lrmn
            JOIN public.logistica_rutas_maestras rm ON rm.id = lrmn.ruta_maestra_id
            WHERE lrmn.nodo_id = $1
              ${filtroActivo}
            ORDER BY lrmn.prioridad ASC, rm.dia_semana_entrega ASC, rm.id ASC
        `, [nodoId]);

        return res.rows.map(r => ({
            ...r,
            calendario: CalendarioHelper.calcularProximasSalidasRuta(r)
        }));
    }

    static async listarAsignacionesVecinos(rutaMaestraIdRaw) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        return ruta.asignaciones_vecinos;
    }

    static async guardarAsignacionVecino(rutaMaestraIdRaw, payload = {}) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);

        if (payload.cliente_domicilio_id || payload.bunker_cliente_id) {
            throw new HttpError(
                400,
                'En esta etapa la asignación explícita opera únicamente sobre vecinos de Nodos y sus domicilios, sin clientes mayoristas B2B.'
            );
        }

        const nodoVecinoDomicilioId = normalizarEnteroNullable(payload.nodo_vecino_domicilio_id);
        const nodoVecinoId = nodoVecinoDomicilioId ? null : normalizarEnteroNullable(payload.nodo_vecino_id);
        if (!nodoVecinoDomicilioId && !nodoVecinoId) {
            throw new HttpError(400, 'Debe indicar un nodo_vecino_domicilio_id o nodo_vecino_id válido.');
        }

        const tipoRegla = String(payload.tipo_regla || 'INCLUIR').trim().toUpperCase();
        if (!TIPOS_REGLA_ASIGNACION.has(tipoRegla)) {
            throw new HttpError(400, `tipo_regla inválido (${tipoRegla}). Use INCLUIR o EXCLUIR.`);
        }

        const motivo = payload.motivo ? String(payload.motivo).trim().slice(0, 200) : null;

        if (nodoVecinoDomicilioId) {
            const domCheck = await pool.query(
                `SELECT id, vecino_id, nodo_id, alias FROM public.nodos_vecinos_domicilios WHERE id = $1 AND activo = true LIMIT 1`,
                [nodoVecinoDomicilioId]
            );
            if (domCheck.rows.length === 0) {
                throw new HttpError(404, `Domicilio de vecino #${nodoVecinoDomicilioId} no encontrado o inactivo.`);
            }
            const res = await pool.query(`
                INSERT INTO public.logistica_rutas_maestras_asignaciones (
                    ruta_maestra_id, nodo_vecino_domicilio_id, tipo_regla, motivo
                ) VALUES ($1, $2, $3, $4)
                ON CONFLICT (ruta_maestra_id, nodo_vecino_domicilio_id) WHERE nodo_vecino_domicilio_id IS NOT NULL
                DO UPDATE SET
                    tipo_regla = EXCLUDED.tipo_regla,
                    motivo = EXCLUDED.motivo
                RETURNING *
            `, [ruta.id, nodoVecinoDomicilioId, tipoRegla, motivo]);
            return res.rows[0];
        }

        const vecinoCheck = await pool.query(`SELECT id, nodo_id, nombre_completo FROM public.nodos_vecinos WHERE id = $1 LIMIT 1`, [nodoVecinoId]);
        if (vecinoCheck.rows.length === 0) {
            throw new HttpError(404, `Vecino de nodo #${nodoVecinoId} no encontrado.`);
        }

        const res = await pool.query(`
            INSERT INTO public.logistica_rutas_maestras_asignaciones (
                ruta_maestra_id, nodo_vecino_id, tipo_regla, motivo
            ) VALUES ($1, $2, $3, $4)
            ON CONFLICT (ruta_maestra_id, nodo_vecino_id) WHERE nodo_vecino_id IS NOT NULL
            DO UPDATE SET
                tipo_regla = EXCLUDED.tipo_regla,
                motivo = EXCLUDED.motivo
            RETURNING *
        `, [ruta.id, nodoVecinoId, tipoRegla, motivo]);

        return res.rows[0];
    }

    static async eliminarAsignacion(rutaMaestraIdRaw, asignacionIdRaw) {
        const ruta = await this.obtenerRutaPorId(rutaMaestraIdRaw);
        const asigId = normalizarEnteroNullable(asignacionIdRaw);
        if (!asigId) throw new HttpError(400, 'ID de asignación inválido.');

        const del = await pool.query(
            `DELETE FROM public.logistica_rutas_maestras_asignaciones WHERE id = $1 AND ruta_maestra_id = $2 RETURNING id`,
            [asigId, ruta.id]
        );
        if (del.rows.length === 0) {
            throw new HttpError(404, `Asignación #${asigId} no encontrada en ruta maestra #${ruta.id}.`);
        }
        return { ok: true, id: asigId };
    }

    /**
     * Resuelve cobertura multi-ruta para un Nodo (Checkout público Marca Blanca).
     * Devuelve TODAS las rutas que cubren al comprador (por GPS dentro de polígonos
     * o asignación explícita), ordenadas cronológicamente por próxima entrega.
     */
    static async resolverCoberturaParaNodo({
        nodoId = null,
        nodoSlug = null,
        latitud = null,
        longitud = null,
        codigoPostal = null,
        nodoVecinoId = null,
        nodoVecinoDomicilioId = null,
        subtotalProductos = 0,
        fechaReferencia = null
    } = {}) {
        await this.asegurarEsquema();

        let nodoRes;
        if (normalizarEnteroNullable(nodoId)) {
            nodoRes = await pool.query(
                `SELECT id, slug, nombre_marca, config_paqueteria FROM public.nodos_maestro WHERE id = $1 LIMIT 1`,
                [Number(nodoId)]
            );
        } else if (nodoSlug) {
            nodoRes = await pool.query(
                `SELECT id, slug, nombre_marca, config_paqueteria FROM public.nodos_maestro WHERE LOWER(slug) = LOWER($1) LIMIT 1`,
                [String(nodoSlug).trim()]
            );
        } else {
            throw new HttpError(400, 'Debe especificar nodoId o nodoSlug.');
        }

        if (nodoRes.rows.length === 0) {
            throw new HttpError(404, 'Nodo comercial no encontrado.');
        }
        const nodo = nodoRes.rows[0];
        const coords = extraerCoordenadas(latitud, longitud);
        const cpNorm = GeoPoligonoHelper.normalizarCodigoPostal(codigoPostal);
        const domIdNum = normalizarEnteroNullable(nodoVecinoDomicilioId);
        let vecinoIdNum = normalizarEnteroNullable(nodoVecinoId);
        if (domIdNum && !vecinoIdNum) {
            const domOwner = await pool.query(
                `SELECT vecino_id FROM public.nodos_vecinos_domicilios WHERE id = $1 AND nodo_id = $2 AND activo = true LIMIT 1`,
                [domIdNum, nodo.id]
            );
            vecinoIdNum = domOwner.rows[0]?.vecino_id ? Number(domOwner.rows[0].vecino_id) : null;
        }
        const subtotal = Math.max(0, Number(subtotalProductos) || 0);
        const alicuotaCoberturaNodo = Math.max(0, Number(nodo.config_paqueteria?.alicuota_cobertura_flete_pct || 0));

        const linksRes = await pool.query(`
            SELECT
                lrmn.*,
                rm.codigo AS ruta_codigo,
                rm.nombre AS ruta_nombre,
                rm.color AS ruta_color,
                rm.dia_semana_entrega,
                rm.franja_horaria_entrega,
                rm.cierre_dia_semana,
                rm.cierre_hora,
                rm.excepciones_calendario,
                rm.tarifa_neta_default,
                rm.envio_gratis_desde_default
            FROM public.logistica_rutas_maestras_nodos lrmn
            JOIN public.logistica_rutas_maestras rm ON rm.id = lrmn.ruta_maestra_id
            WHERE lrmn.nodo_id = $1
              AND lrmn.autorizado_lamda = true
              AND lrmn.activo_nodo = true
              AND rm.activo = true
            ORDER BY lrmn.prioridad ASC, rm.dia_semana_entrega ASC, rm.id ASC
        `, [nodo.id]);

        const links = linksRes.rows;
        if (links.length === 0) {
            return {
                nodo_id: nodo.id,
                nodo_slug: nodo.slug,
                nombre_marca: nodo.nombre_marca,
                tiene_rutas_habilitadas: false,
                cobertura_confirmada: false,
                requiere_pin: false,
                rutas_coincidentes: [],
                calendario_nodo: null,
                poligonos_referencia: []
            };
        }

        const rutaIds = links.map(l => l.ruta_maestra_id);

        const [zonasRes, asigsRes] = await Promise.all([
            pool.query(`
                SELECT *
                FROM public.logistica_rutas_maestras_zonas
                WHERE ruta_maestra_id = ANY($1::int[])
                  AND activo = true
                ORDER BY ruta_maestra_id ASC, orden ASC, id ASC
            `, [rutaIds]),
            (vecinoIdNum || domIdNum)
                ? pool.query(`
                    SELECT ruta_maestra_id, nodo_vecino_id, nodo_vecino_domicilio_id, tipo_regla, motivo
                    FROM public.logistica_rutas_maestras_asignaciones
                    WHERE ruta_maestra_id = ANY($1::int[])
                      AND (
                          ($2::int IS NOT NULL AND nodo_vecino_domicilio_id = $2::int)
                          OR ($3::int IS NOT NULL AND nodo_vecino_id = $3::int)
                      )
                `, [rutaIds, domIdNum, vecinoIdNum])
                : Promise.resolve({ rows: [] })
        ]);

        const zonasPorRuta = new Map();
        for (const z of zonasRes.rows) {
            if (!zonasPorRuta.has(z.ruta_maestra_id)) zonasPorRuta.set(z.ruta_maestra_id, []);
            zonasPorRuta.get(z.ruta_maestra_id).push(z);
        }

        const asigPorRuta = new Map();
        for (const a of asigsRes.rows) {
            const ridKey = Number(a.ruta_maestra_id);
            const esDomicilioExacto = Boolean(a.nodo_vecino_domicilio_id && Number(a.nodo_vecino_domicilio_id) === domIdNum);
            const prev = asigPorRuta.get(ridKey);
            // Precedencia determinista: domicilio puntual prevalece sobre regla genérica de vecino
            if (!prev || esDomicilioExacto) {
                asigPorRuta.set(ridKey, a);
            }
        }

        const calendariosHabilitados = [];
        const rutasCoincidentes = [];
        const poligonosReferencia = [];

        for (const link of links) {
            const calendario = CalendarioHelper.calcularProximasSalidasRuta(link, {
                fechaReferencia,
                nombreMarcaNodo: nodo.nombre_marca
            });
            calendariosHabilitados.push(calendario);

            const zonas = zonasPorRuta.get(link.ruta_maestra_id) || [];
            for (const z of zonas) {
                const poli = GeoPoligonoHelper.normalizarPoligono(z.poligono_json);
                if (poli.length >= 3) {
                    poligonosReferencia.push({
                        ruta_maestra_id: link.ruta_maestra_id,
                        zona_id: z.id,
                        color: link.ruta_color,
                        dia_entrega_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega],
                        poligono_json: poli
                    });
                }
            }

            const asig = asigPorRuta.get(link.ruta_maestra_id) || null;
            if (asig && asig.tipo_regla === 'EXCLUIR') {
                continue;
            }

            let origenCobertura = null;
            let zonaMatch = null;
            let pendienteConfirmacionPin = false;

            if (asig && asig.tipo_regla === 'INCLUIR') {
                origenCobertura = 'ASIGNACION_EXPLICITA';
                zonaMatch = zonas[0] || null;
            } else if (coords.valida) {
                for (const z of zonas) {
                    const dentro = GeoPoligonoHelper.estaPuntoDentroDePoligono(coords.lat, coords.lng, z.poligono_json, {
                        bbox: z,
                        incluirBorde: true
                    });
                    if (dentro) {
                        origenCobertura = 'POLIGONO_GPS';
                        zonaMatch = z;
                        break;
                    }
                }
            } else if (cpNorm) {
                // Solo orientativo cuando todavía no existe pin GPS en el checkout
                for (const z of zonas) {
                    const cpsZona = Array.isArray(z.codigos_postales) ? z.codigos_postales : [];
                    if (cpsZona.includes(cpNorm)) {
                        origenCobertura = 'CODIGO_POSTAL_ORIENTATIVO';
                        zonaMatch = z;
                        pendienteConfirmacionPin = true;
                        break;
                    }
                }
            }

            if (!origenCobertura) {
                continue;
            }

            const tarifaBase = link.tarifa_neta_override !== null
                ? Number(link.tarifa_neta_override)
                : (zonaMatch && zonaMatch.tarifa_neta_override !== null
                    ? Number(zonaMatch.tarifa_neta_override)
                    : Number(link.tarifa_neta_default || 0));

            const gratisDesde = link.envio_gratis_desde_override !== null
                ? Number(link.envio_gratis_desde_override)
                : (zonaMatch && zonaMatch.envio_gratis_desde_override !== null
                    ? Number(zonaMatch.envio_gratis_desde_override)
                    : Number(link.envio_gratis_desde_default || 0));

            const bonificadoPorMonto = tarifaBase > 0 && gratisDesde > 0 && subtotal >= gratisDesde;
            const tarifaNeta = bonificadoPorMonto ? 0 : tarifaBase;
            const coberturaFiscalMonto = tarifaNeta > 0 && alicuotaCoberturaNodo > 0
                ? Number((tarifaNeta * (alicuotaCoberturaNodo / 100)).toFixed(2))
                : 0;
            const tarifaFinal = Number((tarifaNeta + coberturaFiscalMonto).toFixed(2));

            // Strict White-Label output: NO exponer "LAMDA" en el payload al comprador
            rutasCoincidentes.push({
                ruta_maestra_id: link.ruta_maestra_id,
                zona_id: zonaMatch ? zonaMatch.id : null,
                titulo_checkout: calendario.titulo_publico,
                modo_coexistencia_postal: link.modo_coexistencia_postal,
                prioridad: Number(link.prioridad || 10),
                origen_cobertura: origenCobertura,
                pendiente_confirmacion_pin: pendienteConfirmacionPin,
                dia_semana_entrega: link.dia_semana_entrega,
                dia_entrega_nombre: CalendarioHelper.DIAS_SEMANA_0_A_6[link.dia_semana_entrega],
                franja_horaria_entrega: calendario.asignada ? calendario.asignada.ventana_retiro : link.franja_horaria_entrega,
                tarifa_base_neta: Number(tarifaBase.toFixed(2)),
                tarifa_neta: Number(tarifaNeta.toFixed(2)),
                cobertura_fiscal_monto: coberturaFiscalMonto,
                tarifa_final: tarifaFinal,
                envio_gratis_desde: Number(gratisDesde.toFixed(2)),
                bonificado_por_monto: bonificadoPorMonto,
                es_sin_cargo: tarifaFinal === 0,
                tarifa_label: tarifaFinal === 0 ? 'Sin cargo' : `$ ${tarifaFinal.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                calendario
            });
        }

        rutasCoincidentes.sort((a, b) => {
            const ta = a.calendario?.asignada?.timestamp_entrega ?? Number.MAX_SAFE_INTEGER;
            const tb = b.calendario?.asignada?.timestamp_entrega ?? Number.MAX_SAFE_INTEGER;
            if (ta !== tb) return ta - tb;
            if (a.prioridad !== b.prioridad) return a.prioridad - b.prioridad;
            return a.ruta_maestra_id - b.ruta_maestra_id;
        });

        const calendarioNodo = CalendarioHelper.combinarCalendariosMultiRuta(calendariosHabilitados);

        return {
            nodo_id: nodo.id,
            nodo_slug: nodo.slug,
            nombre_marca: nodo.nombre_marca,
            tiene_rutas_habilitadas: true,
            cobertura_confirmada: rutasCoincidentes.length > 0 && rutasCoincidentes.some(r => !r.pendiente_confirmacion_pin),
            requiere_pin: !coords.valida,
            rutas_coincidentes: rutasCoincidentes,
            calendario_nodo: calendarioNodo,
            poligonos_referencia: poligonosReferencia
        };
    }

    /**
     * Simulador global para herramientas internas de PC (`/pages/rutas-maestras.html`).
     */
    static async resolverCoberturaGlobalPunto({ latitud, longitud, codigoPostal = null, fechaReferencia = null } = {}) {
        await this.asegurarEsquema();
        const coords = extraerCoordenadas(latitud, longitud);
        const cpNorm = GeoPoligonoHelper.normalizarCodigoPostal(codigoPostal);
        if (!coords.valida && !cpNorm) {
            throw new HttpError(400, 'Debe enviar latitud/longitud válidas o un código postal.');
        }

        const res = await pool.query(`
            SELECT
                rm.*,
                z.id AS zona_id,
                z.codigo AS zona_codigo,
                z.nombre AS zona_nombre,
                z.poligono_json,
                z.bbox_min_lat,
                z.bbox_max_lat,
                z.bbox_min_lng,
                z.bbox_max_lng,
                z.codigos_postales,
                z.tarifa_neta_override,
                z.envio_gratis_desde_override
            FROM public.logistica_rutas_maestras rm
            JOIN public.logistica_rutas_maestras_zonas z ON z.ruta_maestra_id = rm.id
            WHERE rm.activo = true
              AND z.activo = true
            ORDER BY rm.dia_semana_entrega ASC, rm.id ASC, z.orden ASC, z.id ASC
        `);

        const matchesPorRuta = new Map();
        for (const row of res.rows) {
            let matchTipo = null;
            if (coords.valida) {
                const dentro = GeoPoligonoHelper.estaPuntoDentroDePoligono(coords.lat, coords.lng, row.poligono_json, {
                    bbox: row,
                    incluirBorde: true
                });
                if (dentro) matchTipo = 'POLIGONO_GPS';
            } else if (cpNorm && Array.isArray(row.codigos_postales) && row.codigos_postales.includes(cpNorm)) {
                matchTipo = 'CODIGO_POSTAL';
            }

            if (!matchTipo || matchesPorRuta.has(row.id)) continue;

            const tarifa = row.tarifa_neta_override !== null
                ? Number(row.tarifa_neta_override)
                : Number(row.tarifa_neta_default || 0);

            matchesPorRuta.set(row.id, {
                ruta_maestra_id: row.id,
                codigo: row.codigo,
                nombre: row.nombre,
                color: row.color,
                zona_id: row.zona_id,
                zona_codigo: row.zona_codigo,
                zona_nombre: row.zona_nombre,
                match_tipo: matchTipo,
                tarifa_neta: tarifa,
                calendario: CalendarioHelper.calcularProximasSalidasRuta(row, { fechaReferencia })
            });
        }

        return Array.from(matchesPorRuta.values());
    }

    static async obtenerCatalogosAuxiliares() {
        await this.asegurarEsquema();
        const [puntosRes, nodosRes, choferesRes] = await Promise.all([
            pool.query(`SELECT id, nombre, alias, latitud, longitud FROM public.puntos_base WHERE activo = true ORDER BY id ASC`),
            pool.query(`SELECT id, codigo_nodo, slug, nombre_marca, perfil_operativo, activo FROM public.nodos_maestro ORDER BY id ASC`),
            pool.query(`SELECT id, nombre_completo, usuario, rol_id FROM public.usuarios WHERE activo = true ORDER BY nombre_completo ASC`)
        ]);

        return {
            puntos_base: puntosRes.rows,
            nodos_maestro: nodosRes.rows,
            choferes: choferesRes.rows,
            dias_semana: CalendarioHelper.DIAS_SEMANA_0_A_6.map((nombre, id) => ({ id, nombre }))
        };
    }

    static async buscarVecinosDeNodo({ nodoId = null, q = '', limit = 30 } = {}) {
        await this.asegurarEsquema();
        const params = [];
        const where = ['nv.activo = true'];

        if (normalizarEnteroNullable(nodoId)) {
            params.push(Number(nodoId));
            where.push(`nv.nodo_id = $${params.length}`);
        }
        const termino = String(q || '').trim();
        if (termino) {
            params.push(`%${termino}%`);
            where.push(`(nv.nombre_completo ILIKE $${params.length} OR COALESCE(nv.direccion_calle, '') ILIKE $${params.length} OR COALESCE(nv.telefono_whatsapp, '') ILIKE $${params.length})`);
        }
        params.push(Math.max(1, Math.min(100, Number(limit) || 30)));

        const res = await pool.query(`
            SELECT
                nv.id, nv.nodo_id, nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                nv.nombre_completo, nv.telefono_whatsapp, nv.direccion_calle,
                nv.cp_habitual, nv.latitud, nv.longitud
            FROM public.nodos_vecinos nv
            JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
            WHERE ${where.join(' AND ')}
            ORDER BY nv.nombre_completo ASC
            LIMIT $${params.length}
        `, params);

        const vecinoIds = res.rows.map(r => Number(r.id)).filter(Boolean);
        const domsPorVecino = new Map();
        if (vecinoIds.length > 0) {
            const domsRes = await pool.query(
                `SELECT id, vecino_id, nodo_id, ambito, alias, icono, es_predeterminado,
                        calle, altura, sin_numero, piso_depto, localidad,
                        franja_horaria_preferida, latitud, longitud
                 FROM public.nodos_vecinos_domicilios
                 WHERE vecino_id = ANY($1::int[])
                   AND activo = true
                 ORDER BY es_predeterminado DESC, ultimo_uso_at DESC NULLS LAST, id DESC`,
                [vecinoIds]
            );
            for (const d of domsRes.rows) {
                const vid = Number(d.vecino_id);
                if (!domsPorVecino.has(vid)) domsPorVecino.set(vid, []);
                const ico = String(d.icono || 'CASA').toUpperCase();
                const meta = FranjaHelper.ICONOS_DOMICILIO_META[ico] || FranjaHelper.ICONOS_DOMICILIO_META.CASA;
                domsPorVecino.get(vid).push({
                    id: Number(d.id),
                    ambito: d.ambito,
                    alias: FranjaHelper.sanitizarAliasDomicilioLegible(d.alias, ico),
                    icono: ico,
                    emoji: meta.emoji,
                    es_predeterminado: Boolean(d.es_predeterminado),
                    direccion_legible: FranjaHelper.formatearDireccionCalleAlturaLegible(d.calle, d.altura, Boolean(d.sin_numero)),
                    localidad: d.localidad || null,
                    franja_horaria_preferida: d.franja_horaria_preferida || null,
                    latitud: d.latitud != null ? Number(d.latitud) : null,
                    longitud: d.longitud != null ? Number(d.longitud) : null
                });
            }
        }

        return res.rows.map(v => ({
            ...v,
            domicilios: domsPorVecino.get(Number(v.id)) || []
        }));
    }

    /**
     * Asigna posteriormente una Ruta Maestra a un pedido de Nodo Local (`nodos_pedidos_vecinos`),
     * pensado para pedidos ingresados en modo "Captura abierta de punto". Soporta opcionalmente
     * promover el punto alternativo como destino de esta entrega y/o guardar regla `INCLUIR` por domicilio.
     */
    static async asignarRutaAPedidoLocal(pedidoIdRaw, payload = {}) {
        await this.asegurarEsquema();
        const pid = normalizarEnteroNullable(String(pedidoIdRaw || '').replace(/^NL-/i, ''));
        const rutaMaestraId = normalizarEnteroNullable(payload.ruta_maestra_id);
        const guardarVecino = Boolean(payload.guardar_asignacion_vecino);
        const promoverAlternativo = Boolean(payload.promover_alternativo);

        if (!pid) {
            throw new HttpError(400, 'Identificador de pedido local inválido.');
        }
        if (!rutaMaestraId) {
            throw new HttpError(400, 'Debe seleccionar una ruta_maestra_id válida.');
        }

        const rmRes = await pool.query(
            `SELECT * FROM public.logistica_rutas_maestras WHERE id = $1 AND activo = true LIMIT 1`,
            [rutaMaestraId]
        );
        if (rmRes.rows.length === 0) {
            throw new HttpError(404, `Ruta Maestra #${rutaMaestraId} no encontrada o inactiva.`);
        }
        const rm = rmRes.rows[0];

        const { ped, nuevaFechaLabel, domicilioEfectivoId } = await ejecutarTransaccion(async (client) => {
            const pedRes = await client.query(
                `SELECT npv.*,
                        nm.nombre_marca
                 FROM public.nodos_pedidos_vecinos npv
                 JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                 WHERE npv.id = $1
                 LIMIT 1
                 FOR UPDATE OF npv`,
                [pid]
            );
            if (pedRes.rows.length === 0) {
                throw new HttpError(404, `Pedido local NL-${pid} no encontrado.`);
            }
            const pRow = pedRes.rows[0];

            const cal = CalendarioHelper.calcularProximasSalidasRuta(rm, { nombreMarcaNodo: pRow.nombre_marca });
            const asig = cal?.asignada || null;
            const limpiarMb = (t) => String(t || '').replace(/\bLAMDA\b/gi, '').replace(/\s{2,}/g, ' ').trim();
            const fechaLabelCalc = (asig?.label_completo && (!pRow.fecha_entrega_label || /confirmar/i.test(pRow.fecha_entrega_label)))
                ? limpiarMb(asig.label_completo)
                : pRow.fecha_entrega_label;
            const ventanaLabelCalc = (asig?.ventana_retiro && (!pRow.ventana_horaria_label || /confirmar/i.test(pRow.ventana_horaria_label)))
                ? limpiarMb(asig.ventana_retiro)
                : pRow.ventana_horaria_label;

            let domEfectivoId = pRow.domicilio_vecino_id ? Number(pRow.domicilio_vecino_id) : null;

            if (promoverAlternativo) {
                const alt = pRow.entrega_alternativa_json;
                if (!alt || typeof alt !== 'object' || (!alt.direccion_legible && !alt.calle)) {
                    throw new HttpError(400, `El pedido #${pRow.codigo_pedido} no tiene un punto alternativo válido para promover.`);
                }
                const dirAltLegible = FranjaHelper.formatearDireccionCalleAlturaLegible(
                    alt.calle || '',
                    alt.altura || '',
                    Boolean(alt.sin_numero)
                ) || alt.direccion_legible;
                const dirAltCompleta = [
                    `${dirAltLegible}${alt.piso_depto ? ` (${alt.piso_depto})` : ''}`.trim(),
                    alt.localidad || 'La Plata',
                    'Buenos Aires'
                ].filter(Boolean).join(', ').slice(0, 260);

                const jsonConAuditoria = {
                    ...alt,
                    promovido_a_principal: true,
                    promovido_at: new Date().toISOString(),
                    destino_principal_previo: {
                        domicilio_vecino_id: pRow.domicilio_vecino_id ? Number(pRow.domicilio_vecino_id) : null,
                        direccion_entrega: pRow.direccion_entrega || null,
                        calle: pRow.domicilio_calle || null,
                        altura: pRow.domicilio_altura || null,
                        latitud: pRow.latitud != null ? Number(pRow.latitud) : null,
                        longitud: pRow.longitud != null ? Number(pRow.longitud) : null,
                        franja_horaria_cliente: pRow.franja_horaria_cliente || null
                    }
                };
                const altDomId = pRow.domicilio_alternativo_id
                    ? Number(pRow.domicilio_alternativo_id)
                    : (alt.domicilio_id ? Number(alt.domicilio_id) : null);
                domEfectivoId = altDomId || domEfectivoId;

                await client.query(
                    `UPDATE public.nodos_pedidos_vecinos
                     SET ruta_maestra_id = $2::int,
                         fecha_entrega_comprometida = COALESCE($3::date, fecha_entrega_comprometida),
                         fecha_entrega_label = COALESCE($4::varchar, fecha_entrega_label),
                         ventana_horaria_label = COALESCE($5::varchar, ventana_horaria_label),
                         domicilio_vecino_id = COALESCE($6::int, domicilio_vecino_id),
                         domicilio_alternativo_id = NULL,
                         entrega_alternativa_json = $7::jsonb,
                         entrega_alternativa_promovida_at = NOW(),
                         direccion_entrega = $8,
                         domicilio_calle = COALESCE(NULLIF($9::varchar, ''), domicilio_calle),
                         domicilio_altura = COALESCE(NULLIF($10::varchar, ''), domicilio_altura),
                         domicilio_sin_numero = $11,
                         domicilio_piso_depto = $12,
                         domicilio_referencia = COALESCE($13::varchar, domicilio_referencia),
                         latitud = COALESCE($14::numeric, latitud),
                         longitud = COALESCE($15::numeric, longitud),
                         franja_codigo_cliente = COALESCE($16::varchar, franja_codigo_cliente),
                         franja_desde_cliente = COALESCE($17::time, franja_desde_cliente),
                         franja_hasta_cliente = COALESCE($18::time, franja_hasta_cliente),
                         franja_horaria_cliente = COALESCE($19::varchar, franja_horaria_cliente),
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [
                        pid,
                        rutaMaestraId,
                        asig?.fecha_entrega_iso || null,
                        fechaLabelCalc || null,
                        ventanaLabelCalc || null,
                        altDomId,
                        JSON.stringify(jsonConAuditoria),
                        dirAltCompleta,
                        alt.calle || '',
                        alt.altura || '',
                        Boolean(alt.sin_numero),
                        alt.piso_depto || null,
                        alt.referencia || null,
                        alt.latitud != null ? Number(alt.latitud) : null,
                        alt.longitud != null ? Number(alt.longitud) : null,
                        alt.franja_codigo || null,
                        alt.franja_desde || null,
                        alt.franja_hasta || null,
                        alt.franja_horaria || null
                    ]
                );

                await client.query(
                    `UPDATE public.nodos_pedidos_envios_postales
                     SET calle = COALESCE(NULLIF($2::varchar, ''), calle),
                         altura = COALESCE(NULLIF($3::varchar, ''), altura),
                         piso_depto = $4,
                         referencias_domicilio = COALESCE($5::varchar, referencias_domicilio),
                         localidad_nombre = COALESCE(NULLIF($6::varchar, ''), localidad_nombre),
                         updated_at = NOW()
                     WHERE pedido_id = $1::int
                       AND COALESCE(estado_envio, 'PENDIENTE_DESPACHO') NOT IN ('DESPACHADO', 'EN_TRANSITO', 'ENTREGADO')`,
                    [
                        pid,
                        alt.calle || '',
                        alt.altura || '',
                        alt.piso_depto || null,
                        alt.referencia || null,
                        alt.localidad || null
                    ]
                );

                const actorMb = limpiarMb(pRow.nombre_marca || 'Tienda') || 'Tienda';
                const detalleAltMb = limpiarMb(`Entrega coordinada en tu punto alternativo (${alt.alias || 'Alternativo'} — ${dirAltLegible}) para optimizar el recorrido.`);
                await client.query(
                    `INSERT INTO public.nodos_pedidos_eventos_tracking (
                        pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
                     ) VALUES ($1::int, $2::int, $3::int, $4, 'LOGISTICA_PROMOCION_ALTERNATIVO', $5, $6)`,
                    [
                        pid,
                        Number(pRow.nodo_id),
                        Math.max(1, Number(pRow.hito_tracking_actual || 1)),
                        String(pRow.estado_operativo || 'LISTO_RUTA_LAMDA'),
                        actorMb,
                        detalleAltMb
                    ]
                );
            } else {
                await client.query(
                    `UPDATE public.nodos_pedidos_vecinos
                     SET ruta_maestra_id = $2::int,
                         fecha_entrega_comprometida = COALESCE($3::date, fecha_entrega_comprometida),
                         fecha_entrega_label = COALESCE($4::varchar, fecha_entrega_label),
                         ventana_horaria_label = COALESCE($5::varchar, ventana_horaria_label),
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [pid, rutaMaestraId, asig?.fecha_entrega_iso || null, fechaLabelCalc || null, ventanaLabelCalc || null]
                );
            }

            return { ped: pRow, nuevaFechaLabel: fechaLabelCalc, domicilioEfectivoId: domEfectivoId };
        });

        let asignacionVecinoGuardada = false;
        let asignacionPorDomicilio = false;
        if (guardarVecino && (domicilioEfectivoId || ped.vecino_id)) {
            await this.guardarAsignacionVecino(rutaMaestraId, {
                ...(domicilioEfectivoId
                    ? { nodo_vecino_domicilio_id: domicilioEfectivoId }
                    : { nodo_vecino_id: Number(ped.vecino_id) }),
                tipo_regla: 'INCLUIR',
                motivo: `Asignado desde Logística PC (Pedido #${ped.codigo_pedido})`
            });
            asignacionVecinoGuardada = true;
            asignacionPorDomicilio = Boolean(domicilioEfectivoId);
        }

        return {
            pedido_id: pid,
            codigo_pedido: ped.codigo_pedido,
            ruta_maestra_id: rutaMaestraId,
            ruta_maestra_nombre: rm.nombre,
            fecha_entrega_label: nuevaFechaLabel,
            alternativa_promovida: promoverAlternativo,
            asignacion_vecino_guardada: asignacionVecinoGuardada,
            asignacion_por_domicilio: asignacionPorDomicilio
        };
    }
}

RutasMaestrasModel.HttpError = HttpError;

module.exports = RutasMaestrasModel;
