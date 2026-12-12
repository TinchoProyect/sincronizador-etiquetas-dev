'use strict';

const QRCode = require('qrcode');
const crypto = require('crypto');
const { pool } = require('../config/database');
const DomiciliosModel = require('../models/domiciliosModel');
const {
    DomicilioSolicitudesService,
    resolverBaseUrlPublica,
    parsearListaContactosJson
} = require('./domicilioSolicitudesService');

function esHashCheckinValido(hash) {
    return /^[a-z0-9_-]{16,128}$/i.test(String(hash || '').trim());
}

function construirUrlPublicaCheckinRetiro(hash, req = null) {
    const cleanHash = String(hash || '').trim();
    if (!cleanHash) return '';
    return `${resolverBaseUrlPublica(req)}/checkin-retiro/${cleanHash}`;
}

function construirMensajeCortoWhatsappRetiro({ idOrden, clienteNombre, urlPublica }) {
    const cliTxt = String(clienteNombre || '').trim();
    const head = cliTxt ? `📦 Retiro #RT-${idOrden} (${cliTxt})` : `📦 Retiro #RT-${idOrden}`;
    return (
        `${head}\n` +
        `Cargá los datos acá para agilizar el retiro:\n` +
        `${urlPublica}\n\n` +
        `⏱️ Tiempo estimado: 1 a 2 min.`
    );
}

/**
 * Resuelve de forma determinista y sin exponer precios ni costos un código
 * de artículo ingresado por el cliente (código de barras o SKU / número de artículo).
 * Prioridad: coincidencia exacta por código de barras -> exacta case-insensitive por SKU/número.
 */
async function buscarArticuloPorCodigoCanonico(dbClient, codigoRaw) {
    const db = dbClient || pool;
    const clean = String(codigoRaw || '').trim();
    if (clean.length < 2) {
        return { found: false, codigo_buscado: clean };
    }

    try {
        const res = await db.query(
            `WITH candidatos AS (
                SELECT
                    1 AS prioridad,
                    'CHECKIN_CODIGO_BARRAS'::text AS origen,
                    COALESCE(NULLIF(BTRIM(ba.articulo_id), ''), NULLIF(BTRIM(a.numero), '')) AS articulo_numero,
                    COALESCE(
                        NULLIF(BTRIM(ba.descripcion_generada), ''),
                        NULLIF(BTRIM(ba.descripcion), ''),
                        NULLIF(BTRIM(a.nombre), ''),
                        NULLIF(BTRIM(a.numero), ''),
                        NULLIF(BTRIM(ba.articulo_id), '')
                    ) AS descripcion,
                    COALESCE(
                        NULLIF(BTRIM(a.codigo_barras), ''),
                        NULLIF(BTRIM(ba.codigo_barras), ''),
                        NULLIF(BTRIM(ba.propiedades_dinamicas->>'codigo_barras_local'), '')
                    ) AS codigo_barras,
                    ba.kilos_unidad
                FROM public.articulos a
                FULL OUTER JOIN public.bunker_articulos ba
                    ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(a.numero))
                WHERE BTRIM(COALESCE(a.codigo_barras, '')) = $1
                   OR BTRIM(COALESCE(ba.codigo_barras, '')) = $1
                   OR BTRIM(COALESCE(ba.propiedades_dinamicas->>'codigo_barras_local', '')) = $1

                UNION ALL

                SELECT
                    2 AS prioridad,
                    'CHECKIN_SKU'::text AS origen,
                    COALESCE(NULLIF(BTRIM(ba.articulo_id), ''), NULLIF(BTRIM(a.numero), '')) AS articulo_numero,
                    COALESCE(
                        NULLIF(BTRIM(ba.descripcion_generada), ''),
                        NULLIF(BTRIM(ba.descripcion), ''),
                        NULLIF(BTRIM(a.nombre), ''),
                        NULLIF(BTRIM(a.numero), ''),
                        NULLIF(BTRIM(ba.articulo_id), '')
                    ) AS descripcion,
                    COALESCE(
                        NULLIF(BTRIM(a.codigo_barras), ''),
                        NULLIF(BTRIM(ba.codigo_barras), ''),
                        NULLIF(BTRIM(ba.propiedades_dinamicas->>'codigo_barras_local'), '')
                    ) AS codigo_barras,
                    ba.kilos_unidad
                FROM public.articulos a
                FULL OUTER JOIN public.bunker_articulos ba
                    ON UPPER(BTRIM(ba.articulo_id)) = UPPER(BTRIM(a.numero))
                WHERE UPPER(BTRIM(COALESCE(a.numero, ''))) = UPPER($1)
                   OR UPPER(BTRIM(COALESCE(ba.articulo_id, ''))) = UPPER($1)
            )
            SELECT origen, articulo_numero, descripcion, codigo_barras, kilos_unidad
            FROM candidatos
            WHERE articulo_numero IS NOT NULL AND descripcion IS NOT NULL
            ORDER BY prioridad ASC, CHAR_LENGTH(descripcion) DESC
            LIMIT 1`,
            [clean]
        );

        if (res.rowCount === 0) {
            return { found: false, codigo_buscado: clean };
        }
        const row = res.rows[0];
        return {
            found: true,
            articulo_numero: String(row.articulo_numero).trim(),
            descripcion: String(row.descripcion).trim(),
            codigo_barras: row.codigo_barras ? String(row.codigo_barras).trim() : null,
            kilos_unidad: row.kilos_unidad !== null && row.kilos_unidad !== undefined ? Number(row.kilos_unidad) : null,
            origen: row.origen
        };
    } catch (err) {
        console.warn('[RETIROS-CHECKIN] Error en lookup canónico de artículo:', err.message);
        return { found: false, codigo_buscado: clean };
    }
}

