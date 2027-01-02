const db = require('../config/database');
const aparienciaSchema = require('../../shared/aparienciaTiendaSchema');
const coberturaBarrialHelper = require('../../shared/coberturaBarrialHelper');
const { evaluarEstadoRecesoTienda } = require('../utils/recesoTiendaHelper');

let _esquemaAnaliticaReady = false;

function marcarEsquemaAnaliticaListo(estado = true) {
    _esquemaAnaliticaReady = Boolean(estado);
}

const TIPOS_EVENTO_TIENDA_PERMITIDOS = new Set([
    'vista_tienda',
    'vista_seguimiento',
    'vista_mi_cuenta',
    'categoria_seleccionada',
    'busqueda_lupa',
    'vista_producto',
    'clic_que_contiene',
    'clic_coordinar_gestor',
    'video_bienvenida_apertura',
    'video_bienvenida_play',
    'carrito_agregar',
    'carrito_quitar',
    'carrito_vaciar',
    'inicio_checkout',
    'checkout_paso',
    'checkout_abandono',
    'pedido_confirmado',
    'pedido_cancelado',
    'pedido_editado',
    'consulta_seguimiento_whatsapp',
    'consulta_stock_producto',
    'marcar_admin_gestor',
    'recomendacion_wa_clic',
    'recomendacion_link_copiado',
    'auth_otp_verificado',
    'auth_modal_abierto',
    'auth_canal_seleccionado',
    'auth_intento_iniciado',
    'auth_intento_fallido',
    'auth_magic_link_consumido',
    'js_error',
    'api_error',
    'checkout_error',
    'pwa_install_clic',
    'pwa_instalada',
    'mapa_como_llegar_clic'
]);

const TIPOS_EVENTO_ERROR_TIENDA = new Set(['js_error', 'api_error', 'checkout_error']);
const ENTORNOS_NAVEGADOR_VALIDOS = new Set([
    'PWA_Standalone',
    'WhatsApp_CCT',
    'Instagram_WV',
    'Facebook_WV',
    'TikTok_WV',
    'WhatsApp_WV',
    'WebView',
    'Chrome',
    'Safari',
    'Otro'
]);
const _errorRateLimitMap = new Map();

function excedeRateLimitErroresTienda(visitorId) {
    const key = String(visitorId || '').trim();
    if (!key) return false;
    const ahora = Date.now();
    const ventanaMs = 5 * 60 * 1000;
    let timestamps = _errorRateLimitMap.get(key) || [];
    timestamps = timestamps.filter(ts => (ahora - ts) < ventanaMs);
    if (timestamps.length >= 15) {
        _errorRateLimitMap.set(key, timestamps);
        return true;
    }
    timestamps.push(ahora);
    if (_errorRateLimitMap.size > 1500) {
        for (const [k, arr] of _errorRateLimitMap.entries()) {
            const vig = arr.filter(ts => (ahora - ts) < ventanaMs);
            if (vig.length === 0) _errorRateLimitMap.delete(k);
        }
    }
    _errorRateLimitMap.set(key, timestamps);
    return false;
}

function detectarEntornoNavegadorNodo(uaRaw = '', hintCliente = '') {
    const hint = String(hintCliente || '').trim();
    if (hint && ENTORNOS_NAVEGADOR_VALIDOS.has(hint)) {
        return hint;
    }
    const ua = String(uaRaw || '');
    const uaLow = ua.toLowerCase();
    if (/instagram/i.test(uaLow)) return 'Instagram_WV';
    if (/fban\/|fbav\/|fb_iab/i.test(uaLow)) return 'Facebook_WV';
    if (/bytedancewebview|musical_ly|tiktok/i.test(uaLow)) return 'TikTok_WV';
    if (/whatsapp/i.test(uaLow)) return 'WhatsApp_WV';
    if (/crios|chrome|chromium/i.test(uaLow)) return 'Chrome';
    if (/safari/i.test(uaLow) && !/chrome|crios/i.test(uaLow)) return 'Safari';
    return 'Otro';
}

const ROLES_TRAFICO_PERMITIDOS = new Set(['CLIENTE', 'NODO_GESTOR', 'LAMDA_SUPERADMIN', 'BOT']);

let _cacheTelefonosInternos = { lista: null, expiresAt: 0 };

function formatearFechaIsoAArtDisplay(isoFecha) {
    const s = String(isoFecha || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(.*)$/);
    if (!m) return s || '—';
    return `${m[3]}/${m[2]}/${m[1]}${m[4] || ''}`;
}

function formatearFechaHoraArt(dateOrIso) {
    if (!dateOrIso) return '—';
    if (typeof dateOrIso === 'string' && /^\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}/.test(dateOrIso.trim())) {
        return dateOrIso.trim().slice(0, 16);
    }
    try {
        const d = dateOrIso instanceof Date ? dateOrIso : new Date(dateOrIso);
        if (Number.isNaN(d.getTime())) return formatearFechaIsoAArtDisplay(String(dateOrIso));
        const parts = new Intl.DateTimeFormat('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(d);
        const get = (t) => parts.find(p => p.type === t)?.value || '00';
        return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
    } catch (_) {
        return String(dateOrIso);
    }
}