function normalizarTelefonoArgentinoCanon(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits.length < 8) return '';
    let canon = digits;
    if (canon.length === 10) {
        canon = `549${canon}`;
    } else if (canon.startsWith('0') && canon.length === 11) {
        canon = `549${canon.slice(1)}`;
    } else if (canon.startsWith('54') && !canon.startsWith('549') && canon.length === 12) {
        canon = `549${canon.slice(2)}`;
    }
    return canon;
}

function validarDatosEtiqueta(body = {}) {
    const sinDatosExplicito = body.sin_datos_etiqueta === true || body.sin_datos_etiqueta === 'true';
    const motivoSin = String(body.motivo_sin_etiqueta ?? '').trim().slice(0, 400);

    if (sinDatosExplicito) {
        if (motivoSin.length < 3) {
            return {
                ok: false,
                error: 'Indicá el Código de Artículo y Nº de Lote, o bien explicá el motivo por el cual no contás con esos datos (mínimo 3 caracteres).'
            };
        }
        return {
            ok: true,
            codigo_articulo_informado: null,
            numero_lote_informado: null,
            sin_datos_etiqueta: true,
            motivo_sin_etiqueta: motivoSin
        };
    }

    const codigo = String(body.codigo_articulo_informado ?? body.articulo_numero ?? '').trim().slice(0, 80);
    const lote = String(body.numero_lote_informado ?? '').trim().slice(0, 80);

    if (codigo && lote) {
        return {
            ok: true,
            codigo_articulo_informado: codigo,
            numero_lote_informado: lote,
            sin_datos_etiqueta: false,
            motivo_sin_etiqueta: null
        };
    }

    if (motivoSin.length < 3) {
        return {
            ok: false,
            error: 'Indicá el Código de Artículo y Nº de Lote, o bien explicá el motivo por el cual no contás con esos datos (mínimo 3 caracteres).'
        };
    }

    return {
        ok: true,
        codigo_articulo_informado: codigo || null,
        numero_lote_informado: lote || null,
        sin_datos_etiqueta: true,
        motivo_sin_etiqueta: motivoSin
    };
}

async function obtenerDomicilioPredeterminadoCliente(dbClient, idCliente) {
    const db = dbClient || pool;
    try {
        const ident = await DomiciliosModel.resolverIdentidadCliente(idCliente);
        const filtro = DomiciliosModel._construirFiltroClienteSql(ident, 1);
        if (filtro.clause === '1=0') return null;

        const orderPrioridad = ident.bunkerClienteId
            ? `CASE WHEN cd.bunker_cliente_id = ${Number(ident.bunkerClienteId)} THEN 0 ELSE 1 END ASC,`
            : '';

        const res = await db.query(
            `SELECT cd.id, cd.alias, cd.direccion, cd.localidad, cd.provincia, cd.latitud, cd.longitud
             FROM public.clientes_domicilios cd
             WHERE ${filtro.clause}
               AND cd.activo = true
             ORDER BY ${orderPrioridad} cd.es_predeterminado DESC, cd.id ASC
             LIMIT 1`,
            filtro.params
        );
        return res.rows[0] || null;
    } catch (err) {
        console.warn('[RETIROS-CHECKIN] No se pudo resolver domicilio predeterminado:', err.message);
        return null;
    }
}

function esNombreGenerico(nom) {
    const s = String(nom || '').trim();
    return !s || /^(cliente(\s+b2b)?|recepci[oó]n|sin nombre)$/i.test(s);
}

function esCargoGenerico(cargoRaw) {
    const c = String(cargoRaw || '').trim();
    return !c || /^(empresa|legacy|ficha\s*cliente|ficha\s*legacy|contacto|sin\s*cargo)$/i.test(c);
}

function normalizarCargoPreset(cargoRaw) {
    const c = String(cargoRaw || '').trim();
    if (esCargoGenerico(c)) return '';
    if (/^(titular|due[nñ]o|due[nñ]a|titular\s*\/\s*due[nñ]o)$/i.test(c)) return 'Titular / Dueño';
    if (/^(encargado|encargada|encargado\/a)$/i.test(c)) return 'Encargado/a';
    if (/^(dep[oó]sito|recepci[oó]n|dep[oó]sito\s*\/\s*recepci[oó]n)$/i.test(c)) return 'Depósito / Recepción';
    if (/^(empleado|empleada|empleado\/a)$/i.test(c)) return 'Empleado/a';
    if (/^(administraci[oó]n|admin|administrativo|administrativa)$/i.test(c)) return 'Administración';
    if (/^mostrador$/i.test(c)) return 'Mostrador';
    return c;
}

function generarContactoRef(idCliente, last10) {
    const secret = process.env.JWT_SECRET || 'lamda_retiros_ref';
    const cli = String(idCliente ?? '').trim().replace(/^0+/, '');
    const dig = String(last10 || '').replace(/\D/g, '').slice(-10);
    const h = crypto.createHmac('sha256', secret).update(`${cli}:${dig}`).digest('hex');
    return `cref_${h.slice(0, 16)}`;
}

function separarNombreApellidoContacto(c, clienteNombre = '') {
    const cliLower = String(clienteNombre || '').trim().toLowerCase();
    const nomPila = String(c?.nombre_pila || '').trim();
    const apeGuardado = String(c?.apellido || '').trim();
    if (nomPila) {
        return { nombre: nomPila, apellido: apeGuardado, esLineaEmpresa: false };
    }
    const rawNom = String(c?.nombre || '').trim();
    if (!rawNom || esNombreGenerico(rawNom) || (cliLower && rawNom.toLowerCase() === cliLower)) {
        return { nombre: '', apellido: '', esLineaEmpresa: true };
    }
    const partes = rawNom.split(/\s+/).filter(Boolean);
    if (partes.length === 1) {
        return { nombre: partes[0], apellido: apeGuardado, esLineaEmpresa: false };
    }
    return {
        nombre: partes.slice(0, -1).join(' '),
        apellido: apeGuardado || partes[partes.length - 1],
        esLineaEmpresa: false
    };
}

async function listarContactosInternosCliente(dbClient, idCliente) {
    const db = dbClient || pool;
    const ident = await DomiciliosModel.resolverIdentidadCliente(idCliente);
    let bcRow = null;
    if (ident.bunkerClienteId) {
        const resBc = await db.query(
            `SELECT id, cliente_nombre, whatsapp_facturas
             FROM public.bunker_clientes
             WHERE id = $1
             LIMIT 1`,
            [ident.bunkerClienteId]
        );
        bcRow = resBc.rows[0] || null;
    }

    const legacyNum = String(ident.legacyClienteId || idCliente || '').trim().replace(/^0+/, '');
    let legRow = null;
    if (legacyNum) {
        const resLeg = await db.query(
            `SELECT cliente_id, nombre, apellido, telefono, telefono_2, celular
             FROM public.clientes
             WHERE ltrim(cliente_id::text, '0') = $1
             LIMIT 1`,
            [legacyNum]
        );
        legRow = resLeg.rows[0] || null;
    }

    const cliNombre = bcRow?.cliente_nombre
        || [legRow?.nombre, legRow?.apellido].filter(Boolean).join(' ').trim()
        || '';

    const lista = [];
    const seenLast10 = new Set();

    if (bcRow) {
        const waList = parsearListaContactosJson(bcRow.whatsapp_facturas, 'whatsapp');
        for (const c of waList) {
            const canon = normalizarTelefonoArgentinoCanon(c.numero);
            const last10 = canon ? canon.slice(-10) : '';
            if (!canon || seenLast10.has(last10)) continue;
            seenLast10.add(last10);
            lista.push({
                ...c,
                numero: canon,
                last10,
                origen_fuente: 'BUNKER'
            });
        }
    }

    if (legRow) {
        const legacyFullNom = [legRow.nombre, legRow.apellido].filter(Boolean).join(' ').trim();
        for (const rawTel of [legRow.celular, legRow.telefono, legRow.telefono_2]) {
            const canon = normalizarTelefonoArgentinoCanon(rawTel);
            const last10 = canon ? canon.slice(-10) : '';
            if (!canon || seenLast10.has(last10)) continue;
            seenLast10.add(last10);
            lista.push({
                nombre: legacyFullNom || cliNombre || 'Ficha Cliente',
                cargo: 'Legacy',
                numero: canon,
                last10,
                origen_fuente: 'LEGACY'
            });
        }
    }

    return { clienteNombre: cliNombre, contactos: lista };
}