function formatearAntiguedadLegible(segundosRaw) {
    const seg = Math.max(0, Math.round(Number(segundosRaw || 0)));
    if (seg < 60) return 'hace menos de 1 min';
    const min = Math.round(seg / 60);
    if (min < 60) return `hace ${min} min`;
    const hs = Math.floor(min / 60);
    const remMin = min % 60;
    if (hs < 24) {
        return remMin > 0 ? `hace ${hs} hs ${remMin} min` : `hace ${hs} ${hs === 1 ? 'hora' : 'hs'}`;
    }
    const dias = Math.floor(hs / 24);
    const remHs = hs % 24;
    return remHs > 0 ? `hace ${dias} ${dias === 1 ? 'día' : 'días'} ${remHs} hs` : `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;
}

function telefonosCoinciden(telA, telB) {
    const a = normalizarTelefonoSimple(telA);
    const b = normalizarTelefonoSimple(telB);
    if (!a || !b || a.length < 7 || b.length < 7) return false;
    if (a === b) return true;
    const u8a = a.slice(-8);
    const u8b = b.slice(-8);
    return u8a.length >= 8 && u8a === u8b;
}

function extraerTelefonosGestorNodo(nodo = {}) {
    const out = [];
    if (nodo.gestor_telefono) out.push(String(nodo.gestor_telefono));
    const cfgPub = (nodo.config_perfil_publico && typeof nodo.config_perfil_publico === 'object')
        ? nodo.config_perfil_publico
        : {};
    if (cfgPub.whatsapp_activo_numero) out.push(String(cfgPub.whatsapp_activo_numero));
    if (cfgPub.whatsapp_tienda) out.push(String(cfgPub.whatsapp_tienda));
    if (Array.isArray(cfgPub.whatsapp_lineas)) {
        for (const ln of cfgPub.whatsapp_lineas) {
            if (ln && ln.numero) out.push(String(ln.numero));
        }
    }
    return out;
}

async function obtenerTelefonosInternosPrueba(runner = null, { forzar = false } = {}) {
    const ahora = Date.now();
    if (!runner && !forzar && _cacheTelefonosInternos.lista && _cacheTelefonosInternos.expiresAt > ahora) {
        return _cacheTelefonosInternos.lista;
    }
    const q = runner || db;
    await asegurarEsquemaAnaliticaNodos(runner || null);
    const res = await q.query(
        `SELECT telefonos_internos_prueba
         FROM public.nodos_configuracion_canal
         WHERE id = 1
         LIMIT 1`
    ).catch(() => ({ rows: [] }));
    const rawArr = Array.isArray(res.rows[0]?.telefonos_internos_prueba)
        ? res.rows[0].telefonos_internos_prueba
        : [];
    const norm = [];
    const vistos = new Set();
    for (const item of rawArr) {
        const rawTel = typeof item === 'string' ? item : (item?.telefono_display || item?.telefono_normalizado || item?.telefono || '');
        const telN = normalizarTelefonoSimple(rawTel);
        if (!telN || telN.length < 8 || vistos.has(telN)) continue;
        vistos.add(telN);
        norm.push({
            telefono_normalizado: telN,
            telefono_display: limpiarTextoCorto(typeof item === 'object' ? (item.telefono_display || rawTel) : rawTel, 40) || telN,
            etiqueta: limpiarTextoCorto(typeof item === 'object' ? item.etiqueta : '', 80) || 'Equipo Interno LAMDA'
        });
    }
    if (!runner) {
        _cacheTelefonosInternos = { lista: norm, expiresAt: ahora + 30000 };
    }
    return norm;
}

async function clasificarRolTraficoServidor({
    nodo = null,
    telNorm = null,
    esIaBot = false,
    flagClienteAdmin = null,
    rolClienteHint = null,
    etiquetaCliente = null,
    telefonosInternos = null,
    runner = null
} = {}) {
    if (esIaBot) {
        return { rol_trafico: 'BOT', es_admin_gestor: false, etiqueta_auto: null };
    }
    const internos = Array.isArray(telefonosInternos)
        ? telefonosInternos
        : await obtenerTelefonosInternosPrueba(runner);

    if (telNorm && telNorm.length >= 7) {
        const matchInt = internos.find(it => telefonosCoinciden(it.telefono_normalizado, telNorm));
        if (matchInt) {
            return {
                rol_trafico: 'LAMDA_SUPERADMIN',
                es_admin_gestor: true,
                etiqueta_auto: matchInt.etiqueta || 'Equipo Interno LAMDA'
            };
        }
        const telsGestor = extraerTelefonosGestorNodo(nodo || {});
        if (telsGestor.some(tg => telefonosCoinciden(tg, telNorm))) {
            return {
                rol_trafico: 'NODO_GESTOR',
                es_admin_gestor: true,
                etiqueta_auto: `Gestor ${(nodo?.nombre_marca || nodo?.slug || '').trim()}`.trim()
            };
        }
    }

    const hintUp = String(rolClienteHint || '').trim().toUpperCase();
    const etqClean = limpiarTextoCorto(etiquetaCliente, 120) || '';
    if (flagClienteAdmin === true) {
        if (hintUp === 'LAMDA_SUPERADMIN' || /superadmin|admin\s*lamda|panel\s*interno|prueba\s*m[oó]vil/i.test(etqClean)) {
            return {
                rol_trafico: 'LAMDA_SUPERADMIN',
                es_admin_gestor: true,
                etiqueta_auto: etqClean || 'Superadmin / Interno LAMDA'
            };
        }
        return {
            rol_trafico: 'NODO_GESTOR',
            es_admin_gestor: true,
            etiqueta_auto: etqClean || `Gestor ${(nodo?.nombre_marca || nodo?.slug || '').trim()}`.trim()
        };
    }

    return { rol_trafico: 'CLIENTE', es_admin_gestor: false, etiqueta_auto: null };
}

async function reclasificarPorTelefonosInternosPrueba(internos = [], runner = db) {
    if (!Array.isArray(internos) || internos.length === 0) return { visitantes_actualizados: 0 };
    const telsNorm = internos.map(x => x.telefono_normalizado).filter(Boolean);
    const sufijos8 = telsNorm.map(t => t.slice(-8)).filter(s => s.length >= 8);
    if (telsNorm.length === 0) return { visitantes_actualizados: 0 };

    const visRes = await runner.query(
        `UPDATE public.nodos_tienda_visitantes
         SET rol_trafico = 'LAMDA_SUPERADMIN',
             es_admin_gestor = true,
             etiqueta_dispositivo = COALESCE(NULLIF(TRIM(etiqueta_dispositivo), ''), 'Equipo Interno LAMDA')
         WHERE (telefono_normalizado = ANY($1::text[])
                OR RIGHT(COALESCE(telefono_normalizado, ''), 8) = ANY($2::text[]))
           AND (rol_trafico <> 'LAMDA_SUPERADMIN' OR es_admin_gestor = false)
         RETURNING visitor_id`,
        [telsNorm, sufijos8]
    );

    await runner.query(
        `UPDATE public.nodos_tienda_eventos e
         SET rol_trafico = 'LAMDA_SUPERADMIN',
             es_admin_gestor = true
         FROM public.nodos_tienda_visitantes v
         WHERE v.visitor_id = e.visitor_id
           AND v.rol_trafico = 'LAMDA_SUPERADMIN'
           AND e.es_ia_bot = false
           AND (e.rol_trafico <> 'LAMDA_SUPERADMIN' OR e.es_admin_gestor = false)`
    );

    await runner.query(
        `UPDATE public.nodos_tienda_carritos_activos c
         SET rol_trafico = 'LAMDA_SUPERADMIN',
             es_admin_gestor = true
         WHERE (
             c.telefono_normalizado = ANY($1::text[])
             OR RIGHT(COALESCE(c.telefono_normalizado, ''), 8) = ANY($2::text[])
             OR EXISTS (
                 SELECT 1 FROM public.nodos_tienda_visitantes v
                 WHERE v.visitor_id = c.visitor_id AND v.rol_trafico = 'LAMDA_SUPERADMIN'
             )
         )
           AND (c.rol_trafico <> 'LAMDA_SUPERADMIN' OR c.es_admin_gestor = false)`,
        [telsNorm, sufijos8]
    );

    return { visitantes_actualizados: visRes.rowCount || 0 };
}

async function guardarTelefonosInternosPrueba(listaIn = [], runner = null) {
    const q = runner || db;
    await asegurarEsquemaAnaliticaNodos(runner || null);
    const items = Array.isArray(listaIn) ? listaIn : [];
    const limpios = [];
    const vistos = new Set();
    for (const raw of items) {
        const rawTel = typeof raw === 'string' ? raw : (raw?.telefono_display || raw?.telefono || raw?.telefono_normalizado || '');
        const telN = normalizarTelefonoSimple(rawTel);
        if (!telN || telN.length < 8 || vistos.has(telN)) continue;
        vistos.add(telN);
        const etq = limpiarTextoCorto(typeof raw === 'object' ? raw.etiqueta : '', 80) || 'Equipo Interno LAMDA';
        limpios.push({
            telefono_normalizado: telN,
            telefono_display: limpiarTextoCorto(typeof raw === 'object' ? (raw.telefono_display || rawTel) : rawTel, 40) || telN,
            etiqueta: etq
        });
    }

    await q.query(
        `UPDATE public.nodos_configuracion_canal
         SET telefonos_internos_prueba = $1::jsonb,
             updated_at = NOW()
         WHERE id = 1`,
        [JSON.stringify(limpios)]
    );
    _cacheTelefonosInternos = { lista: limpios, expiresAt: Date.now() + 30000 };
    const reclas = await reclasificarPorTelefonosInternosPrueba(limpios, q);
    return { ok: true, telefonos: limpios, reclasificados: reclas.visitantes_actualizados };
}

async function clasificarVisitanteManualDesdeCentro(visitorId, {
    rol_trafico = 'LAMDA_SUPERADMIN',
    agregar_telefono_interno = false,
    etiqueta = null
} = {}, runner = null) {
    const vid = limpiarTextoCorto(visitorId, 80);
    if (!vid) {
        const err = new Error('visitor_id requerido.');
        err.statusCode = 400;
        throw err;
    }
    const rolUp = String(rol_trafico || 'LAMDA_SUPERADMIN').trim().toUpperCase();
    if (!['CLIENTE', 'NODO_GESTOR', 'LAMDA_SUPERADMIN'].includes(rolUp)) {
        const err = new Error('rol_trafico inválido.');
        err.statusCode = 400;
        throw err;
    }
    const q = runner || db;
    await asegurarEsquemaAnaliticaNodos(runner || null);
    const esAdmin = rolUp !== 'CLIENTE';
    const etqLimpia = limpiarTextoCorto(etiqueta, 120) ||
        (rolUp === 'LAMDA_SUPERADMIN' ? 'Interno LAMDA (manual)' : (rolUp === 'NODO_GESTOR' ? 'Gestor Nodo (manual)' : null));

    const matchOrphan = vid.match(/^ch_orphan_(\d+)$/);
    const orphanChId = matchOrphan ? Number(matchOrphan[1]) : null;
    let orphanRow = null;
    if (orphanChId) {
        const orphRes = await q.query(
            `SELECT id, nodo_id, vecino_id, nombre_sugerido, telefono_normalizado, visitor_id
             FROM public.nodos_auth_challenges
             WHERE id = $1::int
             LIMIT 1`,
            [orphanChId]
        );
        orphanRow = orphRes.rows[0] || null;
    }
    const vidTarget = (orphanRow && orphanRow.visitor_id) ? String(orphanRow.visitor_id).trim() : vid;

    const visUpd = await q.query(
        `UPDATE public.nodos_tienda_visitantes
         SET rol_trafico = $2::varchar,
             es_admin_gestor = $3::boolean,
             etiqueta_dispositivo = CASE WHEN $3::boolean THEN COALESCE($4::varchar, etiqueta_dispositivo, 'Interno') ELSE NULL END
         WHERE visitor_id = $1::varchar
         RETURNING visitor_id, vecino_nombre, vecino_telefono, telefono_normalizado`,
        [vidTarget, rolUp, esAdmin, etqLimpia]
    );

    const evUpd = await q.query(
        `UPDATE public.nodos_tienda_eventos
         SET rol_trafico = $2::varchar,
             es_admin_gestor = $3::boolean
         WHERE visitor_id = $1::varchar
           AND es_ia_bot = false`,
        [vidTarget, rolUp, esAdmin]
    );

    const cartUpd = await q.query(
        `UPDATE public.nodos_tienda_carritos_activos
         SET rol_trafico = $2::varchar,
             es_admin_gestor = $3::boolean
         WHERE visitor_id = $1::varchar
         RETURNING nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado`,
        [vidTarget, rolUp, esAdmin]
    );

    let rowVis = visUpd.rows[0] || null;
    if (!rowVis && ((cartUpd.rowCount || 0) > 0 || (evUpd.rowCount || 0) > 0)) {
        const refCart = cartUpd.rows[0] || {};
        const insVis = await q.query(
            `INSERT INTO public.nodos_tienda_visitantes (
                visitor_id, ultimo_nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
                rol_trafico, es_admin_gestor, etiqueta_dispositivo, dispositivo_modo, sistema_operativo, ultimo_origen_trafico
             ) VALUES (
                $1::varchar, $2::int, $3::int, $4::varchar, $5::varchar, $6::varchar,
                $7::varchar, $8::boolean, $9::varchar, 'Celular', 'Otro', 'Directo'
             )
             ON CONFLICT (visitor_id) DO UPDATE SET
                rol_trafico = EXCLUDED.rol_trafico,
                es_admin_gestor = EXCLUDED.es_admin_gestor,
                etiqueta_dispositivo = CASE WHEN EXCLUDED.es_admin_gestor THEN COALESCE(EXCLUDED.etiqueta_dispositivo, public.nodos_tienda_visitantes.etiqueta_dispositivo, 'Interno') ELSE NULL END
             RETURNING visitor_id, vecino_nombre, vecino_telefono, telefono_normalizado`,
            [
                vidTarget,
                refCart.nodo_id ? Number(refCart.nodo_id) : null,
                refCart.vecino_id ? Number(refCart.vecino_id) : null,
                refCart.vecino_nombre || null,
                refCart.vecino_telefono || null,
                refCart.telefono_normalizado || null,
                rolUp,
                esAdmin,
                esAdmin ? etqLimpia : null
            ]
        );
        rowVis = insVis.rows[0] || null;
    }

    if (!rowVis && !orphanRow && (cartUpd.rowCount || 0) === 0 && (evUpd.rowCount || 0) === 0) {
        const err = new Error('Visitante no encontrado.');
        err.statusCode = 404;
        throw err;
    }

    const chTelsRes = await q.query(
        `SELECT telefono_normalizado, nombre_sugerido
         FROM public.nodos_auth_challenges
         WHERE ($1::varchar IS NOT NULL AND visitor_id = $1::varchar)
            OR ($2::int IS NOT NULL AND id = $2::int)`,
        [vidTarget || null, orphanChId || null]
    );
    const telsSet = new Set();
    const agregarTelCand = (raw) => {
        const n = normalizarTelefonoSimple(raw);
        if (n) telsSet.add(n);
    };
    agregarTelCand(rowVis?.telefono_normalizado);
    agregarTelCand(rowVis?.vecino_telefono);
    for (const rc of (cartUpd.rows || [])) {
        agregarTelCand(rc.telefono_normalizado);
        agregarTelCand(rc.vecino_telefono);
    }
    for (const rch of (chTelsRes.rows || [])) {
        agregarTelCand(rch.telefono_normalizado);
    }
    const telPrincipalRef = rowVis?.telefono_normalizado
        || orphanRow?.telefono_normalizado
        || chTelsRes.rows.find(r => r.telefono_normalizado)?.telefono_normalizado
        || Array.from(telsSet)[0]
        || null;
    const nombreRef = rowVis?.vecino_nombre
        || orphanRow?.nombre_sugerido
        || chTelsRes.rows.find(r => r.nombre_sugerido)?.nombre_sugerido
        || null;

    let telAgregado = false;
    let telQuitado = false;
    if (esAdmin && agregar_telefono_interno && telPrincipalRef) {
        const actuales = await obtenerTelefonosInternosPrueba(q, { forzar: true });
        if (!actuales.some(t => telefonosCoinciden(t.telefono_normalizado, telPrincipalRef))) {
            actuales.push({
                telefono_normalizado: normalizarTelefonoSimple(telPrincipalRef) || telPrincipalRef,
                telefono_display: rowVis?.vecino_telefono || telPrincipalRef,
                etiqueta: nombreRef ? `${nombreRef} (Interno)` : (etqLimpia || 'Equipo Interno LAMDA')
            });
            await guardarTelefonosInternosPrueba(actuales, q);
            telAgregado = true;
        }
    } else if (!esAdmin && telsSet.size > 0) {
        const listaTels = Array.from(telsSet);
        const actuales = await obtenerTelefonosInternosPrueba(q, { forzar: true });
        const filtrados = actuales.filter(t => !listaTels.some(cand => telefonosCoinciden(t.telefono_normalizado, cand)));
        if (filtrados.length < actuales.length) {
            await guardarTelefonosInternosPrueba(filtrados, q);
            telQuitado = true;
        }
        const sufijos10 = listaTels.map(t => t.slice(-10)).filter(s => s.length >= 8);
        if (sufijos10.length > 0) {
            const visTelUpd = await q.query(
                `UPDATE public.nodos_tienda_visitantes
                 SET rol_trafico = 'CLIENTE',
                     es_admin_gestor = false,
                     etiqueta_dispositivo = NULL
                 WHERE (telefono_normalizado = ANY($1::text[])
                        OR RIGHT(REGEXP_REPLACE(COALESCE(telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = ANY($2::text[]))
                   AND (rol_trafico <> 'CLIENTE' OR es_admin_gestor = true)
                 RETURNING visitor_id`,
                [listaTels, sufijos10]
            );
            const vidsExtra = visTelUpd.rows.map(r => r.visitor_id).filter(Boolean);
            if (vidsExtra.length > 0) {
                await q.query(
                    `UPDATE public.nodos_tienda_eventos
                     SET rol_trafico = 'CLIENTE',
                         es_admin_gestor = false
                     WHERE visitor_id = ANY($1::varchar[])
                       AND es_ia_bot = false
                       AND (rol_trafico <> 'CLIENTE' OR es_admin_gestor = true)`,
                    [vidsExtra]
                );
            }
            await q.query(
                `UPDATE public.nodos_tienda_carritos_activos
                 SET rol_trafico = 'CLIENTE',
                     es_admin_gestor = false
                 WHERE (telefono_normalizado = ANY($1::text[])
                        OR RIGHT(REGEXP_REPLACE(COALESCE(telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = ANY($2::text[])
                        OR ($3::text[] IS NOT NULL AND visitor_id = ANY($3::varchar[])))
                   AND (rol_trafico <> 'CLIENTE' OR es_admin_gestor = true)`,
                [listaTels, sufijos10, vidsExtra.length > 0 ? vidsExtra : null]
            );
        }
    }

    return {
        ok: true,
        visitor_id: vid,
        rol_trafico: rolUp,
        es_admin_gestor: esAdmin,
        telefono_agregado_a_internos: telAgregado,
        telefono_quitado_de_internos: telQuitado
    };
}

function limpiarTextoCorto(val, maxLen = 160) {
    if (val === undefined || val === null) return null;
    const limpio = String(val).replace(/[\u0000-\u001f]+/g, ' ').trim();
    if (!limpio) return null;
    return limpio.slice(0, maxLen);
}

function normalizarTelefonoSimple(raw) {
    const soloDigitos = String(raw || '').replace(/\D+/g, '');
    if (!soloDigitos) return '';
    if (soloDigitos.startsWith('549') && soloDigitos.length >= 12) return soloDigitos.slice(3);
    if (soloDigitos.startsWith('54') && soloDigitos.length >= 11) return soloDigitos.slice(2);
    if (soloDigitos.startsWith('0') && soloDigitos.length >= 11) return soloDigitos.slice(1);
    return soloDigitos;
}

/**
 * Reutiliza la convención de detección de dispositivos/bots de LAMDA (B2B + Web Pública),
 * distinguiendo navegadores in-app reales (Instagram, TikTok, Facebook) de crawlers automáticos.
 */
function detectarAgenteOSistemaNodo(uaRaw = '') {
    const ua = String(uaRaw || '');
    const uaLow = ua.toLowerCase();

    const esWhatsappCrawlerSinNavegador = uaLow.startsWith('whatsapp/') && !uaLow.includes('mozilla/');
    const esCrawlerAutomatico = esWhatsappCrawlerSinNavegador ||
        /googlebot|bingbot|gptbot|chatgpt-user|oai-searchbot|claudebot|anthropic-ai|perplexitybot|facebookexternalhit|facebot|twitterbot|telegrambot|slackbot|discordbot|linkedinbot|applebot|bytespider|petalbot|semrushbot|ahrefsbot|mj12bot|headlesschrome|lighthouse|uptimerobot|pingdom|curl\/|python-requests|go-http-client|axios\//i.test(ua);

    if (esCrawlerAutomatico) {
        let botNombre = 'Bot / Crawler';
        if (/whatsapp|facebookexternalhit|facebot|telegrambot|twitterbot|slackbot|discordbot/i.test(ua)) {
            botNombre = 'Preview Red Social';
        } else if (/gptbot|chatgpt|oai-searchbot|claudebot|anthropic|perplexity/i.test(ua)) {
            botNombre = 'Agente IA';
        } else if (/googlebot|bingbot|applebot/i.test(ua)) {
            botNombre = 'Buscador';
        }
        return {
            esIaBot: true,
            modo: 'Bot/IA',
            sistema: botNombre
        };
    }

    const esMovil = /android|iphone|ipad|ipod|mobile|iemobile|opera mini/i.test(uaLow);
    let sistema = 'Otro';
    if (uaLow.includes('android')) sistema = 'Android';
    else if (uaLow.includes('iphone') || uaLow.includes('ipad') || uaLow.includes('ipod')) sistema = 'iPhone / iOS';
    else if (uaLow.includes('windows')) sistema = 'Windows PC';
    else if (uaLow.includes('mac os') || uaLow.includes('macintosh')) sistema = 'Mac';
    else if (uaLow.includes('linux')) sistema = 'Linux';

    return {
        esIaBot: false,
        modo: esMovil ? 'Celular' : 'PC',
        sistema
    };
}

/**
 * Clasifica el origen de tráfico combinando utm_source, utm_medium, ref, referrer y firmas de in-app browsers.
 */
function detectarOrigenTraficoNodo({
    utm_source = '',
    utm_medium = '',
    utm_campaign = '',
    ref_param = '',
    referrer = '',
    user_agent = ''
} = {}) {
    const src = String(utm_source || '').trim().toLowerCase();
    const med = String(utm_medium || '').trim().toLowerCase();
    const camp = String(utm_campaign || '').trim().toLowerCase();
    const ref = String(ref_param || '').trim().toLowerCase();
    const docRef = String(referrer || '').trim().toLowerCase();
    const ua = String(user_agent || '').toLowerCase();

    const bolsaExplicita = `${src} ${med} ${camp} ${ref}`;

    if (/\b(qr|afiche|cartel|folleto|flyer|impreso|vidriera|mostrador)\b/.test(bolsaExplicita)) {
        return 'QR Afiche';
    }
    if (ref === 'recomendacion_cliente' || med === 'recomendacion' || camp === 'boca_a_boca' || bolsaExplicita.includes('recomendacion_cliente')) {
        return 'Recomendación Cliente';
    }
    if (/\b(whatsapp|wsp|wa)\b/.test(bolsaExplicita) || docRef.includes('whatsapp.com') || docRef.includes('wa.me')) {
        return 'WhatsApp';
    }
    if (/\b(instagram|ig|insta|reels)\b/.test(bolsaExplicita) || docRef.includes('instagram.com') || ua.includes('instagram')) {
        return 'Instagram';
    }
    if (/\b(tiktok|tt)\b/.test(bolsaExplicita) || docRef.includes('tiktok.com') || /bytedancewebview|musical_ly|tiktok/i.test(ua)) {
        return 'TikTok';
    }
    if (/\b(facebook|fb|meta)\b/.test(bolsaExplicita) || docRef.includes('facebook.com') || docRef.includes('fb.me') || /fban\/|fbav\//i.test(ua)) {
        return 'Facebook';
    }
    if (/\b(google|gads|sem|seo)\b/.test(bolsaExplicita) || docRef.includes('google.com') || docRef.includes('google.com.ar')) {
        return 'Google';
    }
    if (docRef.includes('centro-nodos-analitica') || docRef.includes('pizarra-simulacion') || /\b(panel_lamda|admin|gestor)\b/.test(bolsaExplicita)) {
        return 'Panel Interno';
    }
    if (src) {
        return src.charAt(0).toUpperCase() + src.slice(1, 32);
    }
    return 'Directo';
}

function sanitizarSnapshotCarrito(rawSnapshot) {
    if (!Array.isArray(rawSnapshot)) return [];
    const limpio = [];
    for (const item of rawSnapshot.slice(0, 35)) {
        if (!item || typeof item !== 'object') continue;
        const cantidad = Math.max(0, Math.round(Number(item.cantidad || 0)));
        if (cantidad <= 0) continue;
        const precio = Math.max(0, Number(item.precio || item.precio_venta_vecino || 0));
        const subtotal = Math.max(0, Number(item.subtotal !== undefined ? item.subtotal : (precio * cantidad)));
        limpio.push({
            oferta_id: item.oferta_id ? Number(item.oferta_id) : null,
            sku: limpiarTextoCorto(item.sku || item.sku_nodo, 60) || '',
            nombre: limpiarTextoCorto(item.nombre || item.nombre_publico, 160) || 'Producto',
            presentacion: limpiarTextoCorto(item.presentacion || item.presentacion_etiqueta, 80) || '',
            cantidad,
            precio: Number(precio.toFixed(2)),
            subtotal: Number(subtotal.toFixed(2))
        });
    }
    return limpio;
}

async function ejecutarMigracionAnaliticaNodos(clientOrDb = null) {
    const runner = clientOrDb || db;

    await runner.query(`
        CREATE TABLE IF NOT EXISTS public.nodos_tienda_visitantes (
            id SERIAL PRIMARY KEY,
            visitor_id VARCHAR(80) UNIQUE NOT NULL,
            primer_nodo_id INTEGER REFERENCES public.nodos_maestro(id) ON DELETE SET NULL,
            ultimo_nodo_id INTEGER REFERENCES public.nodos_maestro(id) ON DELETE SET NULL,
            vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
            vecino_nombre VARCHAR(160),
            vecino_telefono VARCHAR(60),
            telefono_normalizado VARCHAR(40),
            identificado_via VARCHAR(40),
            es_admin_gestor BOOLEAN NOT NULL DEFAULT false,
            etiqueta_dispositivo VARCHAR(120),
            dispositivo_modo VARCHAR(32) DEFAULT 'Celular',
            sistema_operativo VARCHAR(64) DEFAULT 'Otro',
            ultimo_origen_trafico VARCHAR(60) DEFAULT 'Directo',
            total_sesiones INTEGER NOT NULL DEFAULT 1,
            total_eventos INTEGER NOT NULL DEFAULT 0,
            total_pedidos_confirmados INTEGER NOT NULL DEFAULT 0,
            carrito_actual_json JSONB NOT NULL DEFAULT '[]'::jsonb,
            carrito_actual_unidades INTEGER NOT NULL DEFAULT 0,
            carrito_actual_subtotal NUMERIC(14,2) NOT NULL DEFAULT 0.00,
            carrito_actual_nodo_id INTEGER REFERENCES public.nodos_maestro(id) ON DELETE SET NULL,
            carrito_actualizado_at TIMESTAMPTZ,
            ultimo_pedido_at TIMESTAMPTZ,
            primera_visita_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            ultima_visita_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            ultima_ip VARCHAR(80),
            user_agent TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_visitantes_nodo_ultima
            ON public.nodos_tienda_visitantes (ultimo_nodo_id, ultima_visita_at DESC);

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_visitantes_vecino
            ON public.nodos_tienda_visitantes (vecino_id);

        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM pg_index ix
                JOIN pg_class tbl ON tbl.oid = ix.indrelid
                JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
                JOIN pg_attribute att ON att.attrelid = tbl.oid AND att.attnum = ANY(ix.indkey)
                WHERE ns.nspname = 'public'
                  AND tbl.relname = 'nodos_tienda_visitantes'
                  AND ix.indisunique = true
                  AND ix.indnatts = 1
                  AND att.attname = 'visitor_id'
            ) AND NOT EXISTS (
                SELECT visitor_id
                FROM public.nodos_tienda_visitantes
                GROUP BY visitor_id
                HAVING COUNT(*) > 1
            ) THEN
                CREATE UNIQUE INDEX IF NOT EXISTS nodos_tienda_visitantes_visitor_id_key
                    ON public.nodos_tienda_visitantes (visitor_id);
            END IF;
        END $$;

        CREATE TABLE IF NOT EXISTS public.nodos_tienda_eventos (
            id BIGSERIAL PRIMARY KEY,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
            nodo_slug VARCHAR(120) NOT NULL,
            visitor_id VARCHAR(80) NOT NULL,
            session_id VARCHAR(80),
            vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
            tipo_evento VARCHAR(50) NOT NULL,
            es_admin_gestor BOOLEAN NOT NULL DEFAULT false,
            es_ia_bot BOOLEAN NOT NULL DEFAULT false,
            origen_trafico VARCHAR(60) DEFAULT 'Directo',
            utm_source VARCHAR(100),
            utm_medium VARCHAR(100),
            utm_campaign VARCHAR(120),
            referrer TEXT,
            dispositivo_modo VARCHAR(32) DEFAULT 'Celular',
            sistema_operativo VARCHAR(64) DEFAULT 'Otro',
            categoria_nombre VARCHAR(120),
            termino_busqueda VARCHAR(200),
            oferta_id INTEGER,
            sku_nodo VARCHAR(60),
            producto_nombre VARCHAR(180),
            cantidad INTEGER,
            carrito_unidades INTEGER DEFAULT 0,
            carrito_subtotal NUMERIC(14,2) DEFAULT 0.00,
            carrito_snapshot JSONB,
            pedido_id INTEGER REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE SET NULL,
            codigo_pedido VARCHAR(50),
            detalle TEXT,
            ip_origen VARCHAR(80),
            user_agent TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_nodo_fecha
            ON public.nodos_tienda_eventos (nodo_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_visitor_fecha
            ON public.nodos_tienda_eventos (visitor_id, created_at DESC);

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_tipo
            ON public.nodos_tienda_eventos (tipo_evento);

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_created
            ON public.nodos_tienda_eventos (created_at DESC);

        ALTER TABLE public.nodos_tienda_eventos
            ADD COLUMN IF NOT EXISTS entorno_navegador VARCHAR(40);

        ALTER TABLE public.nodos_tienda_visitantes
            ADD COLUMN IF NOT EXISTS ultimo_entorno_navegador VARCHAR(40);

        CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_created_tipo
            ON public.nodos_tienda_eventos (created_at DESC, tipo_evento);
    `);

    if (!clientOrDb) {
        _esquemaAnaliticaReady = true;
    }
}

let _entornoColsAnaliticaPromise = null;
async function asegurarColumnasEntornoAnalitica() {
    if (!_entornoColsAnaliticaPromise) {
        _entornoColsAnaliticaPromise = db.query(`
            ALTER TABLE public.nodos_tienda_eventos
                ADD COLUMN IF NOT EXISTS entorno_navegador VARCHAR(40);
            ALTER TABLE public.nodos_tienda_visitantes
                ADD COLUMN IF NOT EXISTS ultimo_entorno_navegador VARCHAR(40);
            CREATE INDEX IF NOT EXISTS idx_nodos_tienda_eventos_created_tipo
                ON public.nodos_tienda_eventos (created_at DESC, tipo_evento);
        `).catch((err) => {
            _entornoColsAnaliticaPromise = null;
            throw err;
        });
    }
    return _entornoColsAnaliticaPromise;
}

async function asegurarEsquemaAnaliticaNodos() {
    await asegurarColumnasEntornoAnalitica();
    if (_esquemaAnaliticaReady) return;
    const { inicializarEsquemaEtapa1Nodos } = require('../migrations/asegurarEsquemaEtapa1Nodos');
    return inicializarEsquemaEtapa1Nodos({ log: false });
}

async function resolverNodoBasico(slugOrId, runner = db) {
    const raw = String(slugOrId || '').trim();
    if (!raw) return null;
    const idNum = /^\d+$/.test(raw) ? Number(raw) : -1;
    const res = await runner.query(
        `SELECT id, codigo_nodo, slug, slug_historico, nombre_marca, activo,
                gestor_telefono, COALESCE(modo_prueba, false) AS modo_prueba,
                COALESCE(config_perfil_publico, '{}'::jsonb) AS config_perfil_publico
         FROM public.nodos_maestro
         WHERE ($1::int > 0 AND id = $1::int)
            OR LOWER(slug) = LOWER($2)
            OR LOWER(COALESCE(slug_historico, '')) = LOWER($2)
            OR UPPER(codigo_nodo) = UPPER($2)
         ORDER BY CASE WHEN LOWER(slug) = LOWER($2) THEN 0 ELSE 1 END, id ASC
         LIMIT 1`,
        [idNum, raw]
    );
    return res.rows[0] || null;
}

/**
 * Vincula progresiva y retroactivamente un visitor_id con la identidad real de un vecino
 * cuando compra, abre /seguimiento/:token, /mi-cuenta/:portalToken, consulta por WhatsApp,
 * edita/cancela pedido o solicita aviso de stock.
 */
async function vincularVisitanteConVecino({
    visitorId,
    nodoId = null,
    nodoSlug = null,
    vecinoId = null,
    vecinoNombre = null,
    vecinoTelefono = null,
    telefonoNormalizado = null,
    identificadoVia = 'INTERACCION',
    pedidoConfirmado = false,
    pedidoId = null,
    ipOrigen = null,
    userAgent = null,
    client = null
} = {}) {
    const vid = limpiarTextoCorto(visitorId, 80);
    if (!vid || vid.length < 6) return { ok: false, omitido: true };

    const runner = client || db;
    await asegurarEsquemaAnaliticaNodos(client || null);

    let vId = vecinoId ? Number(vecinoId) : null;
    let vNombre = limpiarTextoCorto(vecinoNombre, 160);
    let vTel = limpiarTextoCorto(vecinoTelefono, 60);
    let telNorm = limpiarTextoCorto(telefonoNormalizado || normalizarTelefonoSimple(vTel || ''), 40);
    let nodoObj = null;

    if (nodoId) {
        nodoObj = await resolverNodoBasico(nodoId, runner).catch(() => null);
    }
    if (!nodoObj && nodoSlug) {
        nodoObj = await resolverNodoBasico(nodoSlug, runner).catch(() => null);
        if (nodoObj && !nodoId) {
            nodoId = Number(nodoObj.id);
        }
    }

    if (vId && (!vNombre || !vTel || !nodoObj)) {
        const vecRes = await runner.query(
            `SELECT id, nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado
             FROM public.nodos_vecinos WHERE id = $1::int LIMIT 1`,
            [vId]
        );
        if (vecRes.rows[0]) {
            vNombre = vNombre || vecRes.rows[0].nombre_completo;
            vTel = vTel || vecRes.rows[0].telefono_whatsapp;
            telNorm = telNorm || vecRes.rows[0].telefono_normalizado;
            if (!nodoId) {
                nodoId = vecRes.rows[0].nodo_id;
            }
            if (!nodoObj && nodoId) {
                nodoObj = await resolverNodoBasico(nodoId, runner).catch(() => null);
            }
        }
    } else if (!vId && telNorm) {
        if (nodoId) {
            const vecRes = await runner.query(
                `SELECT id, nombre_completo, telefono_whatsapp, telefono_normalizado
                 FROM public.nodos_vecinos
                 WHERE nodo_id = $1::int AND telefono_normalizado = $2
                 LIMIT 1`,
                [Number(nodoId), telNorm]
            );
            if (vecRes.rows[0]) {
                vId = Number(vecRes.rows[0].id);
                vNombre = vNombre || vecRes.rows[0].nombre_completo;
                vTel = vTel || vecRes.rows[0].telefono_whatsapp;
            }
        }
        if (!vNombre) {
            const vecRedRes = await runner.query(
                `SELECT nombre_completo, telefono_whatsapp
                 FROM public.nodos_vecinos
                 WHERE telefono_normalizado = $1
                 ORDER BY updated_at DESC NULLS LAST, id DESC
                 LIMIT 1`,
                [telNorm]
            );
            if (vecRedRes.rows[0]) {
                vNombre = vNombre || vecRedRes.rows[0].nombre_completo;
                vTel = vTel || vecRedRes.rows[0].telefono_whatsapp;
            }
        }
    }

    const uaInfo = detectarAgenteOSistemaNodo(userAgent || '');
    const clasifTel = telNorm
        ? await clasificarRolTraficoServidor({ nodo: nodoObj, telNorm, esIaBot: uaInfo.esIaBot, runner })
        : null;
    const forzarRolInterno = Boolean(clasifTel && clasifTel.es_admin_gestor);

    const paramsVincular = [
        vid,
        nodoId ? Number(nodoId) : null,
        vId,
        vNombre,
        vTel,
        telNorm || null,
        limpiarTextoCorto(identificadoVia, 40),
        uaInfo.modo,
        uaInfo.sistema,
        Boolean(pedidoConfirmado),
        limpiarTextoCorto(ipOrigen, 80),
        limpiarTextoCorto(userAgent, 500),
        forzarRolInterno ? clasifTel.rol_trafico : null,
        forzarRolInterno ? Boolean(clasifTel.es_admin_gestor) : null,
        forzarRolInterno ? (clasifTel.etiqueta_auto || null) : null
    ];

    const updVis = await runner.query(
        `UPDATE public.nodos_tienda_visitantes SET
            ultimo_nodo_id = COALESCE($2::int, ultimo_nodo_id),
            vecino_id = COALESCE($3::int, vecino_id),
            vecino_nombre = COALESCE($4::varchar, vecino_nombre),
            vecino_telefono = COALESCE($5::varchar, vecino_telefono),
            telefono_normalizado = COALESCE($6::varchar, telefono_normalizado),
            identificado_via = CASE
                WHEN COALESCE(identificado_via, '') = 'WHATSAPP_OTP' THEN 'WHATSAPP_OTP'
                ELSE COALESCE($7::varchar, identificado_via)
            END,
            dispositivo_modo = COALESCE($8::varchar, dispositivo_modo),
            sistema_operativo = COALESCE($9::varchar, sistema_operativo),
            rol_trafico = COALESCE($13::varchar, rol_trafico),
            es_admin_gestor = COALESCE($14::boolean, es_admin_gestor),
            etiqueta_dispositivo = COALESCE($15::varchar, etiqueta_dispositivo),
            total_pedidos_confirmados = total_pedidos_confirmados + (CASE WHEN $10::boolean THEN 1 ELSE 0 END),
            carrito_actual_json = CASE WHEN $10::boolean THEN '[]'::jsonb ELSE carrito_actual_json END,
            carrito_actual_unidades = CASE WHEN $10::boolean THEN 0 ELSE carrito_actual_unidades END,
            carrito_actual_subtotal = CASE WHEN $10::boolean THEN 0.00 ELSE carrito_actual_subtotal END,
            ultimo_pedido_at = CASE WHEN $10::boolean THEN NOW() ELSE ultimo_pedido_at END,
            ultima_visita_at = NOW(),
            ultima_ip = COALESCE($11::varchar, ultima_ip),
            user_agent = COALESCE($12::text, user_agent)
         WHERE visitor_id = $1::varchar`,
        paramsVincular
    );

    if (updVis.rowCount === 0) {
        await runner.query(
            `INSERT INTO public.nodos_tienda_visitantes (
                visitor_id, primer_nodo_id, ultimo_nodo_id,
                vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado, identificado_via,
                dispositivo_modo, sistema_operativo,
                rol_trafico, es_admin_gestor, etiqueta_dispositivo,
                total_sesiones, total_eventos, total_pedidos_confirmados,
                carrito_actual_json, carrito_actual_unidades, carrito_actual_subtotal,
                ultimo_pedido_at, ultima_ip, user_agent, es_simulacion
            )
            SELECT
                $1::varchar, $2::int, $2::int,
                $3::int, $4::varchar, $5::varchar, $6::varchar, $7::varchar,
                $8::varchar, $9::varchar,
                COALESCE($13::varchar, 'CLIENTE'), COALESCE($14::boolean, false), $15::varchar,
                1, 0, CASE WHEN $10::boolean THEN 1 ELSE 0 END,
                '[]'::jsonb, 0, 0.00,
                CASE WHEN $10::boolean THEN NOW() ELSE NULL::timestamptz END,
                $11::varchar, $12::text, $16::boolean
            WHERE NOT EXISTS (
                SELECT 1 FROM public.nodos_tienda_visitantes WHERE visitor_id = $1::varchar
            )`,
            [...paramsVincular, Boolean(nodoObj?.modo_prueba)]
        );
    }

    if (vId || forzarRolInterno) {
        await runner.query(
            `UPDATE public.nodos_tienda_eventos
             SET vecino_id = COALESCE(vecino_id, $2::int),
                 rol_trafico = CASE WHEN $3::varchar IS NOT NULL AND es_ia_bot = false THEN $3::varchar ELSE rol_trafico END,
                 es_admin_gestor = CASE WHEN $4::boolean IS NOT NULL AND es_ia_bot = false THEN $4::boolean ELSE es_admin_gestor END
             WHERE visitor_id = $1::varchar`,
            [vid, vId, forzarRolInterno ? clasifTel.rol_trafico : null, forzarRolInterno ? true : null]
        );
    }

    // Backfill en carritos por nodo del mismo visitante (y cierre a CONVERTIDO si confirmó pedido en ese nodo)
    await runner.query(
        `UPDATE public.nodos_tienda_carritos_activos
         SET vecino_id = COALESCE($2::int, vecino_id),
             vecino_nombre = COALESCE($3::varchar, vecino_nombre),
             vecino_telefono = COALESCE($4::varchar, vecino_telefono),
             telefono_normalizado = COALESCE($5::varchar, telefono_normalizado),
             rol_trafico = CASE WHEN $6::varchar IS NOT NULL THEN $6::varchar ELSE rol_trafico END,
             es_admin_gestor = CASE WHEN $7::boolean IS NOT NULL THEN $7::boolean ELSE es_admin_gestor END,
             estado = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN 'CONVERTIDO' ELSE estado END,
             unidades = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN 0 ELSE unidades END,
             subtotal = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN 0.00 ELSE subtotal END,
             items_json = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN '[]'::jsonb ELSE items_json END,
             pedido_id_convertido = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN COALESCE($10::int, pedido_id_convertido) ELSE pedido_id_convertido END,
             actualizado_at = CASE WHEN $8::boolean AND nodo_id = COALESCE($9::int, nodo_id) THEN NOW() ELSE actualizado_at END
         WHERE visitor_id = $1::varchar`,
        [
            vid,
            vId,
            vNombre,
            vTel,
            telNorm || null,
            forzarRolInterno ? clasifTel.rol_trafico : null,
            forzarRolInterno ? true : null,
            Boolean(pedidoConfirmado),
            nodoId ? Number(nodoId) : null,
            pedidoId ? Number(pedidoId) : null
        ]
    );

    if (telNorm && vNombre) {
        await runner.query(
            `UPDATE public.nodos_tienda_visitantes
             SET vecino_nombre = COALESCE(NULLIF(TRIM(vecino_nombre), ''), $2::varchar),
                 vecino_telefono = COALESCE(NULLIF(TRIM(vecino_telefono), ''), $3::varchar)
             WHERE telefono_normalizado = $1::varchar
               AND (vecino_nombre IS NULL OR TRIM(vecino_nombre) = '')`,
            [telNorm, vNombre, vTel]
        );
    }

    return { ok: true, visitor_id: vid, vecino_id: vId, vecino_nombre: vNombre, telefono_normalizado: telNorm };
}

/**
 * Ingesta liviana de eventos de telemetría de tienda barrial y seguimiento.
 */
async function registrarEventoTelemetriaTienda(slugOrId, payload = {}, reqMeta = {}) {
    await asegurarEsquemaAnaliticaNodos();

    const tipoEvento = String(payload.tipo_evento || payload.evento || 'vista_tienda').trim().toLowerCase();
    if (!TIPOS_EVENTO_TIENDA_PERMITIDOS.has(tipoEvento)) {
        return { ok: false, omitido: true, motivo: 'tipo_evento_invalido' };
    }

    const nodo = await resolverNodoBasico(slugOrId || payload.nodo_slug || payload.nodo_id);
    if (!nodo) {
        return { ok: false, omitido: true, motivo: 'nodo_no_encontrado' };
    }

    const userAgent = limpiarTextoCorto(reqMeta.userAgent || payload.user_agent || '', 600) || '';
    const ipOrigen = limpiarTextoCorto(reqMeta.ip || '', 80);
    const uaInfo = detectarAgenteOSistemaNodo(userAgent);

    let visitorId = limpiarTextoCorto(payload.visitor_id, 80);
    if (!visitorId || visitorId.length < 6) {
        // Fallback determinístico efímero para bots sin localStorage
        const seed = `${ipOrigen || 'anon'}-${userAgent.slice(0, 48)}`;
        visitorId = 'anon_' + Buffer.from(seed).toString('hex').slice(0, 24);
    }
    if (TIPOS_EVENTO_ERROR_TIENDA.has(tipoEvento) && excedeRateLimitErroresTienda(visitorId)) {
        return { ok: false, omitido: true, motivo: 'rate_limit_error' };
    }
    const entornoNavegador = detectarEntornoNavegadorNodo(userAgent, payload.entorno_navegador);
    const sessionId = limpiarTextoCorto(payload.session_id, 80);

    const utmSource = limpiarTextoCorto(payload.utm_source, 100);
    const utmMedium = limpiarTextoCorto(payload.utm_medium, 100);
    const utmCampaign = limpiarTextoCorto(payload.utm_campaign, 120);
    const refParam = limpiarTextoCorto(payload.ref, 80);
    const referrer = limpiarTextoCorto(payload.referrer, 500);

    const origenTrafico = detectarOrigenTraficoNodo({
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        ref_param: refParam,
        referrer,
        user_agent: userAgent
    });

    // Consultar visitante previo para identidad conocida y trazabilidad por nodo
    const prevRes = await db.query(
        `SELECT id, ultimo_nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
                es_admin_gestor, rol_trafico, etiqueta_dispositivo, ultimo_origen_trafico, ultima_visita_at
         FROM public.nodos_tienda_visitantes
         WHERE visitor_id = $1
         LIMIT 1`,
        [visitorId]
    );
    const prev = prevRes.rows[0] || null;

    // Resolver identidad progresiva primero (portal_token, tracking_token, teléfono local o cross-nodo)
    let vecinoId = prev?.vecino_id ? Number(prev.vecino_id) : null;
    let vecinoNombre = limpiarTextoCorto(payload.vecino_nombre, 160) || prev?.vecino_nombre || null;
    let vecinoTelefono = limpiarTextoCorto(payload.vecino_telefono, 60) || prev?.vecino_telefono || null;
    let telNorm = normalizarTelefonoSimple(vecinoTelefono || payload.telefono_normalizado || '') || prev?.telefono_normalizado || null;
    let identificadoVia = null;

    const portalTokenHint = limpiarTextoCorto(payload.portal_token, 80);
    const trackingTokenHint = limpiarTextoCorto(payload.tracking_token, 80);

    if (!vecinoId && portalTokenHint && portalTokenHint.length >= 16) {
        const rPt = await db.query(
            `SELECT id, nodo_id, nombre_completo, telefono_whatsapp, telefono_normalizado
             FROM public.nodos_vecinos WHERE portal_token = $1 LIMIT 1`,
            [portalTokenHint]
        );
        if (rPt.rows[0]) {
            if (Number(rPt.rows[0].nodo_id) === Number(nodo.id)) {
                vecinoId = Number(rPt.rows[0].id);
            }
            vecinoNombre = rPt.rows[0].nombre_completo || vecinoNombre;
            vecinoTelefono = rPt.rows[0].telefono_whatsapp || vecinoTelefono;
            telNorm = rPt.rows[0].telefono_normalizado || telNorm;
            identificadoVia = 'MI_CUENTA';
        }
    }

    if (!vecinoId && trackingTokenHint && trackingTokenHint.length >= 12) {
        const rTk = await db.query(
            `SELECT npv.nodo_id, npv.vecino_id, npv.vecino_nombre, npv.vecino_telefono, nv.telefono_normalizado
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_vecinos nv ON nv.id = npv.vecino_id
             WHERE npv.tracking_token = $1
             LIMIT 1`,
            [trackingTokenHint]
        );
        if (rTk.rows[0]) {
            if (Number(rTk.rows[0].nodo_id) === Number(nodo.id) && rTk.rows[0].vecino_id) {
                vecinoId = Number(rTk.rows[0].vecino_id);
            }
            vecinoNombre = rTk.rows[0].vecino_nombre || vecinoNombre;
            vecinoTelefono = rTk.rows[0].vecino_telefono || vecinoTelefono;
            telNorm = rTk.rows[0].telefono_normalizado || normalizarTelefonoSimple(vecinoTelefono || '') || telNorm;
            identificadoVia = 'SEGUIMIENTO_TOKEN';
        }
    }

    if (!vecinoId && telNorm && telNorm.length >= 7) {
        const rTel = await db.query(
            `SELECT id, nombre_completo, telefono_whatsapp, telefono_normalizado
             FROM public.nodos_vecinos
             WHERE nodo_id = $1::int AND telefono_normalizado = $2
             LIMIT 1`,
            [nodo.id, telNorm]
        );
        if (rTel.rows[0]) {
            vecinoId = Number(rTel.rows[0].id);
            vecinoNombre = rTel.rows[0].nombre_completo || vecinoNombre;
            vecinoTelefono = rTel.rows[0].telefono_whatsapp || vecinoTelefono;
            identificadoVia = identificadoVia || 'TELEFONO_LOCAL';
        } else {
            // Fallback cross-nodo: conocido en otro nodo de la red (solo identidad para telemetría, sin cruzar ficha ni cta cte)
            const rRed = await db.query(
                `SELECT nombre_completo, telefono_whatsapp
                 FROM public.nodos_vecinos
                 WHERE telefono_normalizado = $1
                 ORDER BY updated_at DESC NULLS LAST, id DESC
                 LIMIT 1`,
                [telNorm]
            );
            if (rRed.rows[0]) {
                vecinoNombre = rRed.rows[0].nombre_completo || vecinoNombre;
                vecinoTelefono = rRed.rows[0].telefono_whatsapp || vecinoTelefono;
                identificadoVia = identificadoVia || 'RED_OTRO_NODO';
            }
        }
    }

    if (!identificadoVia && (vecinoNombre || telNorm)) {
        identificadoVia = 'DATOS_EN_TIENDA';
    }

    // Clasificación unificada: flag cliente + detección server-side por teléfono (superadmin/internos y gestor de nodo)
    const accionAdmin = String(payload.accion_admin_gestor || '').trim().toUpperCase();
    let flagClienteAdmin = null;
    if (accionAdmin === 'DESACTIVAR') {
        flagClienteAdmin = false;
    } else if (accionAdmin === 'ACTIVAR') {
        flagClienteAdmin = true;
    } else if (payload.es_admin_gestor !== undefined && payload.es_admin_gestor !== null) {
        flagClienteAdmin = Boolean(payload.es_admin_gestor);
    } else if (prev && Number(prev.ultimo_nodo_id) === Number(nodo.id)) {
        flagClienteAdmin = Boolean(prev.es_admin_gestor);
    }

    const clasifSrv = await clasificarRolTraficoServidor({
        nodo,
        telNorm,
        esIaBot: uaInfo.esIaBot,
        flagClienteAdmin: flagClienteAdmin === false && accionAdmin === 'DESACTIVAR' ? false : flagClienteAdmin,
        rolClienteHint: payload.rol_trafico_hint || (prev?.rol_trafico === 'LAMDA_SUPERADMIN' && flagClienteAdmin !== false ? 'LAMDA_SUPERADMIN' : null),
        etiquetaCliente: payload.etiqueta_dispositivo || (prev && Number(prev.ultimo_nodo_id) === Number(nodo.id) ? prev.etiqueta_dispositivo : null)
    });

    // Respetar toggle manual explícito "Cambiar a Cliente Real" salvo que luego ingrese con teléfono interno nuevo
    const esAdminGestor = (accionAdmin === 'DESACTIVAR') ? false : Boolean(clasifSrv.es_admin_gestor);
    const rolTrafico = uaInfo.esIaBot
        ? 'BOT'
        : ((accionAdmin === 'DESACTIVAR') ? 'CLIENTE' : clasifSrv.rol_trafico);

    const etiquetaDispositivo = esAdminGestor
        ? (limpiarTextoCorto(payload.etiqueta_dispositivo, 120) ||
           clasifSrv.etiqueta_auto ||
           (Number(prev?.ultimo_nodo_id) === Number(nodo.id) ? prev?.etiqueta_dispositivo : null) ||
           null)
        : null;

    const esCarritoVaciar = tipoEvento === 'carrito_vaciar';
    const tieneSnapshot = esCarritoVaciar || Array.isArray(payload.carrito_snapshot);
    const snapshotLimpio = esCarritoVaciar
        ? []
        : (Array.isArray(payload.carrito_snapshot) ? sanitizarSnapshotCarrito(payload.carrito_snapshot) : null);
    const carritoUnidades = esCarritoVaciar
        ? 0
        : (payload.carrito_unidades !== undefined
            ? Math.max(0, Math.round(Number(payload.carrito_unidades || 0)))
            : (snapshotLimpio ? snapshotLimpio.reduce((acc, x) => acc + x.cantidad, 0) : null));
    const carritoSubtotal = esCarritoVaciar
        ? 0
        : (payload.carrito_subtotal !== undefined
            ? Math.max(0, Number(Number(payload.carrito_subtotal || 0).toFixed(2)))
            : (snapshotLimpio ? Number(snapshotLimpio.reduce((acc, x) => acc + x.subtotal, 0).toFixed(2)) : null));

    const esEventoCarrito = ['carrito_agregar', 'carrito_quitar', 'carrito_vaciar', 'inicio_checkout'].includes(tipoEvento) ||
        (['checkout_paso', 'checkout_abandono'].includes(tipoEvento) && tieneSnapshot);
    const esPedidoConfirmado = tipoEvento === 'pedido_confirmado';

    const nuevaSesion = !prev || !prev.ultima_visita_at ||
        (Date.now() - new Date(prev.ultima_visita_at).getTime() > 30 * 60 * 1000);

    const origenPersistir = (origenTrafico !== 'Directo' || !prev?.ultimo_origen_trafico)
        ? origenTrafico
        : prev.ultimo_origen_trafico;

    const paramsTelemetria = [
        visitorId,
        nodo.id,
        vecinoId,
        vecinoNombre,
        vecinoTelefono,
        telNorm,
        identificadoVia || (esPedidoConfirmado ? 'PEDIDO' : null),
        esAdminGestor,
        etiquetaDispositivo,
        uaInfo.modo,
        uaInfo.sistema,
        origenPersistir,
        esPedidoConfirmado,
        esPedidoConfirmado ? '[]' : (snapshotLimpio ? JSON.stringify(snapshotLimpio) : null),
        esPedidoConfirmado ? 0 : carritoUnidades,
        esPedidoConfirmado ? 0 : carritoSubtotal,
        esEventoCarrito,
        ipOrigen,
        userAgent || null,
        rolTrafico,
        nuevaSesion,
        entornoNavegador
    ];

    const updTelVis = await db.query(
        `UPDATE public.nodos_tienda_visitantes SET
            ultimo_nodo_id = $2::int,
            vecino_id = COALESCE($3::int, vecino_id),
            vecino_nombre = COALESCE($4::varchar, vecino_nombre),
            vecino_telefono = COALESCE($5::varchar, vecino_telefono),
            telefono_normalizado = COALESCE($6::varchar, telefono_normalizado),
            identificado_via = CASE
                WHEN COALESCE(identificado_via, '') = 'WHATSAPP_OTP' THEN 'WHATSAPP_OTP'
                ELSE COALESCE($7::varchar, identificado_via)
            END,
            es_admin_gestor = $8::boolean,
            rol_trafico = $20::varchar,
            etiqueta_dispositivo = CASE WHEN $8::boolean THEN COALESCE($9::varchar, etiqueta_dispositivo) ELSE NULL END,
            dispositivo_modo = $10::varchar,
            sistema_operativo = $11::varchar,
            ultimo_origen_trafico = $12::varchar,
            total_sesiones = total_sesiones + (CASE WHEN $21::boolean THEN 1 ELSE 0 END),
            total_eventos = total_eventos + 1,
            total_pedidos_confirmados = total_pedidos_confirmados + (CASE WHEN $13::boolean THEN 1 ELSE 0 END),
            carrito_actual_json = CASE
                WHEN $13::boolean THEN '[]'::jsonb
                WHEN $17::boolean AND $14::jsonb IS NOT NULL THEN $14::jsonb
                ELSE carrito_actual_json
            END,
            carrito_actual_unidades = CASE
                WHEN $13::boolean THEN 0
                WHEN $17::boolean AND $15::int IS NOT NULL THEN $15::int
                ELSE carrito_actual_unidades
            END,
            carrito_actual_subtotal = CASE
                WHEN $13::boolean THEN 0.00
                WHEN $17::boolean AND $16::numeric IS NOT NULL THEN $16::numeric
                ELSE carrito_actual_subtotal
            END,
            carrito_actual_nodo_id = CASE
                WHEN $13::boolean THEN carrito_actual_nodo_id
                WHEN $17::boolean THEN $2::int
                ELSE carrito_actual_nodo_id
            END,
            carrito_actualizado_at = CASE
                WHEN $13::boolean OR $17::boolean THEN NOW()
                ELSE carrito_actualizado_at
            END,
            ultimo_pedido_at = CASE
                WHEN $13::boolean THEN NOW()
                ELSE ultimo_pedido_at
            END,
            ultima_visita_at = NOW(),
            ultima_ip = COALESCE($18::varchar, ultima_ip),
            user_agent = COALESCE($19::text, user_agent),
            ultimo_entorno_navegador = COALESCE($22::varchar, ultimo_entorno_navegador)
         WHERE visitor_id = $1::varchar`,
        paramsTelemetria
    );

    if (updTelVis.rowCount === 0) {
        await db.query(
            `INSERT INTO public.nodos_tienda_visitantes (
                visitor_id, primer_nodo_id, ultimo_nodo_id,
                vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado, identificado_via,
                es_admin_gestor, rol_trafico, etiqueta_dispositivo, dispositivo_modo, sistema_operativo, ultimo_origen_trafico,
                total_sesiones, total_eventos, total_pedidos_confirmados,
                carrito_actual_json, carrito_actual_unidades, carrito_actual_subtotal, carrito_actual_nodo_id, carrito_actualizado_at,
                ultimo_pedido_at, ultima_ip, user_agent, ultimo_entorno_navegador, es_simulacion
            )
            SELECT
                $1::varchar, $2::int, $2::int,
                $3::int, $4::varchar, $5::varchar, $6::varchar, $7::varchar,
                $8::boolean, $20::varchar, $9::varchar, $10::varchar, $11::varchar, $12::varchar,
                1, 1, CASE WHEN $13::boolean THEN 1 ELSE 0 END,
                COALESCE($14::jsonb, '[]'::jsonb),
                COALESCE($15::int, 0),
                COALESCE($16::numeric, 0.00),
                CASE WHEN $17::boolean THEN $2::int ELSE NULL::int END,
                CASE WHEN $17::boolean THEN NOW() ELSE NULL::timestamptz END,
                CASE WHEN $13::boolean THEN NOW() ELSE NULL::timestamptz END,
                $18::varchar, $19::text, $21::varchar, $22::boolean
            WHERE NOT EXISTS (
                SELECT 1 FROM public.nodos_tienda_visitantes WHERE visitor_id = $1::varchar
            )`,
            [...paramsTelemetria.slice(0, 20), entornoNavegador, Boolean(nodo.modo_prueba)]
        );
    }

    const esSimulacionNodo = Boolean(nodo.modo_prueba);

    const pedidoId = payload.pedido_id && /^\d+$/.test(String(payload.pedido_id)) ? Number(payload.pedido_id) : null;
    const ofertaId = payload.oferta_id && /^\d+$/.test(String(payload.oferta_id)) ? Number(payload.oferta_id) : null;
    const cantidadItem = payload.cantidad !== undefined && payload.cantidad !== null
        ? Math.round(Number(payload.cantidad || 0))
        : null;

    await db.query(
        `INSERT INTO public.nodos_tienda_eventos (
            nodo_id, nodo_slug, visitor_id, session_id, vecino_id,
            tipo_evento, es_admin_gestor, rol_trafico, es_ia_bot,
            origen_trafico, utm_source, utm_medium, utm_campaign, referrer,
            dispositivo_modo, sistema_operativo,
            categoria_nombre, termino_busqueda,
            oferta_id, sku_nodo, producto_nombre, cantidad,
            carrito_unidades, carrito_subtotal, carrito_snapshot,
            pedido_id, codigo_pedido, detalle, ip_origen, user_agent, entorno_navegador, es_simulacion
        ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9,
            $10, $11, $12, $13, $14,
            $15, $16,
            $17, $18,
            $19, $20, $21, $22,
            $23, $24, $25::jsonb,
            $26, $27, $28, $29, $30, $31, $32
        )`,
        [
            nodo.id,
            nodo.slug,
            visitorId,
            sessionId,
            vecinoId,
            tipoEvento,
            esAdminGestor,
            rolTrafico,
            uaInfo.esIaBot,
            origenPersistir,
            utmSource,
            utmMedium,
            utmCampaign,
            referrer,
            uaInfo.modo,
            uaInfo.sistema,
            limpiarTextoCorto(payload.categoria_nombre, 120),
            limpiarTextoCorto(payload.termino_busqueda, 200),
            ofertaId,
            limpiarTextoCorto(payload.sku_nodo, 60),
            limpiarTextoCorto(payload.producto_nombre, 180),
            cantidadItem,
            carritoUnidades || 0,
            carritoSubtotal || 0,
            snapshotLimpio ? JSON.stringify(snapshotLimpio) : null,
            pedidoId,
            limpiarTextoCorto(payload.codigo_pedido, 50),
            limpiarTextoCorto(payload.detalle, 300),
            ipOrigen,
            userAgent || null,
            entornoNavegador,
            esSimulacionNodo
        ]
    );

    // Mantener carritos independientes por (visitor_id, nodo_id) sin pisarse entre nodos
    const pasoCheckout = limpiarTextoCorto(
        payload.ultimo_paso_checkout ||
        (['inicio_checkout', 'checkout_paso', 'checkout_abandono'].includes(tipoEvento) ? (payload.detalle || tipoEvento) : ''),
        120
    );

    if (esPedidoConfirmado) {
        await db.query(
            `INSERT INTO public.nodos_tienda_carritos_activos (
                visitor_id, nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
                rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json,
                ultimo_paso_checkout, origen_trafico, dispositivo_modo, sistema_operativo,
                pedido_id_convertido, es_simulacion, abierto_at, actualizado_at
             ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, 'CONVERTIDO', 0, 0.00, '[]'::jsonb,
                'Pedido confirmado', $9, $10, $11,
                $12, $13, NOW(), NOW()
             )
             ON CONFLICT (visitor_id, nodo_id) DO UPDATE SET
                vecino_id = COALESCE(EXCLUDED.vecino_id, public.nodos_tienda_carritos_activos.vecino_id),
                vecino_nombre = COALESCE(EXCLUDED.vecino_nombre, public.nodos_tienda_carritos_activos.vecino_nombre),
                vecino_telefono = COALESCE(EXCLUDED.vecino_telefono, public.nodos_tienda_carritos_activos.vecino_telefono),
                telefono_normalizado = COALESCE(EXCLUDED.telefono_normalizado, public.nodos_tienda_carritos_activos.telefono_normalizado),
                rol_trafico = EXCLUDED.rol_trafico,
                es_admin_gestor = EXCLUDED.es_admin_gestor,
                estado = 'CONVERTIDO',
                unidades = 0,
                subtotal = 0.00,
                items_json = '[]'::jsonb,
                ultimo_paso_checkout = 'Pedido confirmado',
                pedido_id_convertido = COALESCE(EXCLUDED.pedido_id_convertido, public.nodos_tienda_carritos_activos.pedido_id_convertido),
                es_simulacion = EXCLUDED.es_simulacion,
                actualizado_at = NOW()`,
            [
                visitorId, nodo.id, vecinoId, vecinoNombre, vecinoTelefono, telNorm,
                rolTrafico, esAdminGestor, origenPersistir, uaInfo.modo, uaInfo.sistema, pedidoId, esSimulacionNodo
            ]
        );
    } else if (esCarritoVaciar || (esEventoCarrito && Number(carritoUnidades || 0) === 0)) {
        await db.query(
            `UPDATE public.nodos_tienda_carritos_activos
             SET vecino_id = COALESCE($3::int, vecino_id),
                 vecino_nombre = COALESCE($4::varchar, vecino_nombre),
                 vecino_telefono = COALESCE($5::varchar, vecino_telefono),
                 telefono_normalizado = COALESCE($6::varchar, telefono_normalizado),
                 rol_trafico = $7::varchar,
                 es_admin_gestor = $8::boolean,
                 estado = 'VACIADO',
                 unidades = 0,
                 subtotal = 0.00,
                 items_json = '[]'::jsonb,
                 actualizado_at = NOW()
             WHERE visitor_id = $1::varchar AND nodo_id = $2::int`,
            [visitorId, nodo.id, vecinoId, vecinoNombre, vecinoTelefono, telNorm, rolTrafico, esAdminGestor]
        );
    } else if (esEventoCarrito && snapshotLimpio && Number(carritoUnidades || 0) > 0) {
        const estadoCart = tipoEvento === 'checkout_abandono' ? 'ABANDONADO' : 'EN_TIENDA';
        await db.query(
            `INSERT INTO public.nodos_tienda_carritos_activos (
                visitor_id, nodo_id, vecino_id, vecino_nombre, vecino_telefono, telefono_normalizado,
                rol_trafico, es_admin_gestor, estado, unidades, subtotal, items_json,
                ultimo_paso_checkout, origen_trafico, dispositivo_modo, sistema_operativo,
                es_simulacion, abierto_at, actualizado_at
             ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7, $8, $9, $10, $11, $12::jsonb,
                $13, $14, $15, $16,
                $17, NOW(), NOW()
             )
             ON CONFLICT (visitor_id, nodo_id) DO UPDATE SET
                vecino_id = COALESCE(EXCLUDED.vecino_id, public.nodos_tienda_carritos_activos.vecino_id),
                vecino_nombre = COALESCE(EXCLUDED.vecino_nombre, public.nodos_tienda_carritos_activos.vecino_nombre),
                vecino_telefono = COALESCE(EXCLUDED.vecino_telefono, public.nodos_tienda_carritos_activos.vecino_telefono),
                telefono_normalizado = COALESCE(EXCLUDED.telefono_normalizado, public.nodos_tienda_carritos_activos.telefono_normalizado),
                rol_trafico = EXCLUDED.rol_trafico,
                es_admin_gestor = EXCLUDED.es_admin_gestor,
                estado = CASE WHEN $9 = 'ABANDONADO' THEN 'ABANDONADO' ELSE 'EN_TIENDA' END,
                unidades = EXCLUDED.unidades,
                subtotal = EXCLUDED.subtotal,
                items_json = EXCLUDED.items_json,
                ultimo_paso_checkout = COALESCE(EXCLUDED.ultimo_paso_checkout, public.nodos_tienda_carritos_activos.ultimo_paso_checkout),
                origen_trafico = COALESCE(EXCLUDED.origen_trafico, public.nodos_tienda_carritos_activos.origen_trafico),
                dispositivo_modo = COALESCE(EXCLUDED.dispositivo_modo, public.nodos_tienda_carritos_activos.dispositivo_modo),
                sistema_operativo = COALESCE(EXCLUDED.sistema_operativo, public.nodos_tienda_carritos_activos.sistema_operativo),
                es_simulacion = EXCLUDED.es_simulacion,
                abierto_at = CASE
                    WHEN public.nodos_tienda_carritos_activos.estado IN ('CONVERTIDO', 'VACIADO') THEN NOW()
                    ELSE public.nodos_tienda_carritos_activos.abierto_at
                END,
                actualizado_at = NOW()`,
            [
                visitorId, nodo.id, vecinoId, vecinoNombre, vecinoTelefono, telNorm,
                rolTrafico, esAdminGestor, estadoCart, Number(carritoUnidades || 0), Number(carritoSubtotal || 0),
                JSON.stringify(snapshotLimpio),
                pasoCheckout || (tipoEvento === 'inicio_checkout' ? 'Inicio Checkout' : 'En catálogo'),
                origenPersistir, uaInfo.modo, uaInfo.sistema, esSimulacionNodo
            ]
        );
    } else if (vecinoId || vecinoNombre || telNorm || rolTrafico !== 'CLIENTE') {
        await db.query(
            `UPDATE public.nodos_tienda_carritos_activos
             SET vecino_id = COALESCE($3::int, vecino_id),
                 vecino_nombre = COALESCE($4::varchar, vecino_nombre),
                 vecino_telefono = COALESCE($5::varchar, vecino_telefono),
                 telefono_normalizado = COALESCE($6::varchar, telefono_normalizado),
                 rol_trafico = CASE WHEN nodo_id = $2::int THEN $7::varchar ELSE rol_trafico END,
                 es_admin_gestor = CASE WHEN nodo_id = $2::int THEN $8::boolean ELSE es_admin_gestor END,
                 ultimo_paso_checkout = CASE WHEN nodo_id = $2::int AND $9::varchar IS NOT NULL THEN $9::varchar ELSE ultimo_paso_checkout END
             WHERE visitor_id = $1::varchar`,
            [visitorId, nodo.id, vecinoId, vecinoNombre, vecinoTelefono, telNorm, rolTrafico, esAdminGestor, pasoCheckout]
        );
    }

    // Backfill retroactivo de eventos previos del visitor_id (y reclasificación si se detectó interno por teléfono)
    const pasoAInterno = esAdminGestor && !prev?.es_admin_gestor;
    if ((vecinoId && !prev?.vecino_id) || pasoAInterno) {
        await db.query(
            `UPDATE public.nodos_tienda_eventos
             SET vecino_id = COALESCE(vecino_id, $2::int),
                 rol_trafico = CASE WHEN $3::boolean AND es_ia_bot = false THEN $4::varchar ELSE rol_trafico END,
                 es_admin_gestor = CASE WHEN $3::boolean AND es_ia_bot = false THEN true ELSE es_admin_gestor END
             WHERE visitor_id = $1::varchar`,
            [visitorId, vecinoId, pasoAInterno, rolTrafico]
        );
    }

    return {
        ok: true,
        nodo_id: nodo.id,
        nodo_slug: nodo.slug,
        visitor_id: visitorId,
        rol_trafico: rolTrafico,
        es_admin_gestor: esAdminGestor,
        origen_trafico: origenPersistir,
        identificado: Boolean(vecinoId || vecinoNombre || vecinoTelefono || telNorm)
    };
}

/**
 * VISTA A — Listado y Resumen Integral de Nodos (Modalidad Contable + Resumen Comercial + Pulso Hoy).
 */
async function obtenerResumenCentroNodos({ calcularProximaEntregaFn = null } = {}) {
    await asegurarEsquemaAnaliticaNodos();

    const [nodosRes, pendFraccRes, pendCombosRes, listasNodosRes, cfgCanalRes] = await Promise.all([
        db.query(`
        SELECT
            nm.id, nm.codigo_nodo, nm.slug, nm.slug_historico, nm.nombre_marca, nm.bajada_marca, nm.subtitulo_marca,
            nm.gestor_nombre, nm.gestor_telefono, nm.gestor_email, nm.barrio_zona, nm.direccion_retiro,
            nm.latitud, nm.longitud, nm.bunker_cliente_id, nm.codigo_bunker_cliente,
            nm.cliente_madre_bunker_id, nm.codigo_bunker_cliente_madre, nm.usar_cuenta_madre_unificada,
            nm.cuenta_bancaria_id, nm.lista_precio_bunker_id, nm.cliente_operativo_id,
            nm.banco_display, nm.alias_bancario_display, nm.cbu_display, nm.titular_display, nm.cuil_display, nm.numero_cuenta_display,
            nm.usa_cuenta_compartida, nm.permitir_retiro_nodo, nm.permitir_reparto_propio, nm.permitir_envio_barrial,
            nm.permitir_encomienda, nm.cargo_envio_barrial, nm.margen_gestor_default_pct,
            nm.alicuota_iva_margen_pct, nm.alicuota_iibb_margen_pct, nm.cobro_efectivo_entrega,
            nm.config_ventanas_corte, nm.mostrar_ingredientes_tienda, nm.color_primario, nm.activo,
            nm.perfil_operativo, nm.modulos_activos, nm.config_paqueteria, nm.config_retiro_local,
            nm.config_empaque,
            COALESCE(nm.config_envio_barrial, '{}'::jsonb) AS config_envio_barrial,
            nm.config_video_bienvenida, nm.config_perfil_publico, nm.diccionario_textos, nm.plantilla_origen_id,
            nm.modo_vidriera_tienda,
            nm.tema_visual,
            COALESCE(nm.modo_prueba, false) AS modo_prueba,
            nm.modo_prueba_activado_at,
            nm.modo_prueba_activado_por,
            COALESCE(nm.config_receso, '{}'::jsonb) AS config_receso,
            (nm.logo_original_base64 IS NOT NULL AND LENGTH(nm.logo_original_base64) > 0) AS tiene_logo_imagen,
            (nm.logo_zpl_gfa IS NOT NULL AND LENGTH(nm.logo_zpl_gfa) > 0) AS tiene_logo_zpl,
            bc_propia.codigo_bunker_cliente AS propia_codigo_bc,
            bc_propia.cliente_nombre AS propia_nombre_bc,
            bc_propia.razon_social AS propia_razon_social_bc,
            bc_propia.cuit_cuil AS propia_cuit_bc,
            fcc_propia.id AS propia_cc_id,
            fcc_propia.saldo AS propia_cc_saldo,
            fcc_propia.estado AS propia_cc_estado,
            bc_madre.id AS madre_bc_id,
            bc_madre.codigo_bunker_cliente AS madre_codigo_bc,
            bc_madre.cliente_nombre AS madre_nombre_bc,
            bc_madre.razon_social AS madre_razon_social_bc,
            bc_madre.cuit_cuil AS madre_cuit_bc,
            fcc_madre.id AS madre_cc_id,
            fcc_madre.saldo AS madre_cc_saldo,
            fcc_madre.estado AS madre_cc_estado,
            COALESCE(ped_stats.pedidos_activos, 0)::int AS pedidos_activos,
            COALESCE(ped_stats.pedidos_historicos, 0)::int AS pedidos_historicos,
            COALESCE(ped_stats.facturacion_vecinos, 0)::numeric(14,2) AS facturacion_vecinos,
            COALESCE(ped_stats.facturacion_base_lamda, 0)::numeric(14,2) AS facturacion_base_lamda,
            COALESCE(ped_stats.retencion_fiscal_margen, 0)::numeric(14,2) AS retencion_fiscal_margen,
            COALESCE(ped_stats.ganancia_gestor, 0)::numeric(14,2) AS ganancia_gestor,
            COALESCE(ped_stats.pedidos_hoy, 0)::int AS pedidos_hoy,
            COALESCE(lote_stats.canastos_en_curso, 0)::int AS canastos_en_curso,
            COALESCE(lote_stats.canastos_totales, 0)::int AS canastos_totales,
            COALESCE(of_stats.ofertas_publicadas, 0)::int AS ofertas_publicadas,
            COALESCE(of_stats.excepciones_margen_lamda, 0)::int AS excepciones_margen_lamda,
            COALESCE(vec_stats.vecinos_registrados, 0)::int AS vecinos_registrados,
            COALESCE(tel_stats.visitantes_reales_hoy, 0)::int AS visitantes_reales_hoy,
            COALESCE(tel_stats.visitantes_admin_hoy, 0)::int AS visitantes_admin_hoy,
            COALESCE(tel_stats.visitantes_reales_7d, 0)::int AS visitantes_reales_7d,
            COALESCE(tel_stats.visitantes_admin_7d, 0)::int AS visitantes_admin_7d,
            COALESCE(tel_stats.eventos_reales_7d, 0)::int AS eventos_reales_7d,
            COALESCE(tel_stats.eventos_admin_7d, 0)::int AS eventos_admin_7d,
            tel_stats.ultimo_evento_arg AS ultimo_evento_arg,
            COALESCE(tel_stats.consultas_stock_7d, 0)::int AS consultas_stock_7d,
            COALESCE(cart_stats.carritos_activos, 0)::int AS carritos_sin_cerrar,
            COALESCE(cart_stats.carritos_activos_admin, 0)::int AS carritos_sin_cerrar_admin,
            COALESCE(sim_stats.pedidos_simulados, 0)::int AS pedidos_simulados,
            COALESCE(sim_stats.propuestas_simuladas, 0)::int AS propuestas_simuladas,
            COALESCE(sim_stats.visitantes_simulacion_hoy, 0)::int AS visitantes_simulacion_hoy,
            COALESCE(sim_stats.visitantes_simulacion_7d, 0)::int AS visitantes_simulacion_7d,
            COALESCE(sim_stats.carritos_simulacion, 0)::int AS carritos_simulacion,
            COALESCE(cust_stats.custodia_vecinos_lamda, 0)::numeric(14,2) AS custodia_vecinos_lamda,
            COALESCE(liq_pend_stats.operaciones_pendientes_liquidar_count, 0)::int AS operaciones_pendientes_liquidar_count,
            COALESCE(liq_pend_stats.comision_pendiente_liquidar, 0)::numeric(14,2) AS comision_pendiente_liquidar
        FROM public.nodos_maestro nm
        LEFT JOIN public.bunker_clientes bc_propia ON bc_propia.id = nm.bunker_cliente_id
        LEFT JOIN LATERAL (
            SELECT id, saldo, estado
            FROM public.factura_cuentas_corrientes
            WHERE codigo_bunker_cliente = COALESCE(bc_propia.codigo_bunker_cliente, nm.codigo_bunker_cliente)
            ORDER BY CASE WHEN nombre_cuenta = 'Cuenta Principal' THEN 0 ELSE 1 END, id ASC
            LIMIT 1
        ) fcc_propia ON true
        LEFT JOIN public.bunker_clientes bc_madre ON bc_madre.id = nm.cliente_madre_bunker_id
        LEFT JOIN LATERAL (
            SELECT id, saldo, estado
            FROM public.factura_cuentas_corrientes
            WHERE codigo_bunker_cliente = bc_madre.codigo_bunker_cliente
              AND COALESCE(estado, 'ACTIVA') = 'ACTIVA'
            ORDER BY CASE WHEN nombre_cuenta = 'Cuenta Principal' THEN 0 ELSE 1 END, id ASC
            LIMIT 1
        ) fcc_madre ON true
        LEFT JOIN LATERAL (
            SELECT COALESCE(SUM(GREATEST(COALESCE(nv.saldo_custodia_lamda, 0), 0)), 0) AS custodia_vecinos_lamda
            FROM public.nodos_vecinos nv
            WHERE nv.nodo_id = nm.id
              AND COALESCE(nv.es_simulacion, false) = false
        ) cust_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                COUNT(*)::int AS operaciones_pendientes_liquidar_count,
                COALESCE(SUM(COALESCE(npv.ganancia_total_gestor, 0)), 0) AS comision_pendiente_liquidar
            FROM public.nodos_pedidos_vecinos npv
            WHERE npv.nodo_id = nm.id
              AND COALESCE(npv.es_simulacion, false) = false
              AND npv.liquidacion_id IS NULL
              AND UPPER(COALESCE(npv.estado_operativo, '')) NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
              AND (
                  COALESCE(npv.impactado_cta_cte_pago, false) = true
                  OR COALESCE(npv.es_cortesia, false) = true
                  OR UPPER(COALESCE(npv.estado_pago, '')) IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA', 'PAGADO', 'CONCILIADO')
              )
        ) liq_pend_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                COUNT(*) FILTER (WHERE estado_operativo NOT IN ('ENTREGADO_VECINO', 'ANULADO')) AS pedidos_activos,
                COUNT(*) FILTER (WHERE estado_operativo <> 'ANULADO') AS pedidos_historicos,
                COALESCE(SUM(total_vecino) FILTER (WHERE estado_operativo <> 'ANULADO'), 0) AS facturacion_vecinos,
                COALESCE(SUM(total_base_lamda) FILTER (WHERE estado_operativo <> 'ANULADO'), 0) AS facturacion_base_lamda,
                COALESCE(SUM(COALESCE(retencion_fiscal_margen, 0)) FILTER (WHERE estado_operativo <> 'ANULADO'), 0) AS retencion_fiscal_margen,
                COALESCE(SUM(ganancia_total_gestor) FILTER (WHERE estado_operativo <> 'ANULADO'), 0) AS ganancia_gestor,
                COUNT(*) FILTER (
                    WHERE estado_operativo <> 'ANULADO'
                      AND (created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date =
                          (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                ) AS pedidos_hoy
            FROM public.nodos_pedidos_vecinos
            WHERE nodo_id = nm.id
              AND COALESCE(es_simulacion, false) = false
        ) ped_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                COUNT(*) FILTER (WHERE COALESCE(liquidacion_cerrada, false) = false) AS canastos_en_curso,
                COUNT(*) AS canastos_totales
            FROM public.nodos_lotes_estacion
            WHERE nodo_id = nm.id
              AND COALESCE(es_simulacion, false) = false
        ) lote_stats ON true
        LEFT JOIN LATERAL (
            SELECT COUNT(*) FILTER (WHERE publicado_tienda = true) AS ofertas_publicadas,
                   COUNT(*) FILTER (WHERE margen_lamda_override_pct IS NOT NULL) AS excepciones_margen_lamda
            FROM public.nodos_ofertas_gestor
            WHERE nodo_id = nm.id
        ) of_stats ON true
        LEFT JOIN LATERAL (
            SELECT COUNT(*) FILTER (WHERE COALESCE(activo, true) = true) AS vecinos_registrados
            FROM public.nodos_vecinos
            WHERE nodo_id = nm.id
              AND COALESCE(es_simulacion, false) = false
        ) vec_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE es_admin_gestor = false
                      AND es_ia_bot = false
                      AND (created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date =
                          (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                ) AS visitantes_reales_hoy,
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE es_admin_gestor = true
                      AND es_ia_bot = false
                      AND (created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date =
                          (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                ) AS visitantes_admin_hoy,
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE es_admin_gestor = false
                      AND es_ia_bot = false
                      AND created_at >= NOW() - INTERVAL '7 days'
                ) AS visitantes_reales_7d,
                COUNT(DISTINCT visitor_id) FILTER (
                    WHERE es_admin_gestor = true
                      AND es_ia_bot = false
                      AND created_at >= NOW() - INTERVAL '7 days'
                ) AS visitantes_admin_7d,
                COUNT(*) FILTER (
                    WHERE es_admin_gestor = false
                      AND es_ia_bot = false
                      AND created_at >= NOW() - INTERVAL '7 days'
                ) AS eventos_reales_7d,
                COUNT(*) FILTER (
                    WHERE es_admin_gestor = true
                      AND es_ia_bot = false
                      AND created_at >= NOW() - INTERVAL '7 days'
                ) AS eventos_admin_7d,
                TO_CHAR(
                    MAX(created_at) FILTER (WHERE es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires',
                    'DD/MM/YYYY HH24:MI'
                ) AS ultimo_evento_arg,
                COUNT(*) FILTER (
                    WHERE tipo_evento = 'consulta_stock_producto'
                      AND es_admin_gestor = false
                      AND es_ia_bot = false
                      AND created_at >= NOW() - INTERVAL '7 days'
                )::int AS consultas_stock_7d
            FROM public.nodos_tienda_eventos
            WHERE nodo_id = nm.id
              AND COALESCE(es_simulacion, false) = false
        ) tel_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                COUNT(*) FILTER (WHERE COALESCE(c.es_admin_gestor, false) = false) AS carritos_activos,
                COUNT(*) FILTER (WHERE COALESCE(c.es_admin_gestor, false) = true) AS carritos_activos_admin
            FROM public.nodos_tienda_carritos_activos c
            WHERE c.nodo_id = nm.id
              AND COALESCE(c.es_simulacion, false) = false
              AND c.estado IN ('EN_TIENDA', 'ABANDONADO')
              AND c.unidades > 0
        ) cart_stats ON true
        LEFT JOIN LATERAL (
            SELECT
                (SELECT COUNT(*) FROM public.nodos_pedidos_vecinos sp WHERE sp.nodo_id = nm.id AND sp.es_simulacion = true) AS pedidos_simulados,
                (
                    (SELECT COUNT(*) FROM public.nodos_propuestas_fracciones sf WHERE sf.nodo_solicitante_id = nm.id AND sf.es_simulacion = true)
                    + (SELECT COUNT(*) FROM public.nodos_propuestas_combos sc WHERE sc.nodo_solicitante_id = nm.id AND sc.es_simulacion = true)
                ) AS propuestas_simuladas,
                (
                    SELECT COUNT(DISTINCT se.visitor_id)
                    FROM public.nodos_tienda_eventos se
                    WHERE se.nodo_id = nm.id
                      AND COALESCE(se.es_simulacion, false) = true
                      AND se.es_admin_gestor = false
                      AND se.es_ia_bot = false
                      AND (se.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date =
                          (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                ) AS visitantes_simulacion_hoy,
                (
                    SELECT COUNT(DISTINCT se.visitor_id)
                    FROM public.nodos_tienda_eventos se
                    WHERE se.nodo_id = nm.id
                      AND COALESCE(se.es_simulacion, false) = true
                      AND se.es_admin_gestor = false
                      AND se.es_ia_bot = false
                      AND se.created_at >= NOW() - INTERVAL '7 days'
                ) AS visitantes_simulacion_7d,
                (
                    SELECT COUNT(*)
                    FROM public.nodos_tienda_carritos_activos sc
                    WHERE sc.nodo_id = nm.id
                      AND COALESCE(sc.es_simulacion, false) = true
                      AND COALESCE(sc.es_admin_gestor, false) = false
                      AND sc.estado IN ('EN_TIENDA', 'ABANDONADO')
                      AND sc.unidades > 0
                ) AS carritos_simulacion
        ) sim_stats ON true
        ORDER BY nm.activo DESC, nm.id ASC
    `),
        db.query(`SELECT COUNT(*)::int AS cnt FROM public.nodos_propuestas_fracciones WHERE estado = 'PENDIENTE_COTIZACION' AND COALESCE(es_simulacion, false) = false`)
            .catch(() => ({ rows: [{ cnt: 0 }] })),
        db.query(`SELECT COUNT(*)::int AS cnt FROM public.nodos_propuestas_combos WHERE estado = 'PENDIENTE_COTIZACION' AND COALESCE(es_simulacion, false) = false`)
            .catch(() => ({ rows: [{ cnt: 0 }] })),
        db.query(`SELECT id, nombre, descripcion, activa, COALESCE(canal_comercial, 'MAYORISTA') AS canal_comercial FROM public.bunker_listas_precios WHERE UPPER(COALESCE(canal_comercial, '')) = 'NODOS' ORDER BY id ASC`)
            .catch(() => ({ rows: [] })),
        db.query(`SELECT id, cuenta_bancaria_id, banco_recaudador, alias_recaudador, cbu_recaudador, titular_recaudador, telefonos_internos_prueba, updated_at FROM public.nodos_configuracion_canal WHERE id = 1 LIMIT 1`)
            .catch(() => ({ rows: [] }))
    ]);

    const pendFracc = Number(pendFraccRes.rows[0]?.cnt || 0);
    const pendCombos = Number(pendCombosRes.rows[0]?.cnt || 0);

    const nodos = nodosRes.rows.map((r) => {
        const usaMadre = false;
        const cuitPropiaDig = String(r.propia_cuit_bc || '').replace(/\D/g, '');
        const cuitMadreDig = String(r.madre_cuit_bc || '').replace(/\D/g, '');
        const comparteCuitConMadre = Boolean(
            r.madre_bc_id &&
            Number(r.madre_bc_id) !== Number(r.bunker_cliente_id) &&
            cuitPropiaDig.length >= 7 &&
            cuitPropiaDig === cuitMadreDig
        );
        const proximaEntrega = typeof calcularProximaEntregaFn === 'function'
            ? calcularProximaEntregaFn(r.config_ventanas_corte)
            : null;

        const rawPerfil = String(r.perfil_operativo || 'VECINOS').trim().toLowerCase();
        const perfilCanon = (rawPerfil === 'redes' || rawPerfil === 'ecommerce_fulfillment' || rawPerfil === 'creador_online' || rawPerfil === 'fulfillment_lamda')
            ? 'REDES'
            : ((rawPerfil === 'locales' || rawPerfil === 'local' || rawPerfil === 'comercio_pickup' || rawPerfil === 'pickup_point' || rawPerfil === 'local_fisico')
                ? 'LOCALES'
                : 'VECINOS');
        const presetMod = perfilCanon === 'REDES'
            ? {
                retiro_punto: false, reparto_zonal: false, hoja_de_ruta: false, envio_paqueteria: true,
                venta_continua_24_7: true, despacho_desde_lamda: true, canasto_consolidado: false,
                cobro_efectivo_entrega: false, mostrador_entrega_rapida: false,
                checkout_omitir_paso_entrega_si_unico: true, mostrar_horarios_comerciales: false,
                ocultar_franja_info_superior: false,
                permitir_autogestion_video_gestor: true,
                abastecimiento_modo: 'despacho_correo', etiqueta_zpl_formato: 'postal_fulfillment'
            }
            : (perfilCanon === 'LOCALES'
                ? {
                    retiro_punto: true, reparto_zonal: false, hoja_de_ruta: false, envio_paqueteria: false,
                    venta_continua_24_7: false, despacho_desde_lamda: false, canasto_consolidado: true,
                    cobro_efectivo_entrega: false, mostrador_entrega_rapida: true,
                    checkout_omitir_paso_entrega_si_unico: true, mostrar_horarios_comerciales: true,
                    ocultar_franja_info_superior: true,
                    permitir_autogestion_video_gestor: true,
                    abastecimiento_modo: 'camioneta_lamda', etiqueta_zpl_formato: 'mostrador_local'
                }
                : {
                    retiro_punto: true, reparto_zonal: true, hoja_de_ruta: true, envio_paqueteria: false,
                    venta_continua_24_7: false, despacho_desde_lamda: false, canasto_consolidado: true,
                    cobro_efectivo_entrega: true, mostrador_entrega_rapida: false,
                    checkout_omitir_paso_entrega_si_unico: true, mostrar_horarios_comerciales: false,
                    ocultar_franja_info_superior: false,
                    permitir_autogestion_video_gestor: true,
                    abastecimiento_modo: 'retiro_deposito', etiqueta_zpl_formato: 'vecinal'
                });
        const modGuard = (r.modulos_activos && typeof r.modulos_activos === 'object' && !Array.isArray(r.modulos_activos)) ? r.modulos_activos : {};
        const cobroEfvoVal = Boolean(
            r.cobro_efectivo_entrega ??
            modGuard.cobro_efectivo_entrega ??
            presetMod.cobro_efectivo_entrega
        );
        const modulosResueltos = {
            ...presetMod,
            ...modGuard,
            cobro_efectivo_entrega: cobroEfvoVal
        };
        const videoBienvenidaNorm = require('./nodosFotosService').normalizarConfigVideoBienvenida(r.config_video_bienvenida);
        const aparienciaResuelta = aparienciaSchema.resolverAparienciaTiendaNodo({
            ...r,
            modulos_activos: modulosResueltos,
            config_video_bienvenida: videoBienvenidaNorm
        });

        return {
            id: Number(r.id),
            codigo_nodo: r.codigo_nodo,
            slug: r.slug,
            slug_historico: r.slug_historico || null,
            nombre_marca: r.nombre_marca,
            bajada_marca: r.bajada_marca || null,
            subtitulo_marca: r.subtitulo_marca || '',
            gestor_nombre: r.gestor_nombre || '',
            gestor_telefono: r.gestor_telefono || '',
            gestor_email: r.gestor_email || '',
            barrio_zona: r.barrio_zona || '',
            direccion_retiro: r.direccion_retiro || '',
            latitud: r.latitud !== null && r.latitud !== undefined ? Number(r.latitud) : null,
            longitud: r.longitud !== null && r.longitud !== undefined ? Number(r.longitud) : null,
            lista_precio_bunker_id: r.lista_precio_bunker_id ? Number(r.lista_precio_bunker_id) : null,
            cliente_operativo_id: r.cliente_operativo_id ? Number(r.cliente_operativo_id) : null,
            config_ventanas_corte: Array.isArray(r.config_ventanas_corte) ? r.config_ventanas_corte : [],
            color_primario: r.color_primario || '#16a34a',
            tiene_logo_imagen: Boolean(r.tiene_logo_imagen),
            tiene_logo_zpl: Boolean(r.tiene_logo_zpl),
            tema_visual: (() => {
                const tv = require('./nodosBarrialesService').enriquecerTemaVisualConVersionAssets(r.tema_visual);
                if (!tv || typeof tv !== 'object') return tv;
                const limpio = { ...tv };
                if (limpio.logos && typeof limpio.logos === 'object') {
                    const logosLimpios = {};
                    for (const [k, v] of Object.entries(limpio.logos)) {
                        if (typeof v === 'string' && v.startsWith('data:')) continue;
                        logosLimpios[k] = v;
                    }
                    limpio.logos = logosLimpios;
                }
                return limpio;
            })(),
            activo: r.activo !== false,
            modo_prueba: Boolean(r.modo_prueba),
            modo_prueba_activado_at: r.modo_prueba_activado_at || null,
            modo_prueba_activado_por: r.modo_prueba_activado_por || null,
            receso_tienda: evaluarEstadoRecesoTienda(r.config_receso, {
                nodo: r,
                proximaEntrega: require('./nodosBarrialesService').calcularProximaEntregaNodo(
                    r.config_ventanas_corte,
                    null,
                    { configReceso: r.config_receso }
                )
            }),
            pedidos_simulados: Number(r.pedidos_simulados || 0),
            propuestas_simuladas: Number(r.propuestas_simuladas || 0),
            perfil_operativo: perfilCanon,
            cobro_efectivo_entrega: cobroEfvoVal,
            modulos_activos: modulosResueltos,
            modo_vidriera_tienda: aparienciaSchema.mapearLayoutAModoVidrieraLegacy(aparienciaResuelta.catalogo_layout),
            apariencia: aparienciaResuelta,
            config_paqueteria: (r.config_paqueteria && typeof r.config_paqueteria === 'object' && !Array.isArray(r.config_paqueteria))
                ? r.config_paqueteria
                : {},
            config_empaque: require('./nodosBarrialesService').normalizarConfigEmpaqueNodo(r.config_empaque, r.slug),
            config_envio_barrial: coberturaBarrialHelper.normalizarConfigEnvioBarrial(r.config_envio_barrial, r),
            config_retiro_local: (r.config_retiro_local && typeof r.config_retiro_local === 'object' && !Array.isArray(r.config_retiro_local))
                ? r.config_retiro_local
                : {},
            config_video_bienvenida: videoBienvenidaNorm,
            config_perfil_publico: require('./nodosBarrialesService').normalizarConfigPerfilPublico(r.config_perfil_publico),
            diccionario_textos: (r.diccionario_textos && typeof r.diccionario_textos === 'object' && !Array.isArray(r.diccionario_textos))
                ? r.diccionario_textos
                : {},
            plantilla_origen_id: r.plantilla_origen_id ? Number(r.plantilla_origen_id) : null,
            permitir_retiro_nodo: r.permitir_retiro_nodo !== false,
            permitir_reparto_propio: Boolean(r.permitir_reparto_propio ?? r.permitir_envio_barrial),
            permitir_encomienda: Boolean(r.permitir_encomienda),
            cargo_envio_barrial: Number(r.cargo_envio_barrial || 0),
            margen_lamda_default_pct: Number(r.margen_lamda_default_pct ?? 25),
            margen_gestor_default_pct: Number(r.margen_gestor_default_pct ?? 28),
            alicuota_iva_margen_pct: Number(r.alicuota_iva_margen_pct ?? 21),
            alicuota_iibb_margen_pct: Number(r.alicuota_iibb_margen_pct ?? 4),
            mostrar_ingredientes_tienda: r.mostrar_ingredientes_tienda !== false,
            usa_cuenta_compartida: r.usa_cuenta_compartida !== false,
            banco_display: r.banco_display || '',
            alias_bancario_display: r.alias_bancario_display || '',
            cbu_display: r.cbu_display || '',
            titular_display: r.titular_display || '',
            cuil_display: r.cuil_display || '',
            numero_cuenta_display: r.numero_cuenta_display || '',
            contabilidad: {
                usar_cuenta_madre_unificada: false,
                modalidad: 'LEDGER_PROPIO_NODO',
                modalidad_label: `Ledger Tienda (${r.propia_codigo_bc || r.codigo_bunker_cliente || 'CB-NODO'})`,
                bunker_cliente_operativo_id: r.bunker_cliente_id ? Number(r.bunker_cliente_id) : null,
                codigo_cuenta_operativa: r.propia_codigo_bc || r.codigo_bunker_cliente || null,
                titular_cuenta_operativa: r.propia_nombre_bc || r.nombre_marca || '',
                cuenta_corriente_operativa_id: r.propia_cc_id ? Number(r.propia_cc_id) : null,
                saldo_cuenta_operativa: Number(r.propia_cc_saldo || 0),
                codigo_subcuenta_nodo: r.propia_codigo_bc || r.codigo_bunker_cliente || null,
                estado_subcuenta_nodo: r.propia_cc_estado || 'ACTIVA',
                cliente_madre_bunker_id: r.madre_bc_id ? Number(r.madre_bc_id) : null,
                codigo_cliente_madre: r.madre_codigo_bc || null,
                nombre_cliente_madre: r.madre_nombre_bc || r.madre_razon_social_bc || null,
                saldo_cuenta_madre: r.madre_cc_id ? Number(r.madre_cc_saldo || 0) : null,
                saldo_subcuenta_nodo: r.propia_cc_id ? Number(r.propia_cc_saldo || 0) : 0,
                custodia_vecinos_lamda: Number(r.custodia_vecinos_lamda || 0),
                comision_pendiente_liquidar: Number(r.comision_pendiente_liquidar || 0),
                operaciones_pendientes_liquidar_count: Number(r.operaciones_pendientes_liquidar_count || 0),
                cuit_subcuenta_nodo: r.propia_cuit_bc || null,
                cuit_cliente_madre: r.madre_cuit_bc || null,
                comparte_cuit_con_madre: comparteCuitConMadre
            },
            comercial: {
                pedidos_activos: Number(r.pedidos_activos || 0),
                pedidos_historicos: Number(r.pedidos_historicos || 0),
                pedidos_hoy: Number(r.pedidos_hoy || 0),
                facturacion_vecinos: Number(r.facturacion_vecinos || 0),
                facturacion_base_lamda: Number(r.facturacion_base_lamda || 0),
                retencion_fiscal_margen: Number(r.retencion_fiscal_margen || 0),
                ganancia_gestor: Number(r.ganancia_gestor || 0),
                canastos_en_curso: Number(r.canastos_en_curso || 0),
                canastos_totales: Number(r.canastos_totales || 0),
                ofertas_publicadas: Number(r.ofertas_publicadas || 0),
                excepciones_margen_lamda: Number(r.excepciones_margen_lamda || 0),
                vecinos_registrados: Number(r.vecinos_registrados || 0),
                visitantes_reales_hoy: Number(r.visitantes_reales_hoy || 0),
                visitantes_admin_hoy: Number(r.visitantes_admin_hoy || 0),
                visitantes_reales_7d: Number(r.visitantes_reales_7d || 0),
                visitantes_admin_7d: Number(r.visitantes_admin_7d || 0),
                eventos_reales_7d: Number(r.eventos_reales_7d || 0),
                eventos_admin_7d: Number(r.eventos_admin_7d || 0),
                ultimo_evento_arg: r.ultimo_evento_arg || null,
                consultas_stock_7d: Number(r.consultas_stock_7d || 0),
                carritos_sin_cerrar: Number(r.carritos_sin_cerrar || 0),
                carritos_sin_cerrar_admin: Number(r.carritos_sin_cerrar_admin || 0),
                visitantes_simulacion_hoy: Number(r.visitantes_simulacion_hoy || 0),
                visitantes_simulacion_7d: Number(r.visitantes_simulacion_7d || 0),
                carritos_simulacion: Number(r.carritos_simulacion || 0),
                proxima_entrega: proximaEntrega ? {
                    label_completo: proximaEntrega.asignada?.label_completo || '',
                    fecha_entrega_iso: proximaEntrega.asignada?.fecha_entrega_iso || '',
                    ventana_retiro: proximaEntrega.asignada?.ventana_retiro || '',
                    corte_texto: proximaEntrega.asignada?.corte_texto || '',
                    paso_horario_corte: Boolean(proximaEntrega.paso_horario_corte)
                } : null
            }
        };
    });

    return {
        ok: true,
        fecha_servidor: new Date().toISOString(),
        modo_laboratorio: String(process.env.LAMDA_MODO_LABORATORIO || '').trim().toLowerCase() === 'true'
            && String(process.env.DB_NAME || '').trim() === 'etiquetas_pruebas',
        total_nodos: nodos.length,
        solicitudes_pendientes: {
            fracciones: pendFracc,
            combos: pendCombos,
            total: pendFracc + pendCombos
        },
        listas_precios_nodos: listasNodosRes.rows || [],
        config_cuenta_canal: cfgCanalRes.rows[0] || null,
        nodos
    };
}

/**
 * VISTA A (Detalle) — Ficha Integral de un Nodo:
 * Movimientos contables filtrados por referencia del nodo (cuando usa Cuenta Madre Unificada)
 * o de su subcuenta propia, más Lotes/Canastos, Remitos/Presupuestos, Liquidaciones y Pedidos.
 */
async function obtenerFichaDetalleNodo(idOrSlug, { calcularProximaEntregaFn = null } = {}) {
    await asegurarEsquemaAnaliticaNodos();
    const baseNodo = await resolverNodoBasico(idOrSlug);
    if (!baseNodo) {
        throw new Error('Nodo no encontrado.');
    }

    const resumen = await obtenerResumenCentroNodos({ calcularProximaEntregaFn });
    const fichaNodo = resumen.nodos.find((n) => Number(n.id) === Number(baseNodo.id));
    if (!fichaNodo) {
        throw new Error('No se pudo construir el resumen del Nodo.');
    }

    const nodoId = Number(fichaNodo.id);
    const ccPropiaId = fichaNodo.contabilidad.cuenta_corriente_operativa_id;
    const nombreCortoMarca = String(fichaNodo.nombre_marca || '')
        .split('·')[0]
        .trim() || fichaNodo.nombre_marca;

    // Modelo contable único: los movimientos operativos de la tienda SIEMPRE se leen de su ledger CB-NODO-xxx
    let movimientosContablesNodo = [];
    const movimientosGeneralesMadre = [];
    if (ccPropiaId) {
        const movPropiaRes = await db.query(
            `SELECT id, cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                    tipo_comprobante, comprobante_id, descripcion, fecha_movimiento,
                    creado_en, presupuesto_id, origen_tipo, metadatos
             FROM public.factura_cuenta_corriente_movimientos
             WHERE cuenta_corriente_id = $1::int
             ORDER BY COALESCE(fecha_movimiento, creado_en) DESC, id DESC
             LIMIT 60`,
            [ccPropiaId]
        );
        movimientosContablesNodo = movPropiaRes.rows;
    }

    const [movInternosRes, canastosRes, liquidacionesRes, remitosRes, pedidosRes] = await Promise.all([
        db.query(
            `SELECT id, lote_canasto_id, pedido_vecino_id, tipo_movimiento, signo,
                    monto, saldo_resultante, concepto, referencia_externa,
                    COALESCE(es_simulacion, false) AS es_simulacion, created_at
             FROM public.nodos_movimientos_cta_cte
             WHERE nodo_id = $1::int
             ORDER BY id DESC
             LIMIT 50`,
            [nodoId]
        ),
        db.query(
            `SELECT id, codigo_canasto, fecha_entrega_iso, fecha_entrega_label, ventana_horaria_label,
                    estado_canasto, total_bolsas, bolsas_armadas, total_kilos_lote,
                    total_base_lamda, total_venta_vecinos, ganancia_estimada_gestor,
                    debito_cta_cte_registrado, movimiento_cc_id, liquidacion_cerrada,
                    liquidacion_id, presupuesto_id_local, id_presupuesto_ext,
                    secuencia_operativa_lamda, COALESCE(es_simulacion, false) AS es_simulacion, created_at
             FROM public.nodos_lotes_estacion
             WHERE nodo_id = $1::int
             ORDER BY id DESC
             LIMIT 40`,
            [nodoId]
        ),
        db.query(
            `SELECT nll.*, COALESCE(nll.es_simulacion, false) AS es_simulacion,
                    nle.codigo_canasto, nle.fecha_entrega_label,
                    COALESCE(nll.cantidad_ordenes, jsonb_array_length(COALESCE(nll.detalle_ordenes_json, '[]'::jsonb)), 0)::int AS cantidad_ordenes
             FROM public.nodos_liquidaciones_lote nll
             LEFT JOIN public.nodos_lotes_estacion nle ON nle.id = nll.lote_canasto_id
             WHERE nll.nodo_id = $1::int
             ORDER BY nll.id DESC
             LIMIT 40`,
            [nodoId]
        ),
        db.query(
            `SELECT p.id, p.id_presupuesto_ext, p.fecha, p.fecha_entrega, p.tipo_comprobante,
                    p.secuencia, p.estado_logistico, p.nota,
                    COALESCE(SUM(pd.cantidad * pd.precio1), 0)::numeric(14,2) AS importe_estimado
             FROM public.presupuestos p
             LEFT JOIN public.presupuestos_detalles pd ON pd.id_presupuesto = p.id
             WHERE COALESCE(p.activo, true) = true
               AND (
                   p.id IN (
                       SELECT presupuesto_id_local FROM public.nodos_lotes_estacion WHERE nodo_id = $1::int AND presupuesto_id_local IS NOT NULL
                       UNION
                       SELECT presupuesto_id_local FROM public.nodos_pedidos_vecinos WHERE nodo_id = $1::int AND presupuesto_id_local IS NOT NULL
                   )
                   OR p.nota ILIKE ('%' || $2 || '%')
                   OR (p.tipo_comprobante = 'Canasto Nodo' AND p.nota ILIKE ('%' || $3 || '%'))
               )
             GROUP BY p.id
             ORDER BY p.id DESC
             LIMIT 40`,
            [nodoId, fichaNodo.codigo_nodo, nombreCortoMarca]
        ),
        db.query(
            `SELECT npv.id, npv.codigo_pedido, npv.vecino_id, npv.vecino_nombre, npv.vecino_telefono,
                    npv.modalidad_entrega, npv.direccion_entrega, npv.fecha_entrega_label,
                    npv.medio_pago, npv.estado_pago, npv.estado_operativo,
                    COALESCE(npv.impactado_cta_cte_pago, false) AS impactado_cta_cte_pago,
                    (COALESCE(npv.impactado_cta_cte_pago, false) = true OR UPPER(COALESCE(npv.estado_pago, '')) IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR')) AS pago_confirmado,
                    COALESCE(npv.monto_declarado_cliente, 0)::numeric(14,2) AS monto_declarado_cliente,
                    COALESCE(npv.monto_acreditado_banco, 0)::numeric(14,2) AS monto_acreditado_banco,
                    COALESCE(npv.reclamo_pago_no_recibido, false) AS reclamo_pago_no_recibido,
                    npv.total_vecino, npv.total_base_lamda,
                    COALESCE(npv.retencion_fiscal_margen, 0)::numeric(14,2) AS retencion_fiscal_margen,
                    COALESCE(npv.empaque_cantidad_usada, 0)::int AS empaque_cantidad_usada,
                    COALESCE(npv.costo_empaque_neto, 0)::numeric(14,2) AS costo_empaque_neto,
                    COALESCE(npv.iva_empaque, 0)::numeric(14,2) AS iva_empaque,
                    COALESCE(npv.costo_empaque_lamda, 0)::numeric(14,2) AS costo_empaque_lamda,
                    npv.ganancia_total_gestor,
                    npv.tracking_token, npv.hito_tracking_actual, npv.created_at,
                    npv.ventana_estimada_desde, npv.ventana_estimada_hasta, npv.ventana_estimada_label,
                    npv.entregado_a_tercero, npv.entrega_tercero_json, npv.foto_entrega_url,
                    npv.cliente_confirmo_recepcion_at, npv.calificacion_estrellas, npv.calificacion_comentario, npv.calificacion_at,
                    COALESCE(npv.es_simulacion, false) AS es_simulacion,
                    nle.codigo_canasto,
                    COALESCE(it.total_unidades, 0)::int AS total_unidades,
                    COALESCE(it.resumen_items, '') AS resumen_items
             FROM public.nodos_pedidos_vecinos npv
             LEFT JOIN public.nodos_lotes_estacion nle ON nle.id = npv.lote_canasto_id
             LEFT JOIN LATERAL (
                 SELECT
                     SUM(npi.cantidad) AS total_unidades,
                     STRING_AGG(
                         npi.cantidad::text || 'x [' || COALESCE(nac.sku_nodo, npi.sku_nodo, 'S/C') || '] ' ||
                         COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, npi.nombre_publico),
                         ' · ' ORDER BY npi.id ASC
                     ) AS resumen_items
                 FROM public.nodos_pedidos_items npi
                 LEFT JOIN public.nodos_articulos_catalogo nac ON nac.id = npi.articulo_catalogo_id
                 LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(COALESCE(nac.sku_nodo, npi.sku_nodo))
                 WHERE npi.pedido_id = npv.id
             ) it ON true
             WHERE npv.nodo_id = $1::int
             ORDER BY npv.id DESC
             LIMIT 50`,
            [nodoId]
        )
    ]);

    const totalDebitosNodo = movimientosContablesNodo
        .filter((m) => String(m.tipo_movimiento || '').toUpperCase() === 'DEBITO')
        .reduce((acc, m) => acc + Number(m.monto || 0), 0);
    const totalCreditosNodo = movimientosContablesNodo
        .filter((m) => String(m.tipo_movimiento || '').toUpperCase() === 'CREDITO')
        .reduce((acc, m) => acc + Number(m.monto || 0), 0);

    return {
        ok: true,
        nodo: fichaNodo,
        resumen_contable_filtrado: {
            cantidad_movimientos_nodo: movimientosContablesNodo.length,
            total_cargos_nodo: Number(totalDebitosNodo.toFixed(2)),
            total_abonos_nodo: Number(totalCreditosNodo.toFixed(2)),
            resultado_neto_movimientos_nodo: Number((totalDebitosNodo - totalCreditosNodo).toFixed(2))
        },
        movimientos_contables_nodo: movimientosContablesNodo,
        movimientos_generales_madre: movimientosGeneralesMadre,
        movimientos_internos_nodo: movInternosRes.rows,
        canastos: canastosRes.rows,
        liquidaciones: liquidacionesRes.rows,
        remitos_presupuestos: remitosRes.rows,
        pedidos_recientes: pedidosRes.rows
    };
}

/**
 * VISTA B — Radar en Vivo, Flujo de Nube, Embudo y Carritos Abandonados por Nodo.
 */
async function obtenerRadarAnaliticaNodos({
    nodoId = null,
    rango = '24h',
    fecha = null,
    audiencia = 'clientes',
    limiteEventos = 400,
    incluirSimulacion = false
} = {}) {
    await asegurarEsquemaAnaliticaNodos();

    const incluirSimulacionRadar = incluirSimulacion === true || String(incluirSimulacion || '').toLowerCase() === 'true';
    let filtroNodoId = null;
    if (nodoId && String(nodoId).toLowerCase() !== 'todos') {
        const nObj = await resolverNodoBasico(nodoId);
        if (nObj) filtroNodoId = Number(nObj.id);
    }

    const hoyArgRes = await db.query(`
        SELECT TO_CHAR(NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS hoy
    `);
    const hoyArg = hoyArgRes.rows[0].hoy;

    const modoRango = String(rango || '24h').trim().toLowerCase();
    const fechaSeleccionada = (fecha && /^\d{4}-\d{2}-\d{2}$/.test(String(fecha).trim()))
        ? String(fecha).trim()
        : hoyArg;

    // Construir cláusula base (nodo + ventana temporal, SIN filtro de audiencia)
    // y cláusula completa (agregando filtro de audiencia).
    const params = [];
    const baseSinSimConds = [];

    if (filtroNodoId) {
        params.push(filtroNodoId);
        baseSinSimConds.push(`e.nodo_id = $${params.length}::int`);
    }

    if (modoRango === '24h') {
        baseSinSimConds.push(`e.created_at >= NOW() - INTERVAL '24 hours'`);
    } else if (modoRango === '7d') {
        baseSinSimConds.push(`e.created_at >= NOW() - INTERVAL '7 days'`);
    } else if (modoRango === '30d') {
        baseSinSimConds.push(`e.created_at >= NOW() - INTERVAL '30 days'`);
    } else if (modoRango === 'todo') {
        // Sin recorte de fecha
    } else {
        params.push(fechaSeleccionada);
        baseSinSimConds.push(`(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = $${params.length}::date`);
    }

    const baseConds = incluirSimulacionRadar
        ? [...baseSinSimConds]
        : [`COALESCE(e.es_simulacion, false) = false`, ...baseSinSimConds];

    const whereBaseSql = baseConds.length > 0 ? `WHERE ${baseConds.join(' AND ')}` : '';
    const whereSimPeriodoSql = `WHERE COALESCE(e.es_simulacion, false) = true AND e.es_ia_bot = false${baseSinSimConds.length > 0 ? ' AND ' + baseSinSimConds.join(' AND ') : ''}`;

    const aud = String(audiencia || 'clientes').trim().toLowerCase();
    const conds = [...baseConds];
    if (aud === 'admin_gestor') {
        conds.push(`e.es_admin_gestor = true AND e.es_ia_bot = false`);
    } else if (aud === 'todos') {
        // Incluye clientes, admin/gestor y bots identificados con insignias
    } else {
        // Por defecto: solo clientes reales (sin admin/gestor ni bots)
        conds.push(`e.es_admin_gestor = false AND e.es_ia_bot = false`);
    }

    const whereSql = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';

    // Fechas recientes con actividad + contexto global del nodo (sin recorte de audiencia)
    const paramsFechas = [];
    let whereFechas = incluirSimulacionRadar
        ? `WHERE es_ia_bot = false`
        : `WHERE es_ia_bot = false AND COALESCE(es_simulacion, false) = false`;
    let whereNodoOnly = incluirSimulacionRadar ? '' : `WHERE COALESCE(es_simulacion, false) = false`;
    if (filtroNodoId) {
        paramsFechas.push(filtroNodoId);
        whereFechas += ` AND nodo_id = $1::int`;
        whereNodoOnly = incluirSimulacionRadar
            ? `WHERE nodo_id = $1::int`
            : `WHERE nodo_id = $1::int AND COALESCE(es_simulacion, false) = false`;
    }

    const lim = Math.min(800, Math.max(50, Number(limiteEventos) || 400));
    const paramsEventos = [...params, lim];

    const simCartConds = [
        `c.estado IN ('EN_TIENDA', 'ABANDONADO')`,
        `c.unidades > 0`,
        `COALESCE(c.es_simulacion, false) = true`
    ];
    const simCartParams = [];
    if (filtroNodoId) {
        simCartParams.push(filtroNodoId);
        simCartConds.push(`c.nodo_id = $1::int`);
    }

    const [
        fechasDispRes,
        contextoGlobalRes,
        resumenAudienciasRes,
        simPeriodoRes,
        simCartsRes,
        kpisRes,
        embudoCheckoutRes,
        origenesRes,
        porNodoRes,
        topCategoriasRes,
        topBusquedasRes,
        topProductosRes,
        eventosRes
    ] = await Promise.all([
        db.query(
            `SELECT
                TO_CHAR(created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha,
                TO_CHAR(created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY') AS fecha_display,
                COUNT(DISTINCT visitor_id) FILTER (WHERE es_admin_gestor = false)::int AS visitantes_clientes,
                COUNT(DISTINCT visitor_id) FILTER (WHERE es_admin_gestor = true)::int AS visitantes_admin,
                COUNT(*)::int AS eventos
             FROM public.nodos_tienda_eventos
             ${whereFechas}
             GROUP BY 1, 2
             ORDER BY 1 DESC
             LIMIT 30`,
            paramsFechas
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (WHERE es_ia_bot = false)::int AS eventos_historico_total,
                COUNT(*) FILTER (WHERE es_admin_gestor = false AND es_ia_bot = false)::int AS eventos_historico_clientes,
                COUNT(*) FILTER (WHERE es_admin_gestor = true AND es_ia_bot = false)::int AS eventos_historico_admin,
                COUNT(*) FILTER (WHERE es_admin_gestor = false AND es_ia_bot = false AND created_at >= NOW() - INTERVAL '7 days')::int AS eventos_7d_clientes,
                COUNT(*) FILTER (WHERE es_admin_gestor = true AND es_ia_bot = false AND created_at >= NOW() - INTERVAL '7 days')::int AS eventos_7d_admin,
                COUNT(DISTINCT visitor_id) FILTER (WHERE es_admin_gestor = false AND es_ia_bot = false AND created_at >= NOW() - INTERVAL '7 days')::int AS visitantes_7d_clientes,
                COUNT(DISTINCT visitor_id) FILTER (WHERE es_admin_gestor = true AND es_ia_bot = false AND created_at >= NOW() - INTERVAL '7 days')::int AS visitantes_7d_admin,
                TO_CHAR(MAX(created_at) FILTER (WHERE es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS ultima_actividad_arg,
                TO_CHAR(MAX(created_at) FILTER (WHERE es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY') AS ultima_actividad_fecha,
                TO_CHAR(MAX(created_at) FILTER (WHERE es_admin_gestor = true AND es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS ultima_actividad_admin_arg,
                TO_CHAR(MAX(created_at) FILTER (WHERE es_admin_gestor = false AND es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS ultima_actividad_cliente_arg
             FROM public.nodos_tienda_eventos
             ${whereNodoOnly}`,
            paramsFechas
        ),
        db.query(
            `SELECT
                COUNT(*)::int AS eventos_totales_periodo,
                COUNT(*) FILTER (WHERE e.es_admin_gestor = false AND e.es_ia_bot = false)::int AS eventos_clientes_periodo,
                COUNT(*) FILTER (WHERE e.es_admin_gestor = true AND e.es_ia_bot = false)::int AS eventos_admin_gestor_periodo,
                COUNT(*) FILTER (WHERE e.es_ia_bot = true)::int AS hits_bots_periodo,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_ia_bot = false)::int AS visitantes_humanos_periodo,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_admin_gestor = false AND e.es_ia_bot = false)::int AS visitantes_clientes_periodo,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_admin_gestor = true AND e.es_ia_bot = false)::int AS visitantes_admin_gestor_periodo,
                TO_CHAR(MAX(e.created_at) FILTER (WHERE e.es_ia_bot = false) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS ultima_actividad_periodo_arg
             FROM public.nodos_tienda_eventos e
             ${whereBaseSql}`,
            params
        ),
        db.query(
            `SELECT
                COUNT(*)::int AS eventos_simulacion,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes_simulacion,
                COUNT(*) FILTER (WHERE e.es_admin_gestor = false)::int AS eventos_simulacion_clientes,
                COUNT(*) FILTER (WHERE e.es_admin_gestor = true)::int AS eventos_simulacion_admin,
                TO_CHAR(MAX(e.created_at) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS ultima_actividad_simulacion_arg
             FROM public.nodos_tienda_eventos e
             ${whereSimPeriodoSql}`,
            params
        ),
        db.query(
            `SELECT COUNT(*)::int AS carritos_simulacion
             FROM public.nodos_tienda_carritos_activos c
             WHERE ${simCartConds.join(' AND ')}`,
            simCartParams
        ),
        db.query(
            `SELECT
                COUNT(*)::int AS total_eventos,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'recomendacion_wa_clic')::int AS recomendacion_wa_clics,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'recomendacion_link_copiado')::int AS recomendacion_copiados,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.origen_trafico = 'Recomendación Cliente' AND e.es_ia_bot = false)::int AS visitantes_recomendados,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_ia_bot = false)::int AS visitantes_totales,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_admin_gestor = false AND e.es_ia_bot = false)::int AS visitantes_reales,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.es_admin_gestor = true AND e.es_ia_bot = false)::int AS visitantes_admin_gestor,
                COUNT(DISTINCT e.visitor_id) FILTER (
                    WHERE e.es_ia_bot = false AND COALESCE(v.total_sesiones, 1) <= 1
                )::int AS visitantes_nuevos,
                COUNT(DISTINCT e.visitor_id) FILTER (
                    WHERE e.es_ia_bot = false AND COALESCE(v.total_sesiones, 1) > 1
                )::int AS visitantes_recurrentes,
                COUNT(DISTINCT COALESCE(NULLIF(TRIM(v.telefono_normalizado), ''), e.visitor_id)) FILTER (
                    WHERE e.es_ia_bot = false
                      AND (
                          e.vecino_id IS NOT NULL OR v.vecino_id IS NOT NULL
                          OR COALESCE(v.vecino_nombre, '') <> ''
                          OR COALESCE(v.vecino_telefono, '') <> ''
                          OR COALESCE(v.telefono_normalizado, '') <> ''
                      )
                )::int AS visitantes_identificados,
                COUNT(*) FILTER (WHERE e.tipo_evento IN ('vista_tienda', 'vista_seguimiento', 'vista_mi_cuenta') AND e.es_ia_bot = false)::int AS ingresos_tienda,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'categoria_seleccionada')::int AS clics_categorias,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'busqueda_lupa')::int AS busquedas_lupa,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'vista_producto')::int AS vistas_producto,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'clic_que_contiene')::int AS clics_que_contiene,
                COUNT(*) FILTER (WHERE e.tipo_evento IN ('clic_que_contiene', 'vista_producto'))::int AS consultas_producto,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'consulta_stock_producto')::int AS consultas_stock,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'vista_mi_cuenta')::int AS vistas_mi_cuenta,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'clic_coordinar_gestor')::int AS clics_whatsapp,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.tipo_evento = 'clic_coordinar_gestor')::int AS visitantes_con_whatsapp,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'video_bienvenida_apertura')::int AS aperturas_video_bienvenida,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'video_bienvenida_play')::int AS reproducciones_video_bienvenida,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.tipo_evento IN ('video_bienvenida_apertura', 'video_bienvenida_play'))::int AS visitantes_video_bienvenida,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.tipo_evento = 'carrito_agregar')::int AS visitantes_con_carrito,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.tipo_evento = 'inicio_checkout')::int AS visitantes_checkout,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'checkout_paso')::int AS pasos_checkout,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'checkout_abandono')::int AS abandonos_checkout,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.tipo_evento = 'checkout_abandono')::int AS visitantes_abandono_checkout,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pedido_confirmado')::int AS eventos_pedido_confirmado,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pedido_cancelado')::int AS eventos_pedido_cancelado,
                COUNT(DISTINCT e.visitor_id) FILTER (
                    WHERE e.tipo_evento = 'pedido_confirmado' AND e.es_admin_gestor = false
                )::int AS compradores_unicos_reales,
                COUNT(DISTINCT e.visitor_id) FILTER (
                    WHERE e.tipo_evento = 'pedido_confirmado' AND e.es_admin_gestor = true
                )::int AS compradores_unicos_admin,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.dispositivo_modo = 'Celular' AND e.es_ia_bot = false)::int AS disp_celulares,
                COUNT(DISTINCT e.visitor_id) FILTER (WHERE e.dispositivo_modo = 'PC' AND e.es_ia_bot = false)::int AS disp_pcs,
                COUNT(*) FILTER (WHERE e.es_ia_bot = true)::int AS hits_bots
             FROM public.nodos_tienda_eventos e
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = e.visitor_id
             ${whereSql}`,
            params
        ),
        db.query(
            `SELECT
                COALESCE(NULLIF(TRIM(e.detalle), ''), 'paso') AS paso_detalle,
                COUNT(*)::int AS eventos,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes
             FROM public.nodos_tienda_eventos e
             ${whereSql ? `${whereSql} AND` : 'WHERE'} e.tipo_evento = 'checkout_paso'
             GROUP BY 1
             ORDER BY eventos DESC, visitantes DESC
             LIMIT 12`,
            params
        ),
        db.query(
            `SELECT
                COALESCE(e.origen_trafico, 'Directo') AS origen,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes,
                COUNT(*)::int AS eventos,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pedido_confirmado')::int AS pedidos
             FROM public.nodos_tienda_eventos e
             ${whereSql}
             GROUP BY 1
             ORDER BY visitantes DESC, eventos DESC`,
            params
        ),
        db.query(
            `SELECT
                nm.id AS nodo_id,
                nm.slug AS nodo_slug,
                nm.nombre_marca,
                nm.color_primario,
                COALESCE(nm.modo_prueba, false) AS modo_prueba,
                COUNT(DISTINCT COALESCE(NULLIF(TRIM(v_pn.telefono_normalizado), ''), e.visitor_id)) FILTER (WHERE e.es_ia_bot = false)::int AS visitantes,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'carrito_agregar')::int AS agregados_carrito,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pedido_confirmado')::int AS pedidos,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'consulta_stock_producto')::int AS consultas_stock,
                COUNT(*) FILTER (WHERE COALESCE(e.es_simulacion, false) = true)::int AS eventos_simulacion
             FROM public.nodos_tienda_eventos e
             JOIN public.nodos_maestro nm ON nm.id = e.nodo_id
             LEFT JOIN public.nodos_tienda_visitantes v_pn ON v_pn.visitor_id = e.visitor_id
             ${whereSql}
             GROUP BY nm.id, nm.slug, nm.nombre_marca, nm.color_primario, nm.modo_prueba
             ORDER BY visitantes DESC, pedidos DESC`,
            params
        ),
        db.query(
            `SELECT
                e.categoria_nombre AS categoria,
                COUNT(*)::int AS clics,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes
             FROM public.nodos_tienda_eventos e
             ${whereSql ? `${whereSql} AND` : 'WHERE'} e.tipo_evento = 'categoria_seleccionada'
               AND COALESCE(e.categoria_nombre, '') <> ''
               AND UPPER(e.categoria_nombre) <> 'TODAS'
             GROUP BY e.categoria_nombre
             ORDER BY clics DESC, visitantes DESC
             LIMIT 12`,
            params
        ),
        db.query(
            `SELECT
                LOWER(TRIM(e.termino_busqueda)) AS termino,
                COUNT(*)::int AS cantidad,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes,
                MAX(e.created_at) AS ultima_vez
             FROM public.nodos_tienda_eventos e
             ${whereSql ? `${whereSql} AND` : 'WHERE'} e.tipo_evento = 'busqueda_lupa'
               AND LENGTH(TRIM(COALESCE(e.termino_busqueda, ''))) >= 2
             GROUP BY 1
             ORDER BY cantidad DESC, ultima_vez DESC
             LIMIT 15`,
            params
        ),
        db.query(
            `SELECT
                COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo, '') AS sku_nodo,
                MAX(
                    CASE
                        WHEN COALESCE(e.sku_nodo, '') <> '' THEN
                            '[' || COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo) || '] ' ||
                            COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico, e.producto_nombre, e.sku_nodo)
                        ELSE COALESCE(e.producto_nombre, 'Producto')
                    END
                ) AS producto_nombre,
                COUNT(*) FILTER (WHERE e.tipo_evento IN ('clic_que_contiene', 'vista_producto'))::int AS vistas_detalle,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'carrito_agregar')::int AS veces_agregado,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes
             FROM public.nodos_tienda_eventos e
             LEFT JOIN public.nodos_articulos_catalogo nac ON UPPER(nac.sku_nodo) = UPPER(COALESCE(e.sku_nodo, ''))
             LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(COALESCE(nac.sku_nodo, e.sku_nodo, ''))
             ${whereSql ? `${whereSql} AND` : 'WHERE'} e.tipo_evento IN ('clic_que_contiene', 'vista_producto', 'carrito_agregar')
               AND COALESCE(e.producto_nombre, e.sku_nodo, '') <> ''
             GROUP BY COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo, '')
             ORDER BY veces_agregado DESC, vistas_detalle DESC
             LIMIT 15`,
            params
        ),
        db.query(
            `SELECT
                e.id,
                e.created_at,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY') AS fecha_arg,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha_iso,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') AS hora_hm,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI:SS') AS hora_arg,
                e.nodo_id,
                e.nodo_slug,
                nm.nombre_marca AS nodo_nombre,
                nm.color_primario AS nodo_color,
                e.visitor_id,
                e.session_id,
                e.tipo_evento,
                e.es_admin_gestor,
                COALESCE(e.es_simulacion, false) AS es_simulacion,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                COALESCE(NULLIF(e.rol_trafico, ''), CASE WHEN e.es_ia_bot THEN 'BOT' WHEN e.es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END) AS rol_trafico,
                e.es_ia_bot,
                e.origen_trafico,
                e.utm_source,
                e.utm_medium,
                e.utm_campaign,
                e.dispositivo_modo,
                e.sistema_operativo,
                e.categoria_nombre,
                e.termino_busqueda,
                e.oferta_id,
                COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo) AS sku_nodo,
                CASE
                    WHEN COALESCE(e.sku_nodo, '') <> '' THEN
                        '[' || COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo) || '] ' ||
                        COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico, e.producto_nombre, e.sku_nodo)
                    ELSE e.producto_nombre
                END AS producto_nombre,
                e.cantidad,
                e.carrito_unidades,
                e.carrito_subtotal,
                e.carrito_snapshot,
                e.pedido_id,
                e.codigo_pedido,
                e.detalle,
                e.ip_origen,
                COALESCE(nv.id, v.vecino_id) AS vecino_id_resuelto,
                COALESCE(nv.nombre_completo, v.vecino_nombre) AS vecino_nombre_resuelto,
                COALESCE(nv.telefono_whatsapp, v.vecino_telefono) AS vecino_telefono_resuelto,
                COALESCE(nv.telefono_normalizado, v.telefono_normalizado) AS telefono_normalizado_resuelto,
                v.identificado_via,
                v.etiqueta_dispositivo,
                COALESCE(NULLIF(v.rol_trafico, ''), CASE WHEN v.es_admin_gestor THEN 'NODO_GESTOR' ELSE 'CLIENTE' END) AS visitante_rol_trafico,
                v.es_admin_gestor AS visitante_es_admin_gestor,
                COALESCE(cart_n.es_admin_gestor, v.es_admin_gestor) AS carrito_es_admin_gestor,
                cart_n.nodo_id AS carrito_actual_nodo_id,
                COALESCE(v.total_sesiones, 1)::int AS total_sesiones_visitante,
                COALESCE(v.total_pedidos_confirmados, 0)::int AS total_pedidos_visitante,
                COALESCE(cart_n.unidades, 0)::int AS carrito_actual_unidades,
                COALESCE(cart_n.subtotal, 0)::numeric(14,2) AS carrito_actual_subtotal,
                cart_n.items_json AS carrito_actual_json,
                cart_n.actualizado_at AS carrito_actualizado_at,
                cart_n.ultimo_paso_checkout AS carrito_ultimo_paso
             FROM public.nodos_tienda_eventos e
             JOIN public.nodos_maestro nm ON nm.id = e.nodo_id
             LEFT JOIN public.nodos_articulos_catalogo nac ON UPPER(nac.sku_nodo) = UPPER(COALESCE(e.sku_nodo, ''))
             LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(COALESCE(nac.sku_nodo, e.sku_nodo, ''))
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = e.visitor_id
             LEFT JOIN public.nodos_tienda_carritos_activos cart_n
               ON cart_n.visitor_id = e.visitor_id
              AND cart_n.nodo_id = e.nodo_id
              AND cart_n.estado IN ('EN_TIENDA', 'ABANDONADO')
              AND cart_n.unidades > 0
             LEFT JOIN public.nodos_vecinos nv ON nv.id = COALESCE(e.vecino_id, v.vecino_id)
             ${whereSql}
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT $${paramsEventos.length}::int`,
            paramsEventos
        )
    ]);

    // Consultar Carritos en Curso / Abandonados por (visitor_id, nodo_id) desde nodos_tienda_carritos_activos
    const cartParams = [];
    const cartBaseConds = [`c.estado IN ('EN_TIENDA', 'ABANDONADO')`, `c.unidades > 0`];
    if (!incluirSimulacionRadar) {
        cartBaseConds.push(`COALESCE(c.es_simulacion, false) = false`);
    }
    if (filtroNodoId) {
        cartParams.push(filtroNodoId);
        cartBaseConds.push(`c.nodo_id = $${cartParams.length}::int`);
    }
    const cartConds = [...cartBaseConds];
    if (aud === 'admin_gestor') {
        cartConds.push(`c.es_admin_gestor = true`);
    } else if (aud !== 'todos') {
        cartConds.push(`c.es_admin_gestor = false`);
    }

    const pulsoConds = [
        `e.created_at >= NOW() - INTERVAL '60 minutes'`,
        `e.es_ia_bot = false`
    ];
    const pulsoParams = [];
    if (!incluirSimulacionRadar) {
        pulsoConds.push(`COALESCE(e.es_simulacion, false) = false`);
    }
    if (aud === 'admin_gestor') {
        pulsoConds.push(`e.es_admin_gestor = true`);
    } else if (aud !== 'todos') {
        pulsoConds.push(`e.es_admin_gestor = false`);
    }
    if (filtroNodoId) {
        pulsoParams.push(filtroNodoId);
        pulsoConds.push(`e.nodo_id = $1::int`);
    }
    const wherePulsoSql = `WHERE ${pulsoConds.join(' AND ')}`;

    const [carritosAbiertosRes, carritosResumenRes, pulsoResumenRes, pulsoEntornosRes, pulsoErroresRes, authSinPedidoRes, telsInternosRadar] = await Promise.all([
        db.query(
            `SELECT
                c.visitor_id,
                c.nodo_id,
                nm.slug AS nodo_slug,
                nm.nombre_marca AS nodo_nombre,
                nm.color_primario AS nodo_color,
                COALESCE(nv.id, c.vecino_id, v.vecino_id, ch.vecino_id) AS vecino_id,
                COALESCE(nv.nombre_completo, NULLIF(TRIM(c.vecino_nombre), ''), NULLIF(TRIM(v.vecino_nombre), ''), NULLIF(TRIM(ch.nombre_sugerido), '')) AS vecino_nombre,
                COALESCE(nv.telefono_whatsapp, NULLIF(TRIM(c.vecino_telefono), ''), NULLIF(TRIM(v.vecino_telefono), ''), NULLIF(TRIM(ch.telefono_normalizado), '')) AS vecino_telefono,
                COALESCE(nv.telefono_normalizado, NULLIF(TRIM(c.telefono_normalizado), ''), NULLIF(TRIM(v.telefono_normalizado), ''), NULLIF(TRIM(ch.telefono_normalizado), '')) AS telefono_normalizado,
                v.identificado_via,
                c.rol_trafico,
                c.es_admin_gestor,
                COALESCE(c.es_simulacion, false) AS es_simulacion,
                v.etiqueta_dispositivo,
                COALESCE(c.dispositivo_modo, v.dispositivo_modo, 'Celular') AS dispositivo_modo,
                COALESCE(c.sistema_operativo, v.sistema_operativo, 'Otro') AS sistema_operativo,
                COALESCE(c.origen_trafico, v.ultimo_origen_trafico, 'Directo') AS ultimo_origen_trafico,
                c.unidades AS carrito_actual_unidades,
                c.subtotal AS carrito_actual_subtotal,
                c.items_json AS carrito_actual_json,
                c.ultimo_paso_checkout,
                c.abierto_at,
                c.actualizado_at AS carrito_actualizado_at,
                TO_CHAR(c.actualizado_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS actualizado_art,
                EXTRACT(EPOCH FROM (NOW() - c.actualizado_at))::int AS segundos_inactivo
             FROM public.nodos_tienda_carritos_activos c
             JOIN public.nodos_maestro nm ON nm.id = c.nodo_id
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = c.visitor_id
             LEFT JOIN LATERAL (
                 SELECT ch1.nombre_sugerido, ch1.telefono_normalizado, ch1.vecino_id
                 FROM public.nodos_auth_challenges ch1
                 WHERE ch1.nodo_id = c.nodo_id
                   AND ch1.visitor_id = c.visitor_id
                   AND (ch1.telefono_normalizado IS NOT NULL OR ch1.nombre_sugerido IS NOT NULL)
                 ORDER BY (ch1.estado IN ('VERIFICADO', 'CONSUMIDO')) DESC, ch1.id DESC
                 LIMIT 1
             ) ch ON c.visitor_id IS NOT NULL
             LEFT JOIN public.nodos_vecinos nv ON nv.id = COALESCE(c.vecino_id, v.vecino_id, ch.vecino_id)
             WHERE ${cartConds.join(' AND ')}
             ORDER BY c.actualizado_at DESC
             LIMIT 60`,
            cartParams
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (WHERE c.es_admin_gestor = false)::int AS carritos_clientes,
                COUNT(*) FILTER (WHERE c.es_admin_gestor = true)::int AS carritos_admin
             FROM public.nodos_tienda_carritos_activos c
             WHERE ${cartBaseConds.join(' AND ')}`,
            cartParams
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (WHERE e.tipo_evento IN ('vista_tienda', 'vista_seguimiento', 'vista_mi_cuenta'))::int AS visitas_60m,
                COUNT(DISTINCT e.visitor_id)::int AS visitantes_activos_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'inicio_checkout')::int AS checkouts_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pedido_confirmado')::int AS pedidos_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento IN ('js_error', 'api_error', 'checkout_error', 'auth_intento_fallido'))::int AS errores_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'mapa_como_llegar_clic')::int AS clics_como_llegar_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pwa_install_clic')::int AS pwa_clics_60m,
                COUNT(*) FILTER (WHERE e.tipo_evento = 'pwa_instalada')::int AS pwa_instaladas_60m
             FROM public.nodos_tienda_eventos e
             ${wherePulsoSql}`,
            pulsoParams
        ),
        db.query(
            `SELECT COALESCE(NULLIF(TRIM(e.entorno_navegador), ''), 'Otro') AS entorno,
                    COUNT(DISTINCT e.visitor_id)::int AS visitantes,
                    COUNT(*)::int AS eventos
             FROM public.nodos_tienda_eventos e
             ${wherePulsoSql}
             GROUP BY 1
             ORDER BY visitantes DESC, eventos DESC`,
            pulsoParams
        ),
        db.query(
            `SELECT e.id,
                    TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI:SS') AS ts_ar,
                    e.nodo_slug,
                    e.tipo_evento,
                    COALESCE(NULLIF(TRIM(e.entorno_navegador), ''), 'Otro') AS entorno_navegador,
                    e.detalle
             FROM public.nodos_tienda_eventos e
             ${wherePulsoSql}
               AND e.tipo_evento IN ('js_error', 'api_error', 'checkout_error', 'auth_intento_fallido')
             ORDER BY e.id DESC
             LIMIT 15`,
            pulsoParams
        ),
        db.query(
            `SELECT DISTINCT ON (ch.nodo_id, COALESCE(NULLIF(TRIM(ch.telefono_normalizado), ''), NULLIF(TRIM(ch.visitor_id), ''), ch.id::text))
                ch.id AS challenge_id,
                ch.visitor_id,
                ch.nodo_id,
                nm.slug AS nodo_slug,
                nm.nombre_marca AS nodo_nombre,
                nm.color_primario AS nodo_color,
                COALESCE(nv.id, ch.vecino_id) AS vecino_id,
                COALESCE(nv.nombre_completo, NULLIF(TRIM(ch.nombre_sugerido), '')) AS vecino_nombre,
                COALESCE(nv.telefono_whatsapp, NULLIF(TRIM(ch.telefono_normalizado), '')) AS vecino_telefono,
                COALESCE(nv.telefono_normalizado, NULLIF(TRIM(ch.telefono_normalizado), '')) AS telefono_normalizado,
                COALESCE(ch.es_simulacion, false) AS es_simulacion,
                ch.items_carrito_json,
                ch.estado,
                ch.verificado_at,
                ch.created_at,
                COALESCE(v.es_admin_gestor, false) AS vis_es_admin,
                v.rol_trafico AS vis_rol_trafico,
                v.etiqueta_dispositivo AS vis_etiqueta,
                TO_CHAR(COALESCE(ch.verificado_at, ch.created_at) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI') AS actualizado_art,
                EXTRACT(EPOCH FROM (NOW() - COALESCE(ch.verificado_at, ch.created_at)))::int AS segundos_inactivo
             FROM public.nodos_auth_challenges ch
             JOIN public.nodos_maestro nm ON nm.id = ch.nodo_id
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = ch.visitor_id
             LEFT JOIN public.nodos_vecinos nv
               ON nv.nodo_id = ch.nodo_id
              AND (nv.id = ch.vecino_id OR (ch.telefono_normalizado IS NOT NULL AND nv.telefono_normalizado = ch.telefono_normalizado))
             WHERE ch.created_at >= NOW() - INTERVAL '14 days'
               AND ch.tipo IN ('WABA_CLICK_TO_VERIFY', 'WABA_OUTBOUND_OTP', 'EMAIL_OTP')
               AND (NULLIF(TRIM(ch.telefono_normalizado), '') IS NOT NULL OR NULLIF(TRIM(ch.nombre_sugerido), '') IS NOT NULL)
               AND ($1::int IS NULL OR ch.nodo_id = $1::int)
               AND ($2::boolean = true OR COALESCE(ch.es_simulacion, false) = false)
               AND NOT EXISTS (
                   SELECT 1 FROM public.nodos_tienda_carritos_activos ca
                   WHERE ca.nodo_id = ch.nodo_id
                     AND ca.estado IN ('EN_TIENDA', 'ABANDONADO')
                     AND ca.unidades > 0
                     AND (
                         (ch.visitor_id IS NOT NULL AND ca.visitor_id = ch.visitor_id)
                         OR (NULLIF(TRIM(ch.telefono_normalizado), '') IS NOT NULL
                             AND RIGHT(REGEXP_REPLACE(COALESCE(ca.telefono_normalizado, ''), '[^0-9]', '', 'g'), 10) = RIGHT(REGEXP_REPLACE(ch.telefono_normalizado, '[^0-9]', '', 'g'), 10))
                     )
               )
               AND NOT EXISTS (
                   SELECT 1 FROM public.nodos_pedidos_vecinos npv
                   WHERE npv.nodo_id = ch.nodo_id
                     AND COALESCE(npv.estado_operativo, '') NOT ILIKE '%ANULAD%'
                     AND (
                         (ch.vecino_id IS NOT NULL AND npv.vecino_id = ch.vecino_id)
                         OR (NULLIF(TRIM(ch.telefono_normalizado), '') IS NOT NULL
                             AND RIGHT(REGEXP_REPLACE(COALESCE(npv.vecino_telefono, ''), '[^0-9]', '', 'g'), 10) = RIGHT(REGEXP_REPLACE(ch.telefono_normalizado, '[^0-9]', '', 'g'), 10))
                     )
                     AND npv.created_at >= ch.created_at - INTERVAL '2 hours'
               )
             ORDER BY ch.nodo_id,
                      COALESCE(NULLIF(TRIM(ch.telefono_normalizado), ''), NULLIF(TRIM(ch.visitor_id), ''), ch.id::text),
                      (ch.verificado_at IS NOT NULL) DESC,
                      ch.id DESC
             LIMIT 30`,
            [filtroNodoId || null, Boolean(incluirSimulacionRadar)]
        ),
        obtenerTelefonosInternosPrueba()
    ]);

    const catalogoSkuOficialRes = await db.query(
        `SELECT UPPER(nac.sku_nodo) AS sku_upper,
                COALESCE(ba.articulo_id, nac.sku_nodo) AS sku_oficial,
                COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico) AS nombre_oficial
         FROM public.nodos_articulos_catalogo nac
         LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(nac.sku_nodo)`
    );
    const mapaSkuOficial = new Map(
        catalogoSkuOficialRes.rows.map(r => [r.sku_upper, { sku: r.sku_oficial, nombre: r.nombre_oficial }])
    );
    const normalizarItemsCarritoLamda = (arr) => {
        if (!Array.isArray(arr)) return [];
        return arr.map(it => {
            const rawSku = String(it.sku || it.sku_nodo || '').trim();
            const match = rawSku ? mapaSkuOficial.get(rawSku.toUpperCase()) : null;
            if (!match) return it;
            return {
                ...it,
                sku: match.sku,
                nombre: `[${match.sku}] ${match.nombre}`
            };
        });
    };

    const carritosSinCerrar = carritosAbiertosRes.rows.map((c) => {
        const minInactivo = Math.max(0, Math.round(Number(c.segundos_inactivo || 0) / 60));
        const actualizadoArt = c.actualizado_art || formatearFechaHoraArt(c.carrito_actualizado_at);
        const identPorDatos = Boolean(c.vecino_id || c.vecino_nombre || c.vecino_telefono || c.telefono_normalizado);
        return {
            visitor_id: c.visitor_id,
            alias_corto: '#' + String(c.visitor_id || '').slice(-4).toUpperCase(),
            nodo_id: c.nodo_id ? Number(c.nodo_id) : null,
            nodo_slug: c.nodo_slug || '',
            nodo_nombre: c.nodo_nombre || 'Nodo',
            nodo_color: c.nodo_color || '#16a34a',
            identificado: identPorDatos,
            vecino_id: c.vecino_id ? Number(c.vecino_id) : null,
            vecino_nombre: c.vecino_nombre || null,
            vecino_telefono: c.vecino_telefono || c.telefono_normalizado || null,
            telefono_normalizado: c.telefono_normalizado || null,
            rol_trafico: c.rol_trafico || (c.es_admin_gestor ? 'NODO_GESTOR' : 'CLIENTE'),
            es_admin_gestor: Boolean(c.es_admin_gestor),
            es_simulacion: Boolean(c.es_simulacion),
            etiqueta_dispositivo: c.es_admin_gestor ? (c.etiqueta_dispositivo || null) : null,
            dispositivo_modo: c.dispositivo_modo || 'Celular',
            sistema_operativo: c.sistema_operativo || 'Otro',
            origen_trafico: c.ultimo_origen_trafico || 'Directo',
            unidades: Number(c.carrito_actual_unidades || 0),
            subtotal: Number(c.carrito_actual_subtotal || 0),
            items: normalizarItemsCarritoLamda(c.carrito_actual_json),
            ultimo_paso_checkout: c.ultimo_paso_checkout || null,
            actualizado_at: c.carrito_actualizado_at,
            actualizado_art: actualizadoArt,
            antiguedad_label: formatearAntiguedadLegible(c.segundos_inactivo || 0),
            minutos_inactivo: minInactivo,
            estado_carrito: minInactivo >= 10 ? 'ABANDONADO' : 'EN_TIENDA_AHORA'
        };
    });

    // Incorporar validaciones WABA/OTP recientes sin pedido ni carrito capturado (ej. bloqueadores de /telemetria)
    const vistosVisSet = new Set(carritosSinCerrar.map(c => String(c.visitor_id || '').trim()).filter(Boolean));
    const vistosTelSet = new Set(carritosSinCerrar.map(c => normalizarTelefonoSimple(c.telefono_normalizado || c.vecino_telefono)).filter(Boolean));
    const listaTelsInternos = Array.isArray(telsInternosRadar) ? telsInternosRadar : [];
    let orphansClientesCount = 0;
    let orphansAdminCount = 0;
    for (const ch of (authSinPedidoRes?.rows || [])) {
        const telCh = normalizarTelefonoSimple(ch.telefono_normalizado || ch.vecino_telefono || '');
        const visCh = String(ch.visitor_id || '').trim();
        if (visCh && vistosVisSet.has(visCh)) continue;
        if (telCh && vistosTelSet.has(telCh)) continue;
        const esTelInterno = Boolean(telCh && listaTelsInternos.some(t => telefonosCoinciden(t.telefono_normalizado, telCh)));
        const esAdminCh = Boolean(ch.vis_es_admin) || esTelInterno;
        if (visCh) vistosVisSet.add(visCh);
        if (telCh) vistosTelSet.add(telCh);
        if (esAdminCh) orphansAdminCount++;
        else orphansClientesCount++;

        if (aud === 'clientes' && esAdminCh) continue;
        if (aud === 'admin_gestor' && !esAdminCh) continue;

        const rawItemsCh = Array.isArray(ch.items_carrito_json) ? ch.items_carrito_json : [];
        const itemsCh = normalizarItemsCarritoLamda(rawItemsCh);
        const unidadesCh = itemsCh.reduce((acc, it) => acc + Number(it.cantidad || 1), 0);
        const subtotalCh = itemsCh.reduce((acc, it) => acc + Number(it.subtotal || 0), 0);
        const minInactCh = Math.max(0, Math.round(Number(ch.segundos_inactivo || 0) / 60));
        const vidOut = visCh || `ch_orphan_${ch.challenge_id}`;

        carritosSinCerrar.push({
            visitor_id: vidOut,
            alias_corto: '#' + String(vidOut).slice(-4).toUpperCase(),
            nodo_id: ch.nodo_id ? Number(ch.nodo_id) : null,
            nodo_slug: ch.nodo_slug || '',
            nodo_nombre: ch.nodo_nombre || 'Nodo',
            nodo_color: ch.nodo_color || '#16a34a',
            identificado: Boolean(ch.vecino_id || ch.vecino_nombre || ch.vecino_telefono || ch.telefono_normalizado),
            vecino_id: ch.vecino_id ? Number(ch.vecino_id) : null,
            vecino_nombre: ch.vecino_nombre || null,
            vecino_telefono: ch.vecino_telefono || ch.telefono_normalizado || null,
            telefono_normalizado: ch.telefono_normalizado || null,
            rol_trafico: esAdminCh ? (ch.vis_rol_trafico || 'LAMDA_SUPERADMIN') : 'CLIENTE',
            es_admin_gestor: esAdminCh,
            es_simulacion: Boolean(ch.es_simulacion),
            etiqueta_dispositivo: esAdminCh ? (ch.vis_etiqueta || 'Interno (teléfono marcado)') : null,
            dispositivo_modo: 'Celular',
            sistema_operativo: 'Otro',
            origen_trafico: 'WhatsApp Auth',
            unidades: unidadesCh,
            subtotal: Number(subtotalCh.toFixed(2)),
            items: itemsCh,
            ultimo_paso_checkout: ch.verificado_at ? '✅ Validó WhatsApp sin cerrar pedido' : 'Intentó validar WhatsApp',
            actualizado_at: ch.verificado_at || ch.created_at,
            actualizado_art: ch.actualizado_art || formatearFechaHoraArt(ch.verificado_at || ch.created_at),
            antiguedad_label: formatearAntiguedadLegible(ch.segundos_inactivo || 0),
            minutos_inactivo: minInactCh,
            estado_carrito: 'VALIDACION_SIN_PEDIDO',
            es_intento_validacion_sin_carrito: true
        });
    }
    carritosSinCerrar.sort((a, b) => new Date(b.actualizado_at || 0).getTime() - new Date(a.actualizado_at || 0).getTime());

    // Agrupar eventos unificando sesiones del mismo telefono_normalizado + nodo_id + fecha + rol (+ sim/real)
    const gruposMap = new Map();
    const consultasStockEventos = [];
    for (const ev of eventosRes.rows) {
        const rolKey = ev.es_admin_gestor ? 'adm' : 'cli';
        const simKey = ev.es_simulacion ? 'sim' : 'real';
        const telClave = (ev.telefono_normalizado_resuelto || '').trim();
        const identidadClave = telClave ? `tel:${telClave}` : `vis:${ev.visitor_id}`;
        const key = `${identidadClave}::${ev.nodo_id}::${ev.fecha_iso || ev.fecha_arg}::${rolKey}::${simKey}`;
        const identResuelta = Boolean(
            ev.vecino_id_resuelto || ev.vecino_nombre_resuelto || ev.vecino_telefono_resuelto || ev.telefono_normalizado_resuelto
        );

        if (!gruposMap.has(key)) {
            const alias = '#' + String(ev.visitor_id || '').slice(-4).toUpperCase();
            const carritoPerteneceAGrupo =
                Number(ev.carrito_actual_nodo_id) === Number(ev.nodo_id) &&
                Boolean(ev.carrito_es_admin_gestor) === Boolean(ev.es_admin_gestor);
            gruposMap.set(key, {
                grupo_key: key,
                visitor_id: ev.visitor_id,
                visitor_ids: [ev.visitor_id],
                alias_visitante: alias,
                fecha_arg: ev.fecha_arg,
                fecha_iso: ev.fecha_iso || null,
                primera_hora: ev.hora_arg,
                ultima_hora: ev.hora_arg,
                primera_hora_hm: ev.hora_hm || String(ev.hora_arg || '').slice(0, 5),
                ultima_hora_hm: ev.hora_hm || String(ev.hora_arg || '').slice(0, 5),
                ultimo_timestamp: ev.created_at,
                ultimo_timestamp_art: formatearFechaHoraArt(ev.created_at),
                nodo_id: Number(ev.nodo_id),
                nodo_slug: ev.nodo_slug,
                nodo_nombre: ev.nodo_nombre,
                nodo_color: ev.nodo_color || '#16a34a',
                es_simulacion: Boolean(ev.es_simulacion),
                identificado: identResuelta,
                vecino_id: ev.vecino_id_resuelto ? Number(ev.vecino_id_resuelto) : null,
                vecino_nombre: ev.vecino_nombre_resuelto || null,
                vecino_telefono: ev.vecino_telefono_resuelto || ev.telefono_normalizado_resuelto || null,
                telefono_normalizado: ev.telefono_normalizado_resuelto || null,
                identificado_via: ev.identificado_via || null,
                rol_trafico: ev.rol_trafico || ev.visitante_rol_trafico || (ev.es_admin_gestor ? 'NODO_GESTOR' : 'CLIENTE'),
                es_admin_gestor: Boolean(ev.es_admin_gestor),
                es_ia_bot: Boolean(ev.es_ia_bot),
                etiqueta_dispositivo: ev.es_admin_gestor ? (ev.etiqueta_dispositivo || null) : null,
                es_recurrente: Number(ev.total_sesiones_visitante || 1) > 1,
                total_sesiones_historicas: Number(ev.total_sesiones_visitante || 1),
                dispositivo_modo: ev.dispositivo_modo || 'Celular',
                sistema_operativo: ev.sistema_operativo || 'Otro',
                origen_trafico: ev.origen_trafico || 'Directo',
                ip_origen: ev.ip_origen || '',
                compro_en_visita: false,
                codigos_pedido: [],
                cancelo_en_visita: false,
                codigos_cancelados: [],
                iniciaron_checkout: false,
                abandono_checkout: false,
                pasos_checkout: [],
                clics_whatsapp: 0,
                vio_video_bienvenida: false,
                categorias_vistas: [],
                busquedas: [],
                productos_interes: [],
                consultas_stock: [],
                carrito_actual_unidades: carritoPerteneceAGrupo ? Number(ev.carrito_actual_unidades || 0) : 0,
                carrito_actual_subtotal: carritoPerteneceAGrupo ? Number(ev.carrito_actual_subtotal || 0) : 0,
                carrito_actual_items: carritoPerteneceAGrupo ? normalizarItemsCarritoLamda(ev.carrito_actual_json) : [],
                carrito_actual_nodo_id: carritoPerteneceAGrupo ? Number(ev.nodo_id) : null,
                eventos: []
            });
        }

        const g = gruposMap.get(key);
        if (ev.visitor_id && !g.visitor_ids.includes(ev.visitor_id)) {
            g.visitor_ids.push(ev.visitor_id);
        }
        if (Number(ev.carrito_actual_unidades || 0) > g.carrito_actual_unidades &&
            Number(ev.carrito_actual_nodo_id) === Number(ev.nodo_id)) {
            g.carrito_actual_unidades = Number(ev.carrito_actual_unidades || 0);
            g.carrito_actual_subtotal = Number(ev.carrito_actual_subtotal || 0);
            g.carrito_actual_items = normalizarItemsCarritoLamda(ev.carrito_actual_json);
        }
        // Como vienen ordenados DESC, cada iteración más antigua actualiza primera_hora
        g.primera_hora = ev.hora_arg;
        g.primera_hora_hm = ev.hora_hm || String(ev.hora_arg || '').slice(0, 5);
        if (!g.identificado_via && ev.identificado_via) {
            g.identificado_via = ev.identificado_via;
        }
        if (!g.identificado && identResuelta) {
            g.identificado = true;
            g.vecino_id = ev.vecino_id_resuelto ? Number(ev.vecino_id_resuelto) : null;
            g.vecino_nombre = ev.vecino_nombre_resuelto || null;
            g.vecino_telefono = ev.vecino_telefono_resuelto || ev.telefono_normalizado_resuelto || null;
            g.telefono_normalizado = ev.telefono_normalizado_resuelto || null;
        }
        if (ev.origen_trafico && ev.origen_trafico !== 'Directo' && g.origen_trafico === 'Directo') {
            g.origen_trafico = ev.origen_trafico;
        }
        if (ev.tipo_evento === 'pedido_confirmado') {
            g.compro_en_visita = true;
            if (ev.codigo_pedido && !g.codigos_pedido.includes(ev.codigo_pedido)) {
                g.codigos_pedido.push(ev.codigo_pedido);
            }
        }
        if (ev.tipo_evento === 'pedido_cancelado') {
            g.cancelo_en_visita = true;
            if (ev.codigo_pedido && !g.codigos_cancelados.includes(ev.codigo_pedido)) {
                g.codigos_cancelados.push(ev.codigo_pedido);
            }
        }
        if (ev.tipo_evento === 'inicio_checkout') {
            g.iniciaron_checkout = true;
        }
        if (ev.tipo_evento === 'checkout_paso' && ev.detalle) {
            if (!g.pasos_checkout.includes(ev.detalle)) {
                g.pasos_checkout.push(ev.detalle);
            }
        }
        if (ev.tipo_evento === 'checkout_abandono') {
            g.abandono_checkout = true;
        }
        if (ev.tipo_evento === 'clic_coordinar_gestor') {
            g.clics_whatsapp += 1;
        }
        if (ev.tipo_evento === 'video_bienvenida_apertura' || ev.tipo_evento === 'video_bienvenida_play') {
            g.vio_video_bienvenida = true;
        }
        if (ev.tipo_evento === 'categoria_seleccionada' && ev.categoria_nombre && ev.categoria_nombre !== 'TODAS') {
            if (!g.categorias_vistas.includes(ev.categoria_nombre)) {
                g.categorias_vistas.push(ev.categoria_nombre);
            }
        }
        if (ev.tipo_evento === 'busqueda_lupa' && ev.termino_busqueda) {
            if (!g.busquedas.includes(ev.termino_busqueda)) {
                g.busquedas.push(ev.termino_busqueda);
            }
        }
        if (['clic_que_contiene', 'vista_producto', 'carrito_agregar'].includes(ev.tipo_evento) && ev.producto_nombre) {
            if (!g.productos_interes.includes(ev.producto_nombre)) {
                g.productos_interes.push(ev.producto_nombre);
            }
        }
        if (ev.tipo_evento === 'consulta_stock_producto') {
            const solicitoAviso = String(ev.detalle || '').toUpperCase().includes('SOLICITO_AVISO');
            g.consultas_stock.push({
                sku: ev.sku_nodo || '',
                producto_nombre: ev.producto_nombre || ev.sku_nodo || 'Producto',
                hora: ev.hora_hm || String(ev.hora_arg || '').slice(0, 5),
                solicito_aviso: solicitoAviso
            });
            consultasStockEventos.push({
                id: Number(ev.id),
                visitor_id: ev.visitor_id,
                alias_corto: '#' + String(ev.visitor_id || '').slice(-4).toUpperCase(),
                nodo_id: Number(ev.nodo_id),
                nodo_slug: ev.nodo_slug,
                nodo_nombre: ev.nodo_nombre,
                sku_nodo: ev.sku_nodo || '',
                producto_nombre: ev.producto_nombre || ev.sku_nodo || 'Producto',
                identificado: identResuelta,
                vecino_nombre: ev.vecino_nombre_resuelto || null,
                vecino_telefono: ev.vecino_telefono_resuelto || ev.telefono_normalizado_resuelto || null,
                solicito_aviso: solicitoAviso,
                detalle: ev.detalle || '',
                fecha_hora_art: `${ev.fecha_arg} ${ev.hora_hm || String(ev.hora_arg || '').slice(0, 5)}`,
                es_admin_gestor: Boolean(ev.es_admin_gestor)
            });
        }

        g.eventos.push({
            id: Number(ev.id),
            hora: ev.hora_arg,
            hora_hm: ev.hora_hm || String(ev.hora_arg || '').slice(0, 5),
            fecha_arg: ev.fecha_arg,
            tipo_evento: ev.tipo_evento,
            categoria_nombre: ev.categoria_nombre,
            termino_busqueda: ev.termino_busqueda,
            sku_nodo: ev.sku_nodo,
            producto_nombre: ev.producto_nombre,
            cantidad: ev.cantidad,
            carrito_unidades: Number(ev.carrito_unidades || 0),
            carrito_subtotal: Number(ev.carrito_subtotal || 0),
            codigo_pedido: ev.codigo_pedido,
            origen_trafico: ev.origen_trafico,
            es_simulacion: Boolean(ev.es_simulacion),
            detalle: ev.detalle
        });
    }

    const k = kpisRes.rows[0] || {};
    const ra = resumenAudienciasRes.rows[0] || {};
    const sp = simPeriodoRes.rows[0] || {};
    const sc = simCartsRes.rows[0] || {};
    const cg = contextoGlobalRes.rows[0] || {};
    const cr = carritosResumenRes.rows[0] || {};

    const visitantesRealesPeriodo = Number(ra.visitantes_clientes_periodo || 0);
    const visitantesAdminPeriodo = Number(ra.visitantes_admin_gestor_periodo || 0);
    const hitsBotsPeriodo = Number(ra.hits_bots_periodo || 0);

    const baseVisitantesConversion = aud === 'admin_gestor'
        ? Number(k.visitantes_admin_gestor || 0)
        : Number(k.visitantes_reales || 0);
    const pedidosParaConversion = aud === 'admin_gestor'
        ? Number(k.compradores_unicos_admin || 0)
        : Number(k.compradores_unicos_reales || 0);
    const tasaConversionPct = baseVisitantesConversion > 0
        ? Number(((pedidosParaConversion / baseVisitantesConversion) * 100).toFixed(1))
        : 0;

    const totalMontoCarritosSinCerrar = carritosSinCerrar.reduce((acc, c) => acc + Number(c.subtotal || 0), 0);
    const cantAbandonados = carritosSinCerrar.filter((c) => c.estado_carrito === 'ABANDONADO').length;
    const carritosPorNodoMap = new Map();
    for (const c of carritosSinCerrar) {
        if (!c.nodo_id) continue;
        const cur = carritosPorNodoMap.get(c.nodo_id) || { count: 0, monto: 0 };
        cur.count += 1;
        cur.monto = Number((cur.monto + Number(c.subtotal || 0)).toFixed(2));
        carritosPorNodoMap.set(c.nodo_id, cur);
    }
    const porNodoEnriquecido = (porNodoRes.rows || []).map(pn => {
        const cm = carritosPorNodoMap.get(Number(pn.nodo_id)) || { count: 0, monto: 0 };
        return {
            ...pn,
            carritos_abiertos: cm.count,
            carritos_monto: cm.monto
        };
    });
    for (const [nidCart, cm] of carritosPorNodoMap.entries()) {
        if (!porNodoEnriquecido.some(pn => Number(pn.nodo_id) === Number(nidCart))) {
            const sample = carritosSinCerrar.find(c => Number(c.nodo_id) === Number(nidCart));
            if (sample) {
                porNodoEnriquecido.push({
                    nodo_id: Number(nidCart),
                    nodo_slug: sample.nodo_slug,
                    nombre_marca: sample.nodo_nombre,
                    color_primario: sample.nodo_color,
                    visitantes: 0,
                    agregados_carrito: 0,
                    pedidos: 0,
                    consultas_stock: 0,
                    carritos_abiertos: cm.count,
                    carritos_monto: cm.monto
                });
            }
        }
    }

    const pulsoRow = pulsoResumenRes.rows[0] || {};
    const pulsoVivo60m = {
        visitas_60m: Number(pulsoRow.visitas_60m || 0),
        visitantes_activos_60m: Number(pulsoRow.visitantes_activos_60m || 0),
        checkouts_60m: Number(pulsoRow.checkouts_60m || 0),
        pedidos_60m: Number(pulsoRow.pedidos_60m || 0),
        errores_60m: Number(pulsoRow.errores_60m || 0),
        clics_como_llegar_60m: Number(pulsoRow.clics_como_llegar_60m || 0),
        pwa_clics_60m: Number(pulsoRow.pwa_clics_60m || 0),
        pwa_instaladas_60m: Number(pulsoRow.pwa_instaladas_60m || 0),
        entornos_60m: pulsoEntornosRes.rows || [],
        ultimos_errores: pulsoErroresRes.rows || []
    };

    return {
        ok: true,
        pulso_vivo_60m: pulsoVivo60m,
        filtros: {
            nodo_id: filtroNodoId || 'todos',
            rango: modoRango,
            fecha: fechaSeleccionada,
            fecha_display: formatearFechaIsoAArtDisplay(fechaSeleccionada),
            hoy_argentina: hoyArg,
            hoy_argentina_display: formatearFechaIsoAArtDisplay(hoyArg),
            audiencia: aud,
            incluir_simulacion: incluirSimulacionRadar
        },
        resumen_audiencias: {
            eventos_totales: Number(ra.eventos_totales_periodo || 0),
            eventos_clientes: Number(ra.eventos_clientes_periodo || 0),
            eventos_admin_gestor: Number(ra.eventos_admin_gestor_periodo || 0),
            hits_bots: hitsBotsPeriodo,
            visitantes_humanos: Number(ra.visitantes_humanos_periodo || 0),
            visitantes_clientes: visitantesRealesPeriodo,
            visitantes_admin_gestor: visitantesAdminPeriodo,
            ultima_actividad_periodo_arg: ra.ultima_actividad_periodo_arg || null,
            carritos_clientes: Number(cr.carritos_clientes || 0) + orphansClientesCount,
            carritos_admin: Number(cr.carritos_admin || 0) + orphansAdminCount,
            eventos_simulacion: Number(sp.eventos_simulacion || 0),
            visitantes_simulacion: Number(sp.visitantes_simulacion || 0),
            eventos_simulacion_clientes: Number(sp.eventos_simulacion_clientes || 0),
            eventos_simulacion_admin: Number(sp.eventos_simulacion_admin || 0),
            carritos_simulacion: Number(sc.carritos_simulacion || 0),
            ultima_actividad_simulacion_arg: sp.ultima_actividad_simulacion_arg || null
        },
        contexto_global: {
            eventos_historico_total: Number(cg.eventos_historico_total || 0),
            eventos_historico_clientes: Number(cg.eventos_historico_clientes || 0),
            eventos_historico_admin: Number(cg.eventos_historico_admin || 0),
            eventos_7d_clientes: Number(cg.eventos_7d_clientes || 0),
            eventos_7d_admin: Number(cg.eventos_7d_admin || 0),
            visitantes_7d_clientes: Number(cg.visitantes_7d_clientes || 0),
            visitantes_7d_admin: Number(cg.visitantes_7d_admin || 0),
            ultima_actividad_arg: cg.ultima_actividad_arg || null,
            ultima_actividad_fecha: cg.ultima_actividad_fecha || null,
            ultima_actividad_admin_arg: cg.ultima_actividad_admin_arg || null,
            ultima_actividad_cliente_arg: cg.ultima_actividad_cliente_arg || null
        },
        fechas_disponibles: fechasDispRes.rows,
        kpis: {
            total_eventos: Number(k.total_eventos || 0),
            visitantes_unicos: aud === 'admin_gestor'
                ? Number(k.visitantes_admin_gestor || 0)
                : (aud === 'todos' ? Number(k.visitantes_totales || 0) : Number(k.visitantes_reales || 0)),
            visitantes_reales: visitantesRealesPeriodo,
            visitantes_admin_gestor: visitantesAdminPeriodo,
            eventos_clientes: Number(ra.eventos_clientes_periodo || 0),
            eventos_admin_gestor: Number(ra.eventos_admin_gestor_periodo || 0),
            visitantes_nuevos: Number(k.visitantes_nuevos || 0),
            visitantes_recurrentes: Number(k.visitantes_recurrentes || 0),
            visitantes_identificados: Number(k.visitantes_identificados || 0),
            ingresos_tienda: Number(k.ingresos_tienda || 0),
            clics_categorias: Number(k.clics_categorias || 0),
            busquedas_lupa: Number(k.busquedas_lupa || 0),
            vistas_producto: Number(k.vistas_producto || 0),
            clics_que_contiene: Number(k.clics_que_contiene || 0),
            consultas_producto: Number(k.consultas_producto || 0),
            vistas_mi_cuenta: Number(k.vistas_mi_cuenta || 0),
            clics_whatsapp: Number(k.clics_whatsapp || 0),
            visitantes_con_whatsapp: Number(k.visitantes_con_whatsapp || 0),
            aperturas_video_bienvenida: Number(k.aperturas_video_bienvenida || 0),
            reproducciones_video_bienvenida: Number(k.reproducciones_video_bienvenida || 0),
            visitantes_video_bienvenida: Number(k.visitantes_video_bienvenida || 0),
            visitantes_con_carrito: Number(k.visitantes_con_carrito || 0),
            visitantes_checkout: Number(k.visitantes_checkout || 0),
            pasos_checkout: Number(k.pasos_checkout || 0),
            abandonos_checkout: Number(k.abandonos_checkout || 0),
            visitantes_abandono_checkout: Number(k.visitantes_abandono_checkout || 0),
            pedidos_confirmados: Number(k.eventos_pedido_confirmado || 0),
            pedidos_cancelados: Number(k.eventos_pedido_cancelado || 0),
            consultas_stock: Number(k.consultas_stock || 0),
            recomendacion_wa_clics: Number(k.recomendacion_wa_clics || 0),
            recomendacion_copiados: Number(k.recomendacion_copiados || 0),
            visitantes_recomendados: Number(k.visitantes_recomendados || 0),
            compradores_unicos_reales: Number(k.compradores_unicos_reales || 0),
            tasa_conversion_pct: tasaConversionPct,
            carritos_sin_cerrar_total: carritosSinCerrar.length,
            carritos_abandonados_total: cantAbandonados,
            carritos_sin_cerrar_monto: Number(totalMontoCarritosSinCerrar.toFixed(2)),
            dispositivos: {
                celulares: Number(k.disp_celulares || 0),
                pcs: Number(k.disp_pcs || 0),
                bots: hitsBotsPeriodo
            }
        },
        embudo_checkout: embudoCheckoutRes.rows,
        origenes_trafico: origenesRes.rows,
        por_nodo: porNodoEnriquecido,
        top_categorias: topCategoriasRes.rows,
        top_busquedas: topBusquedasRes.rows,
        top_productos_interes: topProductosRes.rows,
        carritos_sin_cerrar: carritosSinCerrar,
        consultas_sin_stock: consultasStockEventos.slice(0, 60),
        radar_visitantes: Array.from(gruposMap.values()),
        flujo_cronologico: eventosRes.rows.slice(0, 150)
    };
}

/**
 * Colapsa prefijos consecutivos de tipeo en `busqueda_lupa` por (fecha, visitor, session)
 * dentro de una ventana corta (90s) para contar búsquedas reales y no letras intermedias.
 */
function colapsarBusquedasLupaPorVisitante(eventosLupa = [], ventanaMs = 90000) {
    if (!Array.isArray(eventosLupa) || eventosLupa.length === 0) return [];
    const ordenados = [...eventosLupa].sort((a, b) => {
        const ta = new Date(a.created_at || 0).getTime();
        const tb = new Date(b.created_at || 0).getTime();
        if (ta !== tb) return ta - tb;
        return Number(a.id || 0) - Number(b.id || 0);
    });

    const grupos = new Map();
    const resultado = [];
    for (const ev of ordenados) {
        const termino = String(ev.termino_busqueda || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (termino.length < 2) continue;
        const ts = new Date(ev.created_at || 0).getTime();
        const fechaIso = String(ev.fecha_iso || '').trim();
        const personaKey = String(ev.persona_key || ev.visitor_id || '').trim();
        const grupoKey = `${fechaIso}::${ev.visitor_id || personaKey}::${ev.session_id || ''}`;
        const ultimo = grupos.get(grupoKey);

        if (ultimo && Number.isFinite(ts) && Number.isFinite(ultimo.ts) && (ts - ultimo.ts) <= ventanaMs) {
            if (termino === ultimo.termino) {
                ultimo.ts = ts;
                continue;
            }
            if (termino.startsWith(ultimo.termino)) {
                ultimo.termino = termino;
                ultimo.ts = ts;
                continue;
            }
            if (ultimo.termino.startsWith(termino)) {
                ultimo.ts = ts;
                continue;
            }
        }

        const item = {
            fecha_iso: fechaIso,
            termino,
            persona_key: personaKey,
            ts
        };
        grupos.set(grupoKey, item);
        resultado.push(item);
    }
    return resultado;
}

function formatearMontoEnteroAr(n) {
    return '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
}

/**
 * Resumen Diario Determinista de Actividad para el Panel del Gestor (`nodo-panel-gestor.html`).
 * Excluye estrictamente tráfico interno (`LAMDA_SUPERADMIN`, `NODO_GESTOR`), bots (`es_ia_bot = true`, `rol_trafico = 'BOT'`), IPs y user-agents.
 * Los registros `es_simulacion = true` (y códigos `SIM-NB-...`) se incluyen ÚNICAMENTE cuando `nodo.modo_prueba === true`;
 * cuando la tienda está en vivo (`modo_prueba = false`), permanecen siempre excluidos.
 * Nunca expone IPs ni user-agents; solo resuelve nombres de `nodos_vecinos` propios del nodo.
 */
async function obtenerActividadDiariaGestorNodo(nodoIdRaw, { dias = 7 } = {}) {
    await asegurarEsquemaAnaliticaNodos();
    const nodoId = Number(nodoIdRaw);
    if (!Number.isInteger(nodoId) || nodoId <= 0) {
        const err = new Error('ID de Nodo inválido.');
        err.statusCode = 400;
        throw err;
    }

    const diasVentana = Number(dias) >= 10 ? 14 : 7;
    const nodoRes = await db.query(
        `SELECT id, codigo_nodo, slug, nombre_marca,
                COALESCE(modo_prueba, false) AS modo_prueba,
                COALESCE(permitir_retiro_nodo, false) AS permitir_retiro_nodo,
                perfil_operativo,
                modulos_activos
         FROM public.nodos_maestro
         WHERE id = $1::int
         LIMIT 1`,
        [nodoId]
    );
    const nodo = nodoRes.rows[0];
    if (!nodo) {
        const err = new Error('Nodo no encontrado.');
        err.statusCode = 404;
        throw err;
    }

    const incluirSimulacion = Boolean(nodo.modo_prueba);
    const mostrarComoLlegar = Boolean(nodo.permitir_retiro_nodo);
    const diasCalRes = await db.query(
        `SELECT
            TO_CHAR(d::date, 'YYYY-MM-DD') AS fecha_iso,
            TO_CHAR(d::date, 'DD/MM/YYYY') AS fecha_display,
            TO_CHAR(d::date, 'DD/MM') AS fecha_corta,
            EXTRACT(DOW FROM d::date)::int AS dow
         FROM generate_series(
            (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - ($1::int - 1) * INTERVAL '1 day',
            (NOW() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
            INTERVAL '1 day'
         ) AS d
         ORDER BY d DESC`,
        [diasVentana]
    );
    const diasCal = diasCalRes.rows;
    const hoyIso = diasCal[0]?.fecha_iso || '';
    const ayerIso = diasCal[1]?.fecha_iso || '';
    const desdeIso = diasCal[diasCal.length - 1]?.fecha_iso || hoyIso;
    const NOMBRES_DIA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

    const [vecinosRes, eventosRes, pedidosRes, carritosRes, catalogoNodoRes] = await Promise.all([
        db.query(
            `SELECT id, nombre_completo, telefono_normalizado
             FROM public.nodos_vecinos
             WHERE nodo_id = $1::int
               AND ($2::boolean = true OR COALESCE(es_simulacion, false) = false)
             ORDER BY COALESCE(es_simulacion, false) ASC, id ASC`,
            [nodoId, incluirSimulacion]
        ),
        db.query(
            `SELECT
                e.id,
                e.created_at,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha_iso,
                TO_CHAR(e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') AS hora_art,
                EXTRACT(HOUR FROM e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::int AS hora_num,
                e.visitor_id,
                e.session_id,
                e.vecino_id,
                v.vecino_id AS vis_vecino_id,
                v.telefono_normalizado AS vis_tel_norm,
                e.tipo_evento,
                e.dispositivo_modo,
                e.origen_trafico,
                e.categoria_nombre,
                e.termino_busqueda,
                e.oferta_id,
                COALESCE(ba.articulo_id, nac.sku_nodo, e.sku_nodo) AS sku_oficial,
                COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico, e.producto_nombre, e.sku_nodo) AS nombre_oficial_lamda,
                NULLIF(TRIM(nog.nombre_vidriera_personalizado), '') AS nombre_vidriera_personalizado,
                e.codigo_pedido
             FROM public.nodos_tienda_eventos e
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = e.visitor_id
             LEFT JOIN public.nodos_articulos_catalogo nac ON UPPER(nac.sku_nodo) = UPPER(COALESCE(e.sku_nodo, ''))
             LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(COALESCE(nac.sku_nodo, e.sku_nodo, ''))
             LEFT JOIN public.nodos_ofertas_gestor nog ON nog.id = e.oferta_id AND nog.nodo_id = $1::int
             WHERE e.nodo_id = $1::int
               AND (e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $2::date
               AND e.es_admin_gestor = false
               AND e.es_ia_bot = false
               AND ($3::boolean = true OR COALESCE(e.es_simulacion, false) = false)
               AND COALESCE(NULLIF(UPPER(TRIM(e.rol_trafico)), ''), 'CLIENTE') = 'CLIENTE'
               AND COALESCE(v.es_admin_gestor, false) = false
               AND COALESCE(NULLIF(UPPER(TRIM(v.rol_trafico)), ''), 'CLIENTE') = 'CLIENTE'
             ORDER BY e.created_at ASC, e.id ASC`,
            [nodoId, desdeIso, incluirSimulacion]
        ),
        db.query(
            `SELECT
                p.id,
                p.codigo_pedido,
                p.vecino_id,
                p.vecino_nombre,
                p.vecino_telefono,
                p.total_vecino,
                p.ganancia_total_gestor,
                TO_CHAR(p.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha_iso,
                TO_CHAR(p.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') AS hora_art,
                EXTRACT(HOUR FROM p.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::int AS hora_num
             FROM public.nodos_pedidos_vecinos p
             WHERE p.nodo_id = $1::int
               AND ($3::boolean = true OR COALESCE(p.es_simulacion, false) = false)
               AND COALESCE(p.estado_operativo, '') NOT ILIKE '%ANULAD%'
               AND COALESCE(p.estado_operativo, '') NOT ILIKE '%CANCELAD%'
               AND (p.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $2::date
             ORDER BY p.created_at ASC, p.id ASC`,
            [nodoId, desdeIso, incluirSimulacion]
        ),
        db.query(
            `SELECT
                c.id,
                c.visitor_id,
                c.vecino_id,
                c.vecino_nombre,
                c.vecino_telefono,
                c.telefono_normalizado,
                v.vecino_id AS vis_vecino_id,
                v.vecino_nombre AS vis_nombre,
                v.vecino_telefono AS vis_telefono,
                v.telefono_normalizado AS vis_tel_norm,
                ch.vecino_id AS ch_vecino_id,
                ch.nombre_sugerido AS ch_nombre_sugerido,
                ch.telefono_normalizado AS ch_telefono_normalizado,
                c.estado,
                c.unidades,
                c.subtotal,
                c.ultimo_paso_checkout,
                c.items_json,
                TO_CHAR(c.actualizado_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha_iso,
                TO_CHAR(c.actualizado_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') AS hora_art
             FROM public.nodos_tienda_carritos_activos c
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = c.visitor_id
             LEFT JOIN LATERAL (
                 SELECT ch1.nombre_sugerido, ch1.telefono_normalizado, ch1.vecino_id
                 FROM public.nodos_auth_challenges ch1
                 WHERE ch1.nodo_id = c.nodo_id
                   AND ch1.visitor_id = c.visitor_id
                   AND (ch1.telefono_normalizado IS NOT NULL OR ch1.nombre_sugerido IS NOT NULL)
                 ORDER BY (ch1.estado IN ('VERIFICADO', 'CONSUMIDO')) DESC, ch1.id DESC
                 LIMIT 1
             ) ch ON c.visitor_id IS NOT NULL
             WHERE c.nodo_id = $1::int
               AND c.es_admin_gestor = false
               AND ($3::boolean = true OR COALESCE(c.es_simulacion, false) = false)
               AND COALESCE(NULLIF(UPPER(TRIM(c.rol_trafico)), ''), 'CLIENTE') = 'CLIENTE'
               AND COALESCE(v.es_admin_gestor, false) = false
               AND COALESCE(NULLIF(UPPER(TRIM(v.rol_trafico)), ''), 'CLIENTE') = 'CLIENTE'
               AND c.estado IN ('EN_TIENDA', 'ABANDONADO')
               AND c.unidades > 0
               AND (c.actualizado_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $2::date
             ORDER BY c.actualizado_at DESC`,
            [nodoId, desdeIso, incluirSimulacion]
        ),
        db.query(
            `SELECT
                nog.id AS oferta_id,
                UPPER(COALESCE(ba.articulo_id, nac.sku_nodo)) AS sku_upper,
                COALESCE(ba.articulo_id, nac.sku_nodo) AS sku_oficial,
                COALESCE(ba.descripcion_generada, nac.nomenclatura_bunker, nac.nombre_publico) AS nombre_oficial_lamda,
                NULLIF(TRIM(nog.nombre_vidriera_personalizado), '') AS nombre_vidriera_personalizado
             FROM public.nodos_ofertas_gestor nog
             JOIN public.nodos_articulos_catalogo nac ON nac.id = nog.articulo_catalogo_id
             LEFT JOIN public.bunker_articulos ba ON UPPER(ba.articulo_id) = UPPER(nac.sku_nodo)
             WHERE nog.nodo_id = $1::int`,
            [nodoId]
        )
    ]);

    const vecinoById = new Map();
    const vecinoByTel = new Map();
    const vecinoByTel8 = new Map();
    for (const nv of vecinosRes.rows) {
        const vid = Number(nv.id);
        vecinoById.set(vid, nv);
        const t = normalizarTelefonoSimple(nv.telefono_normalizado);
        if (t) {
            if (!vecinoByTel.has(t)) vecinoByTel.set(t, nv);
            if (t.length >= 8 && !vecinoByTel8.has(t.slice(-8))) vecinoByTel8.set(t.slice(-8), nv);
        }
    }

    const [catRes, authSinPedGestorRes, telsInternosGestor] = await Promise.all([
        Promise.resolve(catalogoNodoRes),
        db.query(
            `SELECT DISTINCT ON (COALESCE(NULLIF(TRIM(ch.telefono_normalizado), ''), NULLIF(TRIM(ch.visitor_id), ''), ch.id::text))
                ch.id AS challenge_id,
                ch.visitor_id,
                ch.vecino_id,
                ch.nombre_sugerido,
                ch.telefono_normalizado,
                ch.items_carrito_json,
                ch.verificado_at,
                TO_CHAR(COALESCE(ch.verificado_at, ch.created_at) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD') AS fecha_iso,
                TO_CHAR(COALESCE(ch.verificado_at, ch.created_at) AT TIME ZONE 'America/Argentina/Buenos_Aires', 'HH24:MI') AS hora_art
             FROM public.nodos_auth_challenges ch
             LEFT JOIN public.nodos_tienda_visitantes v ON v.visitor_id = ch.visitor_id
             WHERE ch.nodo_id = $1::int
               AND ch.tipo IN ('WABA_CLICK_TO_VERIFY', 'WABA_OUTBOUND_OTP', 'EMAIL_OTP')
               AND ($3::boolean = true OR COALESCE(ch.es_simulacion, false) = false)
               AND COALESCE(v.es_admin_gestor, false) = false
               AND (NULLIF(TRIM(ch.telefono_normalizado), '') IS NOT NULL OR NULLIF(TRIM(ch.nombre_sugerido), '') IS NOT NULL)
               AND (COALESCE(ch.verificado_at, ch.created_at) AT TIME ZONE 'America/Argentina/Buenos_Aires')::date >= $2::date
               AND NOT EXISTS (
                   SELECT 1 FROM public.nodos_pedidos_vecinos npv
                   WHERE npv.nodo_id = ch.nodo_id
                     AND COALESCE(npv.estado_operativo, '') NOT ILIKE '%ANULAD%'
                     AND (
                         (ch.vecino_id IS NOT NULL AND npv.vecino_id = ch.vecino_id)
                         OR (NULLIF(TRIM(ch.telefono_normalizado), '') IS NOT NULL
                             AND RIGHT(REGEXP_REPLACE(COALESCE(npv.vecino_telefono, ''), '[^0-9]', '', 'g'), 10) = RIGHT(REGEXP_REPLACE(ch.telefono_normalizado, '[^0-9]', '', 'g'), 10))
                     )
                     AND npv.created_at >= ch.created_at - INTERVAL '2 hours'
               )
             ORDER BY COALESCE(NULLIF(TRIM(ch.telefono_normalizado), ''), NULLIF(TRIM(ch.visitor_id), ''), ch.id::text),
                      (ch.verificado_at IS NOT NULL) DESC,
                      ch.id DESC
             LIMIT 30`,
            [nodoId, desdeIso, incluirSimulacion]
        ),
        obtenerTelefonosInternosPrueba()
    ]);

    const catByOferta = new Map();
    const catBySku = new Map();
    for (const row of catRes.rows) {
        if (row.oferta_id) catByOferta.set(Number(row.oferta_id), row);
        if (row.sku_upper) catBySku.set(row.sku_upper, row);
    }

    const resolverPersonaNodo = ({ vecinoId = null, visVecinoId = null, telefono = '', visitorId = '', fallbackId = '' } = {}) => {
        const vId = Number(vecinoId || visVecinoId || 0);
        let vec = vId > 0 ? vecinoById.get(vId) : null;
        if (!vec && telefono) {
            const t = normalizarTelefonoSimple(telefono);
            if (t) vec = vecinoByTel.get(t) || (t.length >= 8 ? vecinoByTel8.get(t.slice(-8)) : null);
        }
        if (vec) {
            return {
                es_identificado: true,
                persona_key: `vec:${Number(vec.id)}`,
                vecino_id: Number(vec.id),
                nombre: String(vec.nombre_completo || '').trim() || 'Cliente registrado',
                telefono: String(vec.telefono_normalizado || vec.telefono_whatsapp || '').trim() || null
            };
        }
        const vid = String(visitorId || '').trim();
        return {
            es_identificado: false,
            persona_key: vid ? `vis:${vid}` : `anon:${fallbackId}`,
            vecino_id: null,
            nombre: null
        };
    };

    const crearEstructuraDia = (cal) => ({
        fecha_iso: cal.fecha_iso,
        fecha_display: cal.fecha_display,
        fecha_corta: cal.fecha_corta,
        dia_semana: NOMBRES_DIA[Number(cal.dow)] || '',
        etiqueta_dia: cal.fecha_iso === hoyIso
            ? `Hoy · ${NOMBRES_DIA[Number(cal.dow)] || ''} ${cal.fecha_corta}`
            : (cal.fecha_iso === ayerIso
                ? `Ayer · ${NOMBRES_DIA[Number(cal.dow)] || ''} ${cal.fecha_corta}`
                : `${NOMBRES_DIA[Number(cal.dow)] || ''} ${cal.fecha_corta}`),
        es_hoy: cal.fecha_iso === hoyIso,
        es_ayer: cal.fecha_iso === ayerIso,
        personasMap: new Map(),
        personasConCarrito: new Set(),
        personasPorHora: new Map(),
        ingresos: 0,
        vistas_producto: 0,
        clics_categoria: 0,
        agregados_carrito: 0,
        inicios_checkout: 0,
        abandonos_checkout: 0,
        consultas_stock: 0,
        clics_whatsapp: 0,
        video_bienvenida: 0,
        pwa_clics: 0,
        pwa_instaladas: 0,
        como_llegar_clics: 0,
        productosMap: new Map(),
        categoriasMap: new Map(),
        busquedasMap: new Map(),
        busquedas_reales: 0,
        origenesMap: new Map(),
        pedidos: [],
        carritos_sin_cerrar: []
    });

    const diasMap = new Map();
    for (const cal of diasCal) {
        diasMap.set(cal.fecha_iso, crearEstructuraDia(cal));
    }

    const diasPorPersonaPeriodo = new Map();
    const personasPeriodoMap = new Map();
    const registrarPersonaEnDia = (dia, persona, { dispositivoModo = null, horaArt = null, horaNum = null } = {}) => {
        if (!diasPorPersonaPeriodo.has(persona.persona_key)) {
            diasPorPersonaPeriodo.set(persona.persona_key, new Set());
        }
        diasPorPersonaPeriodo.get(persona.persona_key).add(dia.fecha_iso);
        personasPeriodoMap.set(persona.persona_key, persona);

        if (horaNum !== null && horaNum !== undefined && Number.isInteger(Number(horaNum))) {
            const h = Number(horaNum);
            if (!dia.personasPorHora.has(h)) dia.personasPorHora.set(h, new Set());
            dia.personasPorHora.get(h).add(persona.persona_key);
        }

        if (!dia.personasMap.has(persona.persona_key)) {
            dia.personasMap.set(persona.persona_key, {
                persona_key: persona.persona_key,
                es_identificado: persona.es_identificado,
                vecino_id: persona.vecino_id,
                nombre: persona.nombre,
                dispositivo_modo: dispositivoModo || 'Celular',
                primera_hora: horaArt || null,
                ultima_hora: horaArt || null,
                vistas_producto: 0,
                armo_carrito: false,
                compro: false,
                pedidos: []
            });
        }
        const entry = dia.personasMap.get(persona.persona_key);
        if (horaArt) {
            if (!entry.primera_hora || horaArt < entry.primera_hora) entry.primera_hora = horaArt;
            if (!entry.ultima_hora || horaArt > entry.ultima_hora) entry.ultima_hora = horaArt;
        }
        if (dispositivoModo && entry.dispositivo_modo !== 'PC') {
            entry.dispositivo_modo = dispositivoModo;
        }
        return entry;
    };

    const eventosLupaRaw = [];
    for (const ev of eventosRes.rows) {
        const dia = diasMap.get(ev.fecha_iso);
        if (!dia) continue;

        const persona = resolverPersonaNodo({
            vecinoId: ev.vecino_id,
            visVecinoId: ev.vis_vecino_id,
            telefono: ev.vis_tel_norm,
            visitorId: ev.visitor_id,
            fallbackId: `ev_${ev.id}`
        });
        const entry = registrarPersonaEnDia(dia, persona, {
            dispositivoModo: ev.dispositivo_modo,
            horaArt: ev.hora_art,
            horaNum: ev.hora_num
        });

        const origen = String(ev.origen_trafico || 'Directo').trim() || 'Directo';
        if (origen !== 'Directo' && origen !== 'Panel Interno') {
            if (!dia.origenesMap.has(origen)) dia.origenesMap.set(origen, new Set());
            dia.origenesMap.get(origen).add(persona.persona_key);
        }

        const t = ev.tipo_evento;
        if (t === 'vista_tienda' || t === 'vista_seguimiento' || t === 'vista_mi_cuenta') {
            dia.ingresos += 1;
        } else if (t === 'vista_producto' || t === 'clic_que_contiene') {
            dia.vistas_producto += 1;
            entry.vistas_producto += 1;
        } else if (t === 'categoria_seleccionada') {
            const cat = String(ev.categoria_nombre || '').trim();
            if (cat && cat.toUpperCase() !== 'TODAS') {
                dia.clics_categoria += 1;
                if (!dia.categoriasMap.has(cat)) {
                    dia.categoriasMap.set(cat, { categoria: cat, clics: 0, personas: new Set() });
                }
                const cObj = dia.categoriasMap.get(cat);
                cObj.clics += 1;
                cObj.personas.add(persona.persona_key);
            }
        } else if (t === 'busqueda_lupa') {
            eventosLupaRaw.push({
                id: ev.id,
                created_at: ev.created_at,
                fecha_iso: ev.fecha_iso,
                visitor_id: ev.visitor_id,
                session_id: ev.session_id,
                termino_busqueda: ev.termino_busqueda,
                persona_key: persona.persona_key
            });
        } else if (t === 'carrito_agregar') {
            dia.agregados_carrito += 1;
            dia.personasConCarrito.add(persona.persona_key);
            entry.armo_carrito = true;
        } else if (t === 'inicio_checkout') {
            dia.inicios_checkout += 1;
        } else if (t === 'checkout_abandono') {
            dia.abandonos_checkout += 1;
        } else if (t === 'consulta_stock_producto') {
            dia.consultas_stock += 1;
        } else if (t === 'clic_coordinar_gestor') {
            dia.clics_whatsapp += 1;
        } else if (t === 'video_bienvenida_apertura' || t === 'video_bienvenida_play') {
            dia.video_bienvenida += 1;
        } else if (t === 'pwa_install_clic') {
            dia.pwa_clics += 1;
        } else if (t === 'pwa_instalada') {
            dia.pwa_instaladas += 1;
        } else if (t === 'mapa_como_llegar_clic' && mostrarComoLlegar) {
            dia.como_llegar_clics += 1;
        }

        if (t === 'vista_producto' || t === 'clic_que_contiene' || t === 'carrito_agregar') {
            const sku = String(ev.sku_oficial || '').trim();
            const nomOficial = String(ev.nombre_oficial_lamda || sku || '').trim();
            if (sku || nomOficial) {
                const pKeyProd = sku ? sku.toUpperCase() : nomOficial.toLowerCase();
                const nomVidRaw = String(ev.nombre_vidriera_personalizado || '').trim();
                const nomVid = (nomVidRaw && nomVidRaw.toLowerCase() !== nomOficial.toLowerCase()) ? nomVidRaw : null;
                if (!dia.productosMap.has(pKeyProd)) {
                    dia.productosMap.set(pKeyProd, {
                        sku,
                        nombre_oficial_lamda: nomOficial || sku,
                        nombre_vidriera: nomVid,
                        vistas: 0,
                        carritos: 0,
                        personas: new Set()
                    });
                }
                const pObj = dia.productosMap.get(pKeyProd);
                if (!pObj.nombre_vidriera && nomVid) pObj.nombre_vidriera = nomVid;
                if (t === 'carrito_agregar') pObj.carritos += 1;
                else pObj.vistas += 1;
                pObj.personas.add(persona.persona_key);
            }
        }
    }

    const busquedasColapsadas = colapsarBusquedasLupaPorVisitante(eventosLupaRaw, 90000);
    for (const b of busquedasColapsadas) {
        const dia = diasMap.get(b.fecha_iso);
        if (!dia) continue;
        dia.busquedas_reales += 1;
        if (!dia.busquedasMap.has(b.termino)) {
            dia.busquedasMap.set(b.termino, { termino: b.termino, busquedas: 0, personas: new Set() });
        }
        const bObj = dia.busquedasMap.get(b.termino);
        bObj.busquedas += 1;
        bObj.personas.add(b.persona_key);
    }

    for (const ped of pedidosRes.rows) {
        const dia = diasMap.get(ped.fecha_iso);
        if (!dia) continue;
        const persona = resolverPersonaNodo({
            vecinoId: ped.vecino_id,
            telefono: ped.vecino_telefono,
            fallbackId: `ped_${ped.id}`
        });
        if (!persona.es_identificado && ped.vecino_nombre) {
            persona.es_identificado = true;
            persona.nombre = String(ped.vecino_nombre).trim();
        }
        const entry = registrarPersonaEnDia(dia, persona, {
            horaArt: ped.hora_art,
            horaNum: ped.hora_num
        });
        entry.compro = true;
        const pedInfo = {
            id: Number(ped.id),
            codigo_pedido: ped.codigo_pedido,
            total_vecino: Number(ped.total_vecino || 0),
            ganancia_total_gestor: Number(ped.ganancia_total_gestor || 0),
            hora_art: ped.hora_art
        };
        entry.pedidos.push(pedInfo);
        dia.pedidos.push(pedInfo);
    }

    for (const cart of carritosRes.rows) {
        const dia = diasMap.get(cart.fecha_iso);
        if (!dia) continue;
        const telCartFallback = String(
            cart.vecino_telefono ||
            cart.telefono_normalizado ||
            cart.vis_telefono ||
            cart.vis_tel_norm ||
            cart.ch_telefono_normalizado ||
            ''
        ).trim() || null;
        const nomCartFallback = String(
            cart.vecino_nombre ||
            cart.vis_nombre ||
            cart.ch_nombre_sugerido ||
            ''
        ).trim() || null;
        const persona = resolverPersonaNodo({
            vecinoId: cart.vecino_id || cart.ch_vecino_id,
            visVecinoId: cart.vis_vecino_id,
            telefono: cart.telefono_normalizado || cart.vis_tel_norm || cart.ch_telefono_normalizado,
            visitorId: cart.visitor_id,
            fallbackId: `cart_${cart.id}`
        });
        const nombreFinalCart = (persona.es_identificado && persona.nombre) ? persona.nombre : nomCartFallback;
        const telFinalCart = (persona.es_identificado && persona.telefono) ? String(persona.telefono) : telCartFallback;
        const rawItems = Array.isArray(cart.items_json) ? cart.items_json : [];
        const itemsResueltos = rawItems.slice(0, 10).map((it) => {
            const refOf = it?.oferta_id ? catByOferta.get(Number(it.oferta_id)) : null;
            const rawSku = String(it?.sku || it?.sku_nodo || '').trim();
            const refSku = rawSku ? catBySku.get(rawSku.toUpperCase()) : null;
            const ref = refOf || refSku;
            const sku = ref?.sku_oficial || rawSku || '';
            const nombreOficial = ref?.nombre_oficial_lamda || String(it?.nombre || 'Producto').trim();
            const nomVidRaw = ref?.nombre_vidriera_personalizado || '';
            const nombreVidriera = (nomVidRaw && nomVidRaw.toLowerCase() !== nombreOficial.toLowerCase()) ? nomVidRaw : null;
            return {
                oferta_id: ref?.oferta_id ? Number(ref.oferta_id) : (it?.oferta_id ? Number(it.oferta_id) : null),
                sku,
                nombre_oficial_lamda: nombreOficial,
                nombre_vidriera: nombreVidriera,
                cantidad: Number(it?.cantidad || 1),
                subtotal: Number(it?.subtotal || 0)
            };
        });
        dia.carritos_sin_cerrar.push({
            estado: cart.estado,
            visitor_id: cart.visitor_id || null,
            es_identificado: Boolean(persona.es_identificado || nombreFinalCart || telFinalCart),
            cliente_vecino_id: persona.vecino_id ? Number(persona.vecino_id) : null,
            cliente_nombre: nombreFinalCart || null,
            cliente_telefono: telFinalCart || null,
            unidades: Number(cart.unidades || 0),
            subtotal: Number(cart.subtotal || 0),
            ultimo_paso_checkout: cart.ultimo_paso_checkout || null,
            hora_art: cart.hora_art,
            items: itemsResueltos
        });
    }

    for (const ch of (authSinPedGestorRes?.rows || [])) {
        const dia = diasMap.get(ch.fecha_iso);
        if (!dia) continue;
        const telCh = normalizarTelefonoSimple(ch.telefono_normalizado || '');
        if (telCh && (telsInternosGestor || []).some(t => telefonosCoinciden(t.telefono_normalizado, telCh))) continue;
        const yaEnDia = dia.carritos_sin_cerrar.some(c =>
            (ch.visitor_id && c.visitor_id && c.visitor_id === ch.visitor_id) ||
            (telCh && normalizarTelefonoSimple(c.cliente_telefono || '') === telCh)
        );
        if (yaEnDia) continue;
        const persona = resolverPersonaNodo({
            vecinoId: ch.vecino_id,
            telefono: ch.telefono_normalizado,
            visitorId: ch.visitor_id,
            fallbackId: `ch_${ch.challenge_id}`
        });
        const rawItemsCh = Array.isArray(ch.items_carrito_json) ? ch.items_carrito_json : [];
        const itemsResueltos = rawItemsCh.slice(0, 10).map((it) => {
            const refOf = it?.oferta_id ? catByOferta.get(Number(it.oferta_id)) : null;
            const rawSku = String(it?.sku || it?.sku_nodo || '').trim();
            const refSku = rawSku ? catBySku.get(rawSku.toUpperCase()) : null;
            const ref = refOf || refSku;
            const sku = ref?.sku_oficial || rawSku || '';
            const nombreOficial = ref?.nombre_oficial_lamda || String(it?.nombre || 'Producto').trim();
            const nomVidRaw = ref?.nombre_vidriera_personalizado || '';
            const nombreVidriera = (nomVidRaw && nomVidRaw.toLowerCase() !== nombreOficial.toLowerCase()) ? nomVidRaw : null;
            return {
                oferta_id: ref?.oferta_id ? Number(ref.oferta_id) : (it?.oferta_id ? Number(it.oferta_id) : null),
                sku,
                nombre_oficial_lamda: nombreOficial,
                nombre_vidriera: nombreVidriera,
                cantidad: Number(it?.cantidad || 1),
                subtotal: Number(it?.subtotal || 0)
            };
        });
        const nombreFinalCh = (persona.es_identificado && persona.nombre) ? persona.nombre : (String(ch.nombre_sugerido || '').trim() || null);
        const telFinalCh = (persona.es_identificado && persona.telefono) ? String(persona.telefono) : (telCh || null);
        dia.carritos_sin_cerrar.push({
            estado: 'VALIDACION_SIN_PEDIDO',
            visitor_id: ch.visitor_id || `ch_orphan_${ch.challenge_id}`,
            es_identificado: Boolean(nombreFinalCh || telFinalCh),
            cliente_vecino_id: persona.vecino_id ? Number(persona.vecino_id) : null,
            cliente_nombre: nombreFinalCh,
            cliente_telefono: telFinalCh,
            unidades: itemsResueltos.reduce((acc, it) => acc + Number(it.cantidad || 1), 0),
            subtotal: itemsResueltos.reduce((acc, it) => acc + Number(it.subtotal || 0), 0),
            ultimo_paso_checkout: ch.verificado_at ? 'Validó WhatsApp sin cerrar pedido' : 'Intentó validar WhatsApp',
            hora_art: ch.hora_art,
            items: itemsResueltos,
            es_intento_validacion_sin_carrito: true
        });
    }

    const personasRecurrentesSet = new Set();
    for (const [pKey, fechasSet] of diasPorPersonaPeriodo.entries()) {
        if (fechasSet.size >= 2) personasRecurrentesSet.add(pKey);
    }

    const diasSalida = [];
    let totalIngresos = 0;
    let totalVistasProducto = 0;
    let totalBusquedasReales = 0;
    let totalAgregadosCarrito = 0;
    const personasConCarritoPeriodo = new Set();
    let totalPedidosConfirmados = 0;
    let totalMontoPedidos = 0;
    let totalGananciaGestor = 0;
    let totalCarritosSinCerrar = 0;
    let totalMontoCarritosSinCerrar = 0;
    let totalPwaClics = 0;
    let totalPwaInstaladas = 0;
    let totalComoLlegar = 0;
    let totalConsultasStock = 0;
    let totalClicsWa = 0;
    let totalVideoBienvenida = 0;
    let maxPersonasDia = 0;

    for (const cal of diasCal) {
        const d = diasMap.get(cal.fecha_iso);
        const personasArr = Array.from(d.personasMap.values());
        const personasUnicas = personasArr.length;
        if (personasUnicas > maxPersonasDia) maxPersonasDia = personasUnicas;

        const clientesRegistrados = personasArr
            .filter(p => p.es_identificado)
            .sort((a, b) => {
                if (a.compro !== b.compro) return a.compro ? -1 : 1;
                if (a.armo_carrito !== b.armo_carrito) return a.armo_carrito ? -1 : 1;
                return String(b.ultima_hora || '').localeCompare(String(a.ultima_hora || ''));
            })
            .map((p) => {
                let resumenAccion = 'Recorrió la tienda';
                if (p.pedidos.length === 1) {
                    resumenAccion = `Confirmó pedido ${p.pedidos[0].codigo_pedido} (${formatearMontoEnteroAr(p.pedidos[0].total_vecino)})`;
                } else if (p.pedidos.length > 1) {
                    const tot = p.pedidos.reduce((acc, x) => acc + Number(x.total_vecino || 0), 0);
                    resumenAccion = `Confirmó ${p.pedidos.length} pedidos (${formatearMontoEnteroAr(tot)})`;
                } else if (p.armo_carrito) {
                    resumenAccion = p.vistas_producto > 0
                        ? `Armó carrito (${p.vistas_producto} ${p.vistas_producto === 1 ? 'producto visto' : 'productos vistos'})`
                        : 'Armó carrito';
                } else if (p.vistas_producto > 0) {
                    resumenAccion = `Miró ${p.vistas_producto} ${p.vistas_producto === 1 ? 'producto' : 'productos'}`;
                }
                return {
                    vecino_id: p.vecino_id,
                    nombre: p.nombre,
                    primera_hora: p.primera_hora,
                    ultima_hora: p.ultima_hora,
                    vistas_producto: p.vistas_producto,
                    armo_carrito: p.armo_carrito,
                    compro: p.compro,
                    pedidos: p.pedidos,
                    resumen_accion: resumenAccion
                };
            });

        const anonimosArr = personasArr.filter(p => !p.es_identificado);
        const anonimosPcs = anonimosArr.filter(p => p.dispositivo_modo === 'PC').length;
        const anonimosCelulares = Math.max(0, anonimosArr.length - anonimosPcs);
        const anonimosRecurrentes = anonimosArr.filter(p => personasRecurrentesSet.has(p.persona_key)).length;

        let picoHorario = null;
        if (personasUnicas >= 2 && d.personasPorHora.size > 0) {
            let bestHora = null;
            let bestCnt = 0;
            for (const [h, setP] of d.personasPorHora.entries()) {
                if (setP.size > bestCnt) {
                    bestCnt = setP.size;
                    bestHora = h;
                }
            }
            if (bestHora !== null && bestCnt >= 2) {
                const hIni = String(bestHora).padStart(2, '0') + ':00';
                const hFin = String((bestHora + 1) % 24).padStart(2, '0') + ':00';
                picoHorario = { franja: `${hIni}–${hFin} hs`, personas: bestCnt };
            }
        }

        const topProductos = Array.from(d.productosMap.values())
            .map(p => ({
                sku: p.sku,
                nombre_oficial_lamda: p.nombre_oficial_lamda,
                nombre_vidriera: p.nombre_vidriera,
                personas: p.personas.size,
                vistas: p.vistas,
                carritos: p.carritos
            }))
            .sort((a, b) => (b.personas - a.personas) || (b.carritos - a.carritos) || (b.vistas - a.vistas))
            .slice(0, 6);

        const topCategorias = Array.from(d.categoriasMap.values())
            .map(c => ({ categoria: c.categoria, personas: c.personas.size, clics: c.clics }))
            .sort((a, b) => (b.personas - a.personas) || (b.clics - a.clics))
            .slice(0, 6);

        const topBusquedas = Array.from(d.busquedasMap.values())
            .map(b => ({ termino: b.termino, personas: b.personas.size, busquedas: b.busquedas }))
            .sort((a, b) => (b.personas - a.personas) || (b.busquedas - a.busquedas) || a.termino.localeCompare(b.termino))
            .slice(0, 8);

        const origenesDestacados = Array.from(d.origenesMap.entries())
            .map(([origen, setP]) => ({ origen, personas: setP.size }))
            .sort((a, b) => b.personas - a.personas);

        const pedidosDiaCant = d.pedidos.length;
        const montoPedidosDia = Number(d.pedidos.reduce((acc, x) => acc + Number(x.total_vecino || 0), 0).toFixed(2));
        const gananciaDia = Number(d.pedidos.reduce((acc, x) => acc + Number(x.ganancia_total_gestor || 0), 0).toFixed(2));
        const montoCarritosDia = Number(d.carritos_sin_cerrar.reduce((acc, x) => acc + Number(x.subtotal || 0), 0).toFixed(2));

        const tieneActividad = (
            personasUnicas > 0 ||
            pedidosDiaCant > 0 ||
            d.carritos_sin_cerrar.length > 0 ||
            d.ingresos > 0 ||
            d.vistas_producto > 0 ||
            d.pwa_clics > 0 ||
            d.pwa_instaladas > 0 ||
            d.como_llegar_clics > 0
        );

        totalIngresos += d.ingresos;
        totalVistasProducto += d.vistas_producto;
        totalBusquedasReales += d.busquedas_reales;
        totalAgregadosCarrito += d.agregados_carrito;
        for (const pKey of d.personasConCarrito) personasConCarritoPeriodo.add(pKey);
        totalPedidosConfirmados += pedidosDiaCant;
        totalMontoPedidos = Number((totalMontoPedidos + montoPedidosDia).toFixed(2));
        totalGananciaGestor = Number((totalGananciaGestor + gananciaDia).toFixed(2));
        totalCarritosSinCerrar += d.carritos_sin_cerrar.length;
        totalMontoCarritosSinCerrar = Number((totalMontoCarritosSinCerrar + montoCarritosDia).toFixed(2));
        totalPwaClics += d.pwa_clics;
        totalPwaInstaladas += d.pwa_instaladas;
        totalComoLlegar += d.como_llegar_clics;
        totalConsultasStock += d.consultas_stock;
        totalClicsWa += d.clics_whatsapp;
        totalVideoBienvenida += d.video_bienvenida;

        diasSalida.push({
            fecha_iso: d.fecha_iso,
            fecha_display: d.fecha_display,
            fecha_corta: d.fecha_corta,
            dia_semana: d.dia_semana,
            etiqueta_dia: d.etiqueta_dia,
            es_hoy: d.es_hoy,
            es_ayer: d.es_ayer,
            tiene_actividad: tieneActividad,
            personas_unicas: personasUnicas,
            clientes_registrados_count: clientesRegistrados.length,
            publico_general_count: anonimosArr.length,
            ingresos: d.ingresos,
            vistas_producto: d.vistas_producto,
            clics_categoria: d.clics_categoria,
            busquedas_reales: d.busquedas_reales,
            personas_con_carrito: d.personasConCarrito.size,
            agregados_carrito: d.agregados_carrito,
            inicios_checkout: d.inicios_checkout,
            abandonos_checkout: d.abandonos_checkout,
            pedidos_confirmados: pedidosDiaCant,
            monto_pedidos: montoPedidosDia,
            ganancia_gestor: gananciaDia,
            carritos_sin_cerrar_count: d.carritos_sin_cerrar.length,
            carritos_sin_cerrar_monto: montoCarritosDia,
            pwa_clics: d.pwa_clics,
            pwa_instaladas: d.pwa_instaladas,
            como_llegar_clics: d.como_llegar_clics,
            consultas_stock: d.consultas_stock,
            clics_whatsapp: d.clics_whatsapp,
            video_bienvenida: d.video_bienvenida,
            clientes_registrados: clientesRegistrados,
            publico_general: {
                cantidad: anonimosArr.length,
                celulares: anonimosCelulares,
                pcs: anonimosPcs,
                recurrentes_en_periodo: anonimosRecurrentes,
                pico_horario: picoHorario
            },
            top_productos: topProductos,
            top_categorias: topCategorias,
            top_busquedas: topBusquedas,
            carritos_sin_cerrar: d.carritos_sin_cerrar,
            origenes_destacados: origenesDestacados
        });
    }

    const personasPeriodoArr = Array.from(personasPeriodoMap.values());
    const clientesRegistradosPeriodo = personasPeriodoArr.filter(p => p.es_identificado).length;
    const publicoGeneralPeriodo = Math.max(0, personasPeriodoArr.length - clientesRegistradosPeriodo);

    return {
        ok: true,
        generado_at_art: formatearFechaHoraArt(new Date()),
        nodo: {
            id: Number(nodo.id),
            codigo_nodo: nodo.codigo_nodo,
            slug: nodo.slug,
            nombre_marca: nodo.nombre_marca,
            modo_prueba: Boolean(nodo.modo_prueba),
            incluye_simulacion: incluirSimulacion,
            permitir_retiro_nodo: Boolean(nodo.permitir_retiro_nodo),
            mostrar_como_llegar: mostrarComoLlegar
        },
        periodo: {
            dias: diasVentana,
            desde_iso: desdeIso,
            hasta_iso: hoyIso,
            desde_display: formatearFechaIsoAArtDisplay(desdeIso),
            hasta_display: formatearFechaIsoAArtDisplay(hoyIso)
        },
        resumen_periodo: {
            personas_unicas: personasPeriodoArr.length,
            clientes_registrados_unicos: clientesRegistradosPeriodo,
            publico_general_unico: publicoGeneralPeriodo,
            personas_recurrentes_periodo: personasRecurrentesSet.size,
            ingresos: totalIngresos,
            vistas_producto: totalVistasProducto,
            busquedas_reales: totalBusquedasReales,
            personas_con_carrito: personasConCarritoPeriodo.size,
            agregados_carrito: totalAgregadosCarrito,
            carritos_sin_cerrar_count: totalCarritosSinCerrar,
            carritos_sin_cerrar_monto: totalMontoCarritosSinCerrar,
            pedidos_confirmados: totalPedidosConfirmados,
            monto_pedidos: totalMontoPedidos,
            ganancia_gestor: totalGananciaGestor,
            pwa_clics: totalPwaClics,
            pwa_instaladas: totalPwaInstaladas,
            como_llegar_clics: mostrarComoLlegar ? totalComoLlegar : 0,
            consultas_stock: totalConsultasStock,
            clics_whatsapp: totalClicsWa,
            video_bienvenida: totalVideoBienvenida,
            max_personas_dia: maxPersonasDia
        },
        hoy: diasSalida[0] || null,
        dias: diasSalida
    };
}

module.exports = {
    TIPOS_EVENTO_TIENDA_PERMITIDOS,
    ROLES_TRAFICO_PERMITIDOS,
    formatearFechaIsoAArtDisplay,
    formatearFechaHoraArt,
    formatearAntiguedadLegible,
    obtenerTelefonosInternosPrueba,
    guardarTelefonosInternosPrueba,
    telefonosCoinciden,
    clasificarRolTraficoServidor,
    clasificarVisitanteManualDesdeCentro,
    detectarAgenteOSistemaNodo,
    detectarOrigenTraficoNodo,
    detectarEntornoNavegadorNodo,
    colapsarBusquedasLupaPorVisitante,
    ejecutarMigracionAnaliticaNodos,
    marcarEsquemaAnaliticaListo,
    asegurarEsquemaAnaliticaNodos,
    vincularVisitanteConVecino,
    registrarEventoTelemetriaTienda,
    obtenerResumenCentroNodos,
    obtenerFichaDetalleNodo,
    obtenerRadarAnaliticaNodos,
    obtenerActividadDiariaGestorNodo
};