/**
 * Devuelve contactos conocidos del cliente con teléfonos estrictamente enmascarados
 * (últimos 4 dígitos) + referencia opaca HMAC para que el check-in público pueda
 * seleccionar o enriquecer un contacto sin exponer números completos.
 */
async function obtenerContactosConocidosClientePublico(dbClient, idCliente) {
    if (!idCliente) return [];
    try {
        const { clienteNombre, contactos } = await listarContactosInternosCliente(dbClient, idCliente);
        const mapped = contactos.map(c => {
            const parsed = separarNombreApellidoContacto(c, clienteNombre);
            const cargoNorm = normalizarCargoPreset(c.cargo);
            const cargoMostrar = parsed.esLineaEmpresa
                ? (esCargoGenerico(c.cargo) ? 'Empresa / Local' : cargoNorm)
                : cargoNorm;
            const labelBase = parsed.esLineaEmpresa
                ? (clienteNombre || String(c.nombre || '').trim() || 'Línea del local')
                : [parsed.nombre, parsed.apellido].filter(Boolean).join(' ').trim();

            return {
                contacto_ref: generarContactoRef(idCliente, c.last10),
                label: labelBase || 'Contacto local',
                nombre: parsed.nombre,
                apellido: parsed.apellido,
                cargo: cargoNorm,
                cargo_display: cargoMostrar,
                celular_mascara: `••• ${c.last10.slice(-4)}`,
                es_linea_empresa: parsed.esLineaEmpresa,
                incompleto: !parsed.nombre || !parsed.apellido || !cargoNorm
            };
        });

        mapped.sort((a, b) => {
            if (a.es_linea_empresa !== b.es_linea_empresa) return a.es_linea_empresa ? 1 : -1;
            if (a.incompleto !== b.incompleto) return a.incompleto ? 1 : -1;
            return a.label.localeCompare(b.label, 'es');
        });
        return mapped;
    } catch (err) {
        console.warn('[RETIROS-CHECKIN] No se pudieron cargar contactos conocidos:', err.message);
        return [];
    }
}

async function resolverContactoPorRef(dbClient, idCliente, contactoRef) {
    const refClean = String(contactoRef || '').trim();
    if (!refClean || !refClean.startsWith('cref_') || !idCliente) return null;
    try {
        const { contactos } = await listarContactosInternosCliente(dbClient, idCliente);
        for (const c of contactos) {
            if (generarContactoRef(idCliente, c.last10) === refClean) {
                return {
                    numero: c.numero,
                    last10: c.last10,
                    contacto: c
                };
            }
        }
        return null;
    } catch (err) {
        console.warn('[RETIROS-CHECKIN] Error resolviendo contacto_ref:', err.message);
        return null;
    }
}

/**
 * Registra o enriquece en public.bunker_clientes.whatsapp_facturas al contacto que
 * realiza el check-in (con deduplicación por últimos 10 dígitos).
 * Los contactos nuevos se crean con enviar_alerta/default_factura/default_resumen = false.
 */
async function vincularContactoRetiroEnClienteBunker(dbClient, {
    idCliente,
    nombre,
    apellido = '',
    cargo = '',
    celular = '',
    origen = 'CHECKIN_RETIRO'
}) {
    const tieneTxExterna = Boolean(dbClient && typeof dbClient.release === 'function');
    const canon = normalizarTelefonoArgentinoCanon(celular);
    if (!canon || !idCliente) {
        return { linked: false, reason: !canon ? 'celular_invalido' : 'cliente_faltante' };
    }

    const ownClient = tieneTxExterna ? null : await pool.connect();
    const db = tieneTxExterna ? dbClient : ownClient;

    try {
        if (!tieneTxExterna) {
            await db.query('BEGIN');
        }

        const ident = await DomiciliosModel.resolverIdentidadCliente(idCliente);
        if (!ident.bunkerClienteId) {
            if (!tieneTxExterna) await db.query('ROLLBACK');
            return { linked: false, reason: 'sin_ficha_bunker' };
        }

        const resCli = await db.query(
            `SELECT id, cliente_nombre, codigo_bunker_cliente, whatsapp_facturas
             FROM public.bunker_clientes
             WHERE id = $1
             LIMIT 1
             FOR UPDATE`,
            [ident.bunkerClienteId]
        );
        if (resCli.rowCount === 0) {
            if (!tieneTxExterna) await db.query('ROLLBACK');
            return { linked: false, reason: 'bunker_no_encontrado' };
        }

    const row = resCli.rows[0];
    const actuales = parsearListaContactosJson(row.whatsapp_facturas, 'whatsapp');
    const last10 = canon.slice(-10);
    const nombreLimpio = String(nombre || '').trim().slice(0, 80);
    const apellidoLimpio = String(apellido || '').trim().slice(0, 80);
    const nombreCompleto = [nombreLimpio, apellidoLimpio].filter(Boolean).join(' ').slice(0, 120);
    const cargoLimpio = String(cargo || '').trim().slice(0, 80);

    let accion = 'created';
    let modificado = false;
    const idxExistente = actuales.findIndex(c => {
        const d = String(c.numero || '').replace(/\D/g, '');
        return d.length >= 8 && d.slice(-10) === last10;
    });

    const listaFinal = [...actuales];
    if (idxExistente >= 0) {
        accion = 'existing';
        const actual = { ...listaFinal[idxExistente] };
        const nomActualStr = String(actual.nombre || '').trim();
        const esNomActualGenerico = esNombreGenerico(nomActualStr)
            || (row.cliente_nombre && nomActualStr.toLowerCase() === String(row.cliente_nombre).trim().toLowerCase());
        const nomActualPalabras = nomActualStr.split(/\s+/).filter(Boolean).length;
        const faltaApellidoActual = !String(actual.apellido || '').trim() && nomActualPalabras <= 1;
        const cargoActualStr = String(actual.cargo || '').trim();
        const cargoActualEsGenerico = esCargoGenerico(cargoActualStr);
        const necesitabaEnriquecer = esNomActualGenerico || faltaApellidoActual || cargoActualEsGenerico;

        if ((esNomActualGenerico || faltaApellidoActual) && nombreCompleto) {
            actual.nombre = nombreCompleto;
            if (nombreLimpio) actual.nombre_pila = nombreLimpio;
            if (apellidoLimpio) actual.apellido = apellidoLimpio;
            modificado = true;
        } else {
            if (!String(actual.nombre_pila || '').trim() && nombreLimpio) {
                actual.nombre_pila = nombreLimpio;
                modificado = true;
            }
            if (!String(actual.apellido || '').trim() && apellidoLimpio) {
                actual.apellido = apellidoLimpio;
                modificado = true;
            }
        }
        if (cargoLimpio && (cargoActualEsGenerico || (necesitabaEnriquecer && cargoLimpio !== cargoActualStr))) {
            actual.cargo = cargoLimpio;
            modificado = true;
        }
        if (!actual.id) {
            actual.id = `cont_${Date.now().toString(36)}_${idxExistente}`;
            modificado = true;
        }
        listaFinal[idxExistente] = actual;
    } else {
        listaFinal.push({
            id: `cont_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            numero: canon,
            nombre: nombreCompleto || row.cliente_nombre || 'Contacto Retiro',
            ...(nombreLimpio ? { nombre_pila: nombreLimpio } : {}),
            ...(apellidoLimpio ? { apellido: apellidoLimpio } : {}),
            cargo: cargoLimpio || 'Contacto',
            enviar_alerta: false,
            default: false,
            default_factura: false,
            default_resumen: false,
            default_difusion: false,
            origen
        });
        modificado = true;
    }

    if (modificado) {
        await db.query(
            `UPDATE public.bunker_clientes
             SET whatsapp_facturas = $1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [JSON.stringify(listaFinal), ident.bunkerClienteId]
        );
    }

    // Best-effort no bloqueante para vincular historial CRM WhatsApp usando SAVEPOINT
    try {
        await db.query('SAVEPOINT sp_crm_wa_link');
        await db.query(
            `UPDATE public.crm_whatsapp_chats
             SET bunker_cliente_id = COALESCE(bunker_cliente_id, $1),
                 codigo_bunker_cliente = COALESCE(NULLIF(TRIM(codigo_bunker_cliente), ''), $2),
                 cliente_nombre = COALESCE(NULLIF(TRIM(cliente_nombre), ''), $3),
                 contacto_nombre = CASE WHEN COALESCE(TRIM(contacto_nombre), '') = '' THEN COALESCE(NULLIF($4, ''), contacto_nombre) ELSE contacto_nombre END,
                 contacto_cargo = CASE WHEN COALESCE(TRIM(contacto_cargo), '') = '' THEN COALESCE(NULLIF($5, ''), contacto_cargo) ELSE contacto_cargo END,
                 es_cliente_bunker = true,
                 updated_at = NOW()
             WHERE RIGHT(REGEXP_REPLACE(COALESCE(telefono_normalizado, ultimos_digitos, ''), '\\D', '', 'g'), 10) = $6
               AND (bunker_cliente_id IS NULL OR bunker_cliente_id = $1)`,
            [
                ident.bunkerClienteId,
                row.codigo_bunker_cliente || null,
                row.cliente_nombre || null,
                nombreCompleto || null,
                cargoLimpio || null,
                last10
            ]
        );
        await db.query('RELEASE SAVEPOINT sp_crm_wa_link');
    } catch (_) {
        try { await db.query('ROLLBACK TO SAVEPOINT sp_crm_wa_link'); } catch (__) {}
    }

        if (!tieneTxExterna) {
            await db.query('COMMIT');
        }

        return {
            linked: true,
            action: accion,
            modified: modificado,
            bunker_cliente_id: ident.bunkerClienteId,
            codigo_bunker_cliente: row.codigo_bunker_cliente || null,
            numero: canon
        };
    } catch (err) {
        if (!tieneTxExterna && ownClient) {
            try { await ownClient.query('ROLLBACK'); } catch (_) {}
        }
        throw err;
    } finally {
        if (ownClient) {
            ownClient.release();
        }
    }
}

async function obtenerInfoEnvioOrden(dbClient, idOrdenRaw, req = null) {
    const db = dbClient || pool;
    const rawStr = String(idOrdenRaw || '').trim();
    const isInt = /^\d+$/.test(rawStr);
    const idInt = isInt ? parseInt(rawStr, 10) : null;

    const res = await db.query(
        `SELECT o.id, o.id_cliente, o.id_ruta, o.id_domicilio_entrega, o.estado_logistico,
                o.estado_tratamiento, o.codigo_qr_hash, o.fecha_creacion,
                o.responsable_nombre, o.responsable_apellido, o.responsable_cargo, o.responsable_celular,
                o.ultimo_envio_checkin_at, o.ultimo_envio_checkin_info,
                c.cliente_id AS legacy_cliente_id, c.nombre AS legacy_nombre, c.apellido AS legacy_apellido,
                c.telefono AS legacy_telefono, c.telefono_2 AS legacy_telefono_2, c.celular AS legacy_celular,
                c.email AS legacy_email,
                bc.id AS bunker_id, bc.codigo_bunker_cliente, bc.cliente_nombre AS bunker_nombre,
                bc.razon_social AS bunker_razon_social
         FROM public.ordenes_tratamiento o
         LEFT JOIN public.clientes c ON o.id_cliente = c.cliente_id
         LEFT JOIN public.bunker_clientes bc ON (
             (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
             OR bc.lomas_soft_id = o.id_cliente::text
         )
         WHERE ($1::integer IS NOT NULL AND o.id = $1)
            OR o.codigo_qr_hash = $2
         LIMIT 1`,
        [idInt, rawStr]
    );

    if (res.rowCount === 0) return null;
    const ord = res.rows[0];

    let contactosWa = [];
    let contactosEmail = [];
    if (ord.bunker_id) {
        const cont = await DomicilioSolicitudesService.obtenerContactosCliente(ord.bunker_id, db);
        contactosWa = cont.contactos_whatsapp || [];
        contactosEmail = cont.contactos_email || [];
    }

    // Fallback no intrusivo a teléfonos/emails de tabla legacy si no aparecen aún
    const seenLast10 = new Set(
        contactosWa
            .map(w => String(w.numero || '').replace(/\D/g, '').slice(-10))
            .filter(d => d.length >= 8)
    );
    for (const rawTel of [ord.legacy_celular, ord.legacy_telefono, ord.legacy_telefono_2]) {
        const canon = normalizarTelefonoArgentinoCanon(rawTel);
        const l10 = canon ? canon.slice(-10) : '';
        if (canon && !seenLast10.has(l10)) {
            seenLast10.add(l10);
            contactosWa.push({
                numero: canon,
                nombre: [ord.legacy_nombre, ord.legacy_apellido].filter(Boolean).join(' ').trim() || 'Ficha Cliente',
                cargo: 'Legacy'
            });
        }
    }

    const legacyMail = String(ord.legacy_email || '').trim().toLowerCase();
    if (legacyMail && legacyMail.includes('@') && !contactosEmail.some(e => e.email === legacyMail)) {
        contactosEmail.push({
            email: legacyMail,
            nombre: ord.bunker_nombre || ord.legacy_nombre || 'Cliente',
            cargo: 'Ficha Legacy'
        });
    }

    const urlPublica = construirUrlPublicaCheckinRetiro(ord.codigo_qr_hash, req);
    let qrDataUrl = null;
    try {
        qrDataUrl = await QRCode.toDataURL(urlPublica, {
            margin: 1,
            width: 240,
            color: { dark: '#0f172a', light: '#ffffff' }
        });
    } catch (_) {}

    const nombreComercial = ord.bunker_nombre
        || [ord.legacy_nombre, ord.legacy_apellido].filter(Boolean).join(' ').trim()
        || `Cliente #${ord.id_cliente}`;

    return {
        orden: {
            id: ord.id,
            id_cliente: ord.id_cliente,
            id_ruta: ord.id_ruta,
            id_domicilio_entrega: ord.id_domicilio_entrega,
            estado_logistico: ord.estado_logistico,
            estado_tratamiento: ord.estado_tratamiento,
            hash: ord.codigo_qr_hash,
            ultimo_envio_checkin_at: ord.ultimo_envio_checkin_at,
            ultimo_envio_checkin_info: ord.ultimo_envio_checkin_info
        },
        cliente: {
            bunker_cliente_id: ord.bunker_id || null,
            codigo_bunker_cliente: ord.codigo_bunker_cliente || null,
            legacy_cliente_id: ord.legacy_cliente_id || ord.id_cliente,
            cliente_nombre: nombreComercial,
            razon_social: ord.bunker_razon_social || null,
            contactos_whatsapp: contactosWa,
            contactos_email: contactosEmail
        },
        url_publica: urlPublica,
        qr_data_url: qrDataUrl
    };
}

async function registrarEnvioLinkCheckin(dbClient, idOrden, infoEnvio = {}) {
    const db = dbClient || pool;
    const res = await db.query(
        `UPDATE public.ordenes_tratamiento
         SET ultimo_envio_checkin_at = NOW(),
             ultimo_envio_checkin_info = $2::jsonb
         WHERE id = $1
         RETURNING id, ultimo_envio_checkin_at, ultimo_envio_checkin_info`,
        [parseInt(idOrden, 10), JSON.stringify(infoEnvio || {})]
    );
    return res.rows[0] || null;
}

module.exports = {
    esHashCheckinValido,
    construirUrlPublicaCheckinRetiro,
    construirMensajeCortoWhatsappRetiro,
    buscarArticuloPorCodigoCanonico,
    normalizarTelefonoArgentinoCanon,
    generarContactoRef,
    obtenerContactosConocidosClientePublico,
    resolverContactoPorRef,
    validarDatosEtiqueta,
    obtenerDomicilioPredeterminadoCliente,
    vincularContactoRetiroEnClienteBunker,
    obtenerInfoEnvioOrden,
    registrarEnvioLinkCheckin
};
