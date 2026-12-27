'use strict';

/**
 * Servicio Ola 1 (MVP de Ensayo Real) — Pool Mayorista B2B.
 * Encapsula:
 *   1. Vidriera Institucional Persistente del Productor (+ media institucional).
 *   2. Logística Multi-Tramo (pool_flete_tramos).
 *   3. Motor Económico y Fiscal Dual (Modo A Factura Única / Modo B Desdoblada)
 *      con alícuotas diferenciadas (ej. 10,5% mercadería vs 21% flete/comisión).
 *   4. Beneficios opcionales: Preventa ("primeras cajas") + Escala por Volumen.
 *   5. Garantía Simétrica: AL_COMPLETAR_CUPO -> CUPO_CONFIRMADO_INTEGRANDO_SENAS ->
 *      Pre-auditoría LAMDA -> Conformidad 1 clic -> DESPACHO_GARANTIZADO_AUTORIZADO.
 */

const { ejecutarTransaccion } = require('../config/database');

const round2 = (n) => {
    const num = Number(n);
    return Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
};

function crearErrorHttp(statusCode, message, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    Object.assign(err, extra);
    return err;
}

async function registrarEventoOla1(db, {
    campanaId,
    ordenId = null,
    actorTipo = 'SISTEMA',
    actorId = null,
    actorNombre = 'Sistema LAMDA',
    tipoEvento,
    entidadAfectada = 'CAMPANA',
    estadoAnterior = null,
    estadoNuevo = null,
    visibleCliente = false,
    tituloVisibleCliente = null,
    payload = {},
    archivoId = null
}) {
    if (!campanaId) return null;
    const res = await db.query(
        `INSERT INTO public.pool_eventos_auditoria (
            campana_id, orden_id, actor_tipo, actor_id, actor_nombre,
            tipo_evento, entidad_afectada, estado_anterior, estado_nuevo,
            visible_cliente, titulo_visible_cliente, payload, archivo_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)
         RETURNING *`,
        [
            Number(campanaId),
            ordenId ? Number(ordenId) : null,
            String(actorTipo),
            actorId !== null && actorId !== undefined ? String(actorId) : null,
            String(actorNombre || 'Sistema').slice(0, 140),
            String(tipoEvento),
            String(entidadAfectada),
            estadoAnterior ? String(estadoAnterior) : null,
            estadoNuevo ? String(estadoNuevo) : null,
            Boolean(visibleCliente),
            tituloVisibleCliente ? String(tituloVisibleCliente).slice(0, 180) : null,
            JSON.stringify(payload && typeof payload === 'object' ? payload : {}),
            archivoId ? Number(archivoId) : null
        ]
    );
    return res.rows[0];
}

// ============================================================================
// 1. VIDRIERA INSTITUCIONAL PERSISTENTE DEL PRODUCTOR
// ============================================================================

const CATEGORIAS_VIDRIERA_PRODUCTOR = [
    'FOTO_PLANTA_PRODUCTOR',
    'VIDEO_PLANTA_PRODUCTOR',
    'CERTIFICADO_PRODUCTOR',
    'LOGO_PRODUCTOR'
];

async function actualizarVidrieraProductor(db, productorId, payload = {}, actor = { tipo: 'LAMDA_ADMIN', nombre: 'Operador LAMDA' }) {
    const pid = Number(productorId);
    if (!Number.isInteger(pid) || pid <= 0) {
        throw crearErrorHttp(400, 'productorId inválido.');
    }

    const badges = Array.isArray(payload.certificaciones_badges)
        ? payload.certificaciones_badges.map(x => String(x || '').trim()).filter(Boolean).slice(0, 12)
        : (typeof payload.certificaciones_badges === 'string'
            ? payload.certificaciones_badges.split(',').map(x => x.trim()).filter(Boolean).slice(0, 12)
            : null);

    const plantaLat = payload.planta_lat !== undefined && payload.planta_lat !== null && payload.planta_lat !== ''
        ? Number(payload.planta_lat)
        : null;
    const plantaLng = payload.planta_lng !== undefined && payload.planta_lng !== null && payload.planta_lng !== ''
        ? Number(payload.planta_lng)
        : null;

    const res = await db.query(
        `UPDATE public.pool_productores
         SET descripcion_institucional = CASE WHEN $2::boolean THEN $3 ELSE descripcion_institucional END,
             planta_proceso_resumen = CASE WHEN $4::boolean THEN $5 ELSE planta_proceso_resumen END,
             rne_numero = CASE WHEN $6::boolean THEN $7 ELSE rne_numero END,
             rnpa_resumen = CASE WHEN $8::boolean THEN $9 ELSE rnpa_resumen END,
             certificaciones_badges = COALESCE($10::jsonb, certificaciones_badges),
             video_institucional_url = CASE WHEN $11::boolean THEN $12 ELSE video_institucional_url END,
             sitio_web_instagram = CASE WHEN $13::boolean THEN $14 ELSE sitio_web_instagram END,
             anos_trayectoria = CASE WHEN $15::boolean THEN $16::integer ELSE anos_trayectoria END,
             provincia = COALESCE(NULLIF($17, ''), provincia),
             localidad = COALESCE(NULLIF($18, ''), localidad),
             direccion_planta = COALESCE(NULLIF($19, ''), direccion_planta),
             contacto_nombre = COALESCE(NULLIF($20, ''), contacto_nombre),
             banco_nombre = COALESCE(NULLIF($21, ''), banco_nombre),
             cbu = COALESCE(NULLIF($22, ''), cbu),
             alias_bancario = COALESCE(NULLIF($23, ''), alias_bancario),
             titular_cuenta = COALESCE(NULLIF($24, ''), titular_cuenta),
             planta_lat = CASE WHEN $25::boolean THEN $26::numeric ELSE planta_lat END,
             planta_lng = CASE WHEN $27::boolean THEN $28::numeric ELSE planta_lng END,
             planta_referencia_acceso = CASE WHEN $29::boolean THEN $30 ELSE planta_referencia_acceso END,
             planta_horario_retiro_default = CASE WHEN $31::boolean THEN COALESCE(NULLIF($32, ''), planta_horario_retiro_default) ELSE planta_horario_retiro_default END,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
            pid,
            payload.descripcion_institucional !== undefined,
            payload.descripcion_institucional !== undefined ? String(payload.descripcion_institucional || '').trim() || null : null,
            payload.planta_proceso_resumen !== undefined,
            payload.planta_proceso_resumen !== undefined ? String(payload.planta_proceso_resumen || '').trim() || null : null,
            payload.rne_numero !== undefined,
            payload.rne_numero !== undefined ? String(payload.rne_numero || '').trim() || null : null,
            payload.rnpa_resumen !== undefined,
            payload.rnpa_resumen !== undefined ? String(payload.rnpa_resumen || '').trim() || null : null,
            badges !== null ? JSON.stringify(badges) : null,
            payload.video_institucional_url !== undefined,
            payload.video_institucional_url !== undefined ? String(payload.video_institucional_url || '').trim() || null : null,
            payload.sitio_web_instagram !== undefined,
            payload.sitio_web_instagram !== undefined ? String(payload.sitio_web_instagram || '').trim() || null : null,
            payload.anos_trayectoria !== undefined,
            payload.anos_trayectoria !== undefined && payload.anos_trayectoria !== '' && payload.anos_trayectoria !== null
                ? parseInt(payload.anos_trayectoria, 10)
                : null,
            payload.provincia ? String(payload.provincia).trim() : '',
            payload.localidad ? String(payload.localidad).trim() : '',
            payload.direccion_planta ? String(payload.direccion_planta).trim() : '',
            payload.contacto_nombre ? String(payload.contacto_nombre).trim() : '',
            payload.banco_nombre ? String(payload.banco_nombre).trim() : '',
            payload.cbu ? String(payload.cbu).replace(/\s+/g, '') : '',
            payload.alias_bancario ? String(payload.alias_bancario).trim() : '',
            payload.titular_cuenta ? String(payload.titular_cuenta).trim() : '',
            payload.planta_lat !== undefined,
            Number.isFinite(plantaLat) ? plantaLat : null,
            payload.planta_lng !== undefined,
            Number.isFinite(plantaLng) ? plantaLng : null,
            payload.planta_referencia_acceso !== undefined,
            payload.planta_referencia_acceso !== undefined ? String(payload.planta_referencia_acceso || '').trim() || null : null,
            payload.planta_horario_retiro_default !== undefined,
            payload.planta_horario_retiro_default !== undefined ? String(payload.planta_horario_retiro_default || '').trim() || null : null
        ]
    );
    if (res.rowCount === 0) throw crearErrorHttp(404, 'Productor no encontrado.');

    const campAny = await db.query(
        `SELECT id FROM public.pool_campanas WHERE productor_id = $1 ORDER BY id DESC LIMIT 1`,
        [pid]
    );
    if (campAny.rowCount > 0) {
        await registrarEventoOla1(db, {
            campanaId: campAny.rows[0].id,
            actorTipo: actor.tipo || 'LAMDA_ADMIN',
            actorId: actor.id || null,
            actorNombre: actor.nombre || 'Operador LAMDA',
            tipoEvento: 'VIDRIERA_PRODUCTOR_ACTUALIZADA',
            entidadAfectada: 'VIDRIERA_PRODUCTOR',
            payload: { productor_id: pid, rne_numero: res.rows[0].rne_numero, badges: res.rows[0].certificaciones_badges }
        });
    }

    return res.rows[0];
}

async function obtenerMediaVidrieraPorProductores(db, productorIds = []) {
    const ids = Array.from(new Set((productorIds || []).map(Number).filter(n => Number.isInteger(n) && n > 0)));
    const map = new Map();
    if (ids.length === 0) return map;

    const r = await db.query(
        `SELECT id, productor_id, archivo_uid, categoria, nombre_original, mime_type, bytes, duracion_segundos, created_at
         FROM public.pool_archivos
         WHERE productor_id = ANY($1::bigint[])
           AND activo = TRUE
           AND categoria = ANY($2::text[])
         ORDER BY created_at DESC`,
        [ids, CATEGORIAS_VIDRIERA_PRODUCTOR]
    );
    for (const row of r.rows) {
        const pid = Number(row.productor_id);
        if (!map.has(pid)) map.set(pid, []);
        map.get(pid).push({
            id: Number(row.id),
            archivo_uid: row.archivo_uid,
            categoria: row.categoria,
            nombre_original: row.nombre_original,
            mime_type: row.mime_type,
            bytes: Number(row.bytes || 0),
            duracion_segundos: row.duracion_segundos || null,
            url: `/api/public/pool/media/${row.archivo_uid}`,
            url_publica: `/api/public/pool/media/${row.archivo_uid}`
        });
    }
    return map;
}

function construirVidrieraPublicaDesdeRow(row, mediaInstitucional = []) {
    const badges = Array.isArray(row.certificaciones_badges) ? row.certificaciones_badges : [];
    const media = Array.isArray(mediaInstitucional) ? mediaInstitucional : [];
    const logo = media.find(m => m.categoria === 'LOGO_PRODUCTOR') || null;
    return {
        id: Number(row.productor_id || row.id),
        nombre_marca: row.productor_marca || row.nombre_marca,
        razon_social: row.productor_razon_social || row.razon_social,
        localidad: row.productor_localidad || row.localidad || null,
        provincia: row.productor_provincia || row.provincia || null,
        descripcion_institucional: row.descripcion_institucional || null,
        planta_proceso_resumen: row.planta_proceso_resumen || null,
        rne_numero: row.rne_numero || null,
        rnpa_resumen: row.rnpa_resumen || null,
        certificaciones_badges: badges,
        video_institucional_url: row.video_institucional_url || null,
        sitio_web_instagram: row.sitio_web_instagram || null,
        anos_trayectoria: row.anos_trayectoria ? Number(row.anos_trayectoria) : null,
        logo_url: logo ? logo.url : null,
        fotos_planta: media.filter(m => m.categoria === 'FOTO_PLANTA_PRODUCTOR'),
        videos_planta: media.filter(m => m.categoria === 'VIDEO_PLANTA_PRODUCTOR'),
        certificados: media.filter(m => m.categoria === 'CERTIFICADO_PRODUCTOR'),
        media_total: media.length
    };
}

// ============================================================================
// 2. LOGÍSTICA MULTI-TRAMO (pool_flete_tramos)
// ============================================================================

async function listarTramosFleteCampana(db, campanaId) {
    const res = await db.query(
        `SELECT ft.*, t.nombre_comercial AS transportista_nombre
         FROM public.pool_flete_tramos ft
         LEFT JOIN public.pool_transportistas t ON t.id = ft.transportista_id
         WHERE ft.campana_id = $1
         ORDER BY ft.orden_tramo ASC, ft.id ASC`,
        [Number(campanaId)]
    );
    return res.rows;
}

function resumirTramosFlete(tramos = []) {
    let netoTotal = 0;
    let ivaTotal = 0;
    let seguroTotal = 0;
    let netoProductor = 0;
    let netoLamda = 0;
    for (const t of tramos) {
        const base = Number(t.monto_neto || 0);
        const seg = Number(t.seguro_valor_declarado_neto || 0);
        const subNeto = round2(base + seg);
        const alic = [0, 10.5, 21].includes(Number(t.alicuota_iva)) ? Number(t.alicuota_iva) : 21;
        const subIva = round2(subNeto * (alic / 100));
        netoTotal = round2(netoTotal + subNeto);
        ivaTotal = round2(ivaTotal + subIva);
        seguroTotal = round2(seguroTotal + seg);
        if (t.contratante_pagador === 'PRODUCTOR') {
            netoProductor = round2(netoProductor + subNeto);
        } else {
            netoLamda = round2(netoLamda + subNeto);
        }
    }
    return {
        cantidad_tramos: tramos.length,
        neto_total: netoTotal,
        iva_total: ivaTotal,
        final_total: round2(netoTotal + ivaTotal),
        seguro_neto_total: seguroTotal,
        neto_a_cargo_productor: netoProductor,
        neto_a_cargo_lamda: netoLamda
    };
}

async function guardarTramosFleteCampana(db, campanaId, tramosInput = [], usuario = {}) {
    if (!Array.isArray(tramosInput)) {
        throw crearErrorHttp(400, 'tramos debe ser un arreglo.');
    }
    return ejecutarTransaccion(async (client) => {
        const cRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = cRes.rows[0];
        const congelada = Boolean(camp.snapshot_congelado_at);

        if (congelada) {
            // Una vez congelada la campaña, solo permitimos actualizar seguimiento operativo de tramos existentes (guía/estado/observaciones)
            for (const item of tramosInput) {
                if (!item.id) continue;
                const estOk = ['PLANIFICADO', 'EN_TRANSITO', 'EN_CABECERA', 'COMPLETADO'].includes(String(item.estado_tramo || '').toUpperCase())
                    ? String(item.estado_tramo).toUpperCase()
                    : null;
                await client.query(
                    `UPDATE public.pool_flete_tramos
                     SET numero_guia_remito = COALESCE(NULLIF($2,''), numero_guia_remito),
                         estado_tramo = COALESCE($3, estado_tramo),
                         observaciones = COALESCE(NULLIF($4,''), observaciones),
                         updated_at = NOW()
                     WHERE id = $1 AND campana_id = $5`,
                    [
                        Number(item.id),
                        item.numero_guia_remito ? String(item.numero_guia_remito).trim() : '',
                        estOk,
                        item.observaciones ? String(item.observaciones).trim() : '',
                        camp.id
                    ]
                );
            }
            const tramosAct = await listarTramosFleteCampana(client, camp.id);
            await registrarEventoOla1(client, {
                campanaId: camp.id,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario?.id,
                actorNombre: usuario?.usuario || 'Operador LAMDA',
                tipoEvento: 'TRAMOS_FLETE_SEGUIMIENTO_ACTUALIZADO',
                entidadAfectada: 'TRAMO_FLETE',
                payload: { tramos: tramosAct.map(t => ({ id: t.id, estado: t.estado_tramo, guia: t.numero_guia_remito })) }
            });
            return { tramos: tramosAct, resumen: resumirTramosFlete(tramosAct), solo_seguimiento: true };
        }

        await client.query(`DELETE FROM public.pool_flete_tramos WHERE campana_id = $1`, [camp.id]);

        const insertados = [];
        for (let i = 0; i < tramosInput.length; i++) {
            const t = tramosInput[i] || {};
            const nomTramo = String(t.nombre_tramo || `Tramo ${i + 1}`).trim();
            const modOp = ['EXPRESO_TERCERO', 'COMISIONISTA', 'FLOTA_PROPIA_LAMDA'].includes(String(t.modalidad_operativa || '').toUpperCase())
                ? String(t.modalidad_operativa).toUpperCase()
                : 'EXPRESO_TERCERO';
            const contr = ['PRODUCTOR', 'LAMDA_CON_RECUPERO', 'LAMDA_SERVICIO_PROPIO'].includes(String(t.contratante_pagador || '').toUpperCase())
                ? String(t.contratante_pagador).toUpperCase()
                : 'PRODUCTOR';
            const alic = [0, 10.5, 21].includes(Number(t.alicuota_iva)) ? Number(t.alicuota_iva) : 21;
            const montoNeto = Math.max(0, round2(Number(t.monto_neto || 0)));
            const seguroNeto = Math.max(0, round2(Number(t.seguro_valor_declarado_neto || 0)));
            const nomTransp = String(t.nombre_transporte || (modOp === 'FLOTA_PROPIA_LAMDA' ? 'Flota Propia LAMDA' : 'Transporte a confirmar')).trim();
            const est = ['PLANIFICADO', 'EN_TRANSITO', 'EN_CABECERA', 'COMPLETADO'].includes(String(t.estado_tramo || '').toUpperCase())
                ? String(t.estado_tramo).toUpperCase()
                : 'PLANIFICADO';

            const ins = await client.query(
                `INSERT INTO public.pool_flete_tramos (
                    campana_id, orden_tramo, nombre_tramo, modalidad_operativa, transportista_id,
                    nombre_transporte, origen_texto, destino_texto, contratante_pagador,
                    monto_neto, alicuota_iva, seguro_valor_declarado_neto,
                    numero_guia_remito, estado_tramo, observaciones
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
                 RETURNING *`,
                [
                    camp.id,
                    parseInt(t.orden_tramo, 10) || (i + 1),
                    nomTramo,
                    modOp,
                    t.transportista_id ? Number(t.transportista_id) : null,
                    nomTransp,
                    t.origen_texto ? String(t.origen_texto).trim() : null,
                    t.destino_texto ? String(t.destino_texto).trim() : null,
                    contr,
                    montoNeto,
                    alic,
                    seguroNeto,
                    t.numero_guia_remito ? String(t.numero_guia_remito).trim() : null,
                    est,
                    t.observaciones ? String(t.observaciones).trim() : null
                ]
            );
            insertados.push(ins.rows[0]);
        }

        const resumen = resumirTramosFlete(insertados);
        const cupoBase = Math.max(1, Number(camp.cupo_minimo_cajas || camp.cupo_maximo_cajas || 10));
        const fletePorCaja = round2(resumen.neto_total / cupoBase);

        // Sincronizar totales multi-tramo en la campaña y asegurar cotización consolidada aprobada si hay importe
        let cotAprobadaId = camp.cotizacion_flete_aprobada_id;
        if (insertados.length > 0 && resumen.neto_total > 0) {
            const descCons = insertados.map(x => `${x.nombre_tramo} (${x.nombre_transporte})`).join(' + ').slice(0, 180);
            const kgEst = round2(cupoBase * Number(camp.peso_bruto_caja_kg || camp.peso_neto_caja_kg || 10));
            const alicProm = resumen.neto_total > 0 ? round2((resumen.iva_total / resumen.neto_total) * 100) : 21;
            const cotExist = await client.query(
                `SELECT id FROM public.pool_flete_cotizaciones
                 WHERE campana_id = $1 AND nota_asistida LIKE 'MULTI_TRAMO:%'
                 ORDER BY id DESC LIMIT 1`,
                [camp.id]
            );
            if (cotExist.rowCount > 0) {
                const updCot = await client.query(
                    `UPDATE public.pool_flete_cotizaciones
                     SET nombre_transporte_snapshot = $2,
                         origen_direccion = $3,
                         destino_direccion = $4,
                         cajas_estimadas = $5,
                         kilos_totales_estimados = $6,
                         monto_neto = $7,
                         alicuota_iva = $8,
                         monto_total = $9,
                         incluye_seguro = $10,
                         estado = 'APROBADA',
                         nota_asistida = $11,
                         aprobada_at = NOW(),
                         updated_at = NOW()
                     WHERE id = $1
                     RETURNING id`,
                    [
                        cotExist.rows[0].id,
                        descCons,
                        insertados[0].origen_texto || camp.origen_texto || 'Origen Productor',
                        insertados[insertados.length - 1].destino_texto || 'Depósito LAMDA La Plata',
                        cupoBase,
                        kgEst,
                        resumen.neto_total,
                        [0, 10.5, 21].includes(alicProm) ? alicProm : 21,
                        resumen.final_total,
                        resumen.seguro_neto_total > 0,
                        `MULTI_TRAMO: ${insertados.length} tramo(s) consolidados`
                    ]
                );
                cotAprobadaId = updCot.rows[0].id;
            } else {
                await client.query(
                    `UPDATE public.pool_flete_cotizaciones SET estado = 'RECHAZADA', updated_at = NOW()
                     WHERE campana_id = $1 AND estado IN ('SOLICITADA','COTIZADA','APROBADA')`,
                    [camp.id]
                );
                const insCot = await client.query(
                    `INSERT INTO public.pool_flete_cotizaciones (
                        campana_id, transportista_id, nombre_transporte_snapshot, estado, origen_carga,
                        cargada_por_usuario_id, nota_asistida, origen_direccion, destino_direccion,
                        cajas_estimadas, kilos_totales_estimados, monto_neto, alicuota_iva, monto_total,
                        incluye_seguro, cotizada_at, aprobada_at, aprobada_por_usuario_id
                     ) VALUES ($1,$2,$3,'APROBADA','MANUAL_ASISTIDA_LAMDA',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW(),NOW(),$4)
                     RETURNING id`,
                    [
                        camp.id,
                        insertados[0].transportista_id || null,
                        descCons,
                        usuario?.id ? Number(usuario.id) : null,
                        `MULTI_TRAMO: ${insertados.length} tramo(s) consolidados`,
                        insertados[0].origen_texto || camp.origen_texto || 'Origen Productor',
                        insertados[insertados.length - 1].destino_texto || 'Depósito LAMDA La Plata',
                        cupoBase,
                        kgEst,
                        resumen.neto_total,
                        [0, 10.5, 21].includes(alicProm) ? alicProm : 21,
                        resumen.final_total,
                        resumen.seguro_neto_total > 0
                    ]
                );
                cotAprobadaId = insCot.rows[0].id;
            }
        }

        await client.query(
            `UPDATE public.pool_campanas
             SET flete_multitramo_neto_total = $2,
                 flete_multitramo_iva_total = $3,
                 flete_prorrateado_por_caja = $4,
                 cotizacion_flete_aprobada_id = COALESCE($5, cotizacion_flete_aprobada_id),
                 updated_at = NOW()
             WHERE id = $1`,
            [camp.id, resumen.neto_total, resumen.iva_total, fletePorCaja, cotAprobadaId]
        );

        await registrarEventoOla1(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'TRAMOS_FLETE_CONFIGURADOS',
            entidadAfectada: 'TRAMO_FLETE',
            payload: resumen
        });

        return { tramos: insertados, resumen, cotizacion_flete_aprobada_id: cotAprobadaId };
    });
}

// ============================================================================
// 3. MOTOR ECONÓMICO Y FISCAL DUAL (MODO A / MODO B + IVA 10,5% vs 21%)
// ============================================================================

const ESCALA_COMISION_LAMDA_DEFAULT = [
    { min_cajas: 1, max_cajas: 2, comision_pct: 10 },
    { min_cajas: 3, max_cajas: 5, comision_pct: 8 },
    { min_cajas: 6, max_cajas: null, comision_pct: 6 }
];

function normalizarEscalaVolumen(raw = []) {
    let arr = raw;
    if (typeof raw === 'string') {
        try { arr = JSON.parse(raw); } catch { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .map(item => ({
            min_cajas: parseInt(item?.min_cajas, 10) || 0,
            descuento_pct: round2(Math.min(40, Math.max(0, Number(item?.descuento_pct || 0))))
        }))
        .filter(item => item.min_cajas >= 2 && item.descuento_pct > 0)
        .sort((a, b) => a.min_cajas - b.min_cajas);
}

function normalizarEscalaComisionLamda(raw = []) {
    let arr = raw;
    if (typeof raw === 'string') {
        try { arr = JSON.parse(raw); } catch { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .map(item => ({
            min_cajas: Math.max(1, parseInt(item?.min_cajas, 10) || 1),
            max_cajas: item?.max_cajas !== null && item?.max_cajas !== undefined && item?.max_cajas !== ''
                ? Math.max(1, parseInt(item.max_cajas, 10) || 1)
                : null,
            comision_pct: round2(Math.min(40, Math.max(0, Number(item?.comision_pct ?? item?.valor ?? 0))))
        }))
        .sort((a, b) => a.min_cajas - b.min_cajas);
}

function resolverComisionPctParaCantidad(escalaComision, qty, fallbackPct = 8) {
    const norm = normalizarEscalaComisionLamda(escalaComision);
    if (norm.length === 0) return Number(fallbackPct || 0);
    const q = Math.max(1, parseInt(qty, 10) || 1);
    let elegida = norm[0].comision_pct;
    for (const tr of norm) {
        const cumpleMin = q >= tr.min_cajas;
        const cumpleMax = tr.max_cajas === null || q <= tr.max_cajas;
        if (cumpleMin && cumpleMax) return tr.comision_pct;
        if (cumpleMin) elegida = tr.comision_pct;
    }
    return elegida;
}

function normalizarAtencionProdVolumen(raw = []) {
    let arr = raw;
    if (typeof raw === 'string') {
        try { arr = JSON.parse(raw); } catch { arr = []; }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .map(item => ({
            min_cajas: parseInt(item?.min_cajas, 10) || 0,
            descuento_neto_pct: round2(Math.min(35, Math.max(0, Number(item?.descuento_neto_pct ?? item?.descuento_pct ?? 0))))
        }))
        .filter(item => item.min_cajas >= 2 && item.descuento_neto_pct > 0)
        .sort((a, b) => a.min_cajas - b.min_cajas);
}

function resolverDescuentoNetoProductorVolumen(atencionVol, qty) {
    const norm = normalizarAtencionProdVolumen(atencionVol);
    if (norm.length === 0) return 0;
    const q = Math.max(1, parseInt(qty, 10) || 1);
    let pct = 0;
    for (const tr of norm) {
        if (q >= tr.min_cajas) pct = tr.descuento_neto_pct;
    }
    return pct;
}

function labelTramoCajas(minC, maxC) {
    if (maxC === null || maxC === undefined) return `${minC}+ cajas`;
    if (Number(minC) === Number(maxC)) return `${minC} caja${Number(minC) === 1 ? '' : 's'}`;
    return `${minC} a ${maxC} cajas`;
}

/**
 * Calcula la estructura económica completa de Ola 1 con separación exacta de IVA
 * producto (ej. 10,5%) vs IVA logística/comisión (21%) y soporte de "Dos Bolsillos":
 * - Bolsillo Productor (opcional): atención por pago 100% anticipado + atención por volumen sobre su propio neto.
 * - Bolsillo LAMDA (opcional): escala de gestión LAMDA por volumen (ej. 1-2 cj 10%, 3-5 cj 8%, 6+ cj 6%).
 */
function calcularEstructuraEconomicaOla1({
    precioProdAnticipadoNeto,
    precioProdSenaNeto = null,
    precioProdArriboNeto = null,
    recargoSenaPorcentaje = 4,
    recargoArriboPorcentaje = 8,
    pesoNetoCajaKg = 10,
    alicuotaIvaProducto = 10.5,
    tramosFlete = [],
    fleteTotalNeto = 0,
    alicuotaIvaFleteDefault = 21,
    cupoBaseProrrateoCajas = 10,
    comisionPorcentaje = 8,
    comisionMinimaPorCaja = 0,
    modoFacturacion = 'MODO_A_FACTURA_UNICA_PRODUCTOR',
    habilitarAnticipado = true,
    habilitarSena = true,
    habilitarArribo = true,
    usarEscalaComisionLamda = false,
    escalaComisionLamda = [],
    atencionProdAnticipadoPct = 0,
    atencionProdVolumen = []
}) {
    const pesoKg = Number(pesoNetoCajaKg || 0);
    const cupo = Math.max(1, parseInt(cupoBaseProrrateoCajas, 10) || 1);
    const ivaProdPct = Number(alicuotaIvaProducto);
    const comPctBase = Number(comisionPorcentaje || 0);
    const comMin = Number(comisionMinimaPorCaja || 0);
    const modoNorm = modoFacturacion === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        ? 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        : 'MODO_A_FACTURA_UNICA_PRODUCTOR';

    const atAntPct = Math.min(35, Math.max(0, round2(Number(atencionProdAnticipadoPct || 0))));
    const atProdVolNorm = normalizarAtencionProdVolumen(atencionProdVolumen);
    const escalaComNorm = normalizarEscalaComisionLamda(escalaComisionLamda);
    const usarEscala = Boolean(usarEscalaComisionLamda) && escalaComNorm.length > 0;
    const comPct = usarEscala ? resolverComisionPctParaCantidad(escalaComNorm, 1, comPctBase) : comPctBase;

    const pBaseIn = Number(precioProdAnticipadoNeto || 0);
    if (pBaseIn <= 0) throw crearErrorHttp(400, 'El precio neto del productor (escalón base) debe ser mayor a 0.');
    if (pesoKg <= 0) throw crearErrorHttp(400, 'El peso neto por caja en kg debe ser mayor a 0.');
    if (![0, 10.5, 21].includes(ivaProdPct)) throw crearErrorHttp(400, 'La alícuota de IVA del producto debe ser 0%, 10,5% o 21%.');
    if (comPct < 0 || comMin < 0) throw crearErrorHttp(400, 'La comisión no puede ser negativa.');

    let pAnt, pSena, pArribo;
    if (atAntPct > 0 && !(precioProdSenaNeto && Number(precioProdSenaNeto) > 0)) {
        // Dos Bolsillos: el productor declara su neto estándar (Seña) y una atención % sobre su neto si pagan 100% anticipado
        pSena = round2(pBaseIn);
        pAnt = round2(pSena * (1 - atAntPct / 100));
        pArribo = precioProdArriboNeto && Number(precioProdArriboNeto) > 0
            ? round2(Number(precioProdArriboNeto))
            : round2(pSena * (1 + Number(recargoArriboPorcentaje) / 200));
    } else {
        pAnt = round2(pBaseIn);
        pSena = precioProdSenaNeto && Number(precioProdSenaNeto) > 0
            ? round2(Number(precioProdSenaNeto))
            : round2(pAnt * (1 + Number(recargoSenaPorcentaje) / 100));
        pArribo = precioProdArriboNeto && Number(precioProdArriboNeto) > 0
            ? round2(Number(precioProdArriboNeto))
            : round2(pAnt * (1 + Number(recargoArriboPorcentaje) / 100));
    }

    if (pSena < pAnt) throw crearErrorHttp(400, 'El escalón con Seña no puede ser menor al escalón Pago Anticipado.');
    if (pArribo < pSena) throw crearErrorHttp(400, 'El escalón Pago al Arribo no puede ser menor al escalón Reserva con Seña.');

    const resumenTramos = Array.isArray(tramosFlete) && tramosFlete.length > 0
        ? resumirTramosFlete(tramosFlete)
        : (() => {
            const fNeto = Math.max(0, round2(Number(fleteTotalNeto || 0)));
            const fAlic = [0, 10.5, 21].includes(Number(alicuotaIvaFleteDefault)) ? Number(alicuotaIvaFleteDefault) : 21;
            const fIva = round2(fNeto * (fAlic / 100));
            return {
                cantidad_tramos: fNeto > 0 ? 1 : 0,
                neto_total: fNeto,
                iva_total: fIva,
                final_total: round2(fNeto + fIva),
                seguro_neto_total: 0,
                neto_a_cargo_productor: fNeto,
                neto_a_cargo_lamda: 0
            };
        })();

    const fleteNetoCaja = round2(resumenTramos.neto_total / cupo);
    const fleteIvaCaja = round2(resumenTramos.iva_total / cupo);
    const fleteFinalCaja = round2(fleteNetoCaja + fleteIvaCaja);

    const calcEscalon = (prodNetoCaja, comPctOverride = comPct) => {
        const prodIvaCaja = round2(prodNetoCaja * (ivaProdPct / 100));
        const prodFinalCaja = round2(prodNetoCaja + prodIvaCaja);

        const comPctCalc = round2((prodNetoCaja * comPctOverride) / 100);
        const comNetaCaja = round2(Math.max(comPctCalc, comMin));
        const comIvaCaja = round2(comNetaCaja * 0.21);
        const comFinalCaja = round2(comNetaCaja + comIvaCaja);

        const clienteFinalCaja = round2(prodFinalCaja + fleteFinalCaja + comFinalCaja);
        const clienteFinalKg = round2(clienteFinalCaja / pesoKg);

        const ingenuaFinalCaja = round2((prodNetoCaja + fleteNetoCaja + comNetaCaja) * (1 + ivaProdPct / 100));
        const diferencialFiscalIvaCaja = round2(clienteFinalCaja - ingenuaFinalCaja);

        const netosRealesCaja = round2(prodNetoCaja + fleteNetoCaja + comNetaCaja);
        const ivaTotalRealCaja = round2(prodIvaCaja + fleteIvaCaja + comIvaCaja);

        let factProdNeto, factProdIva, factProdFinal, factLamdaNeto, factLamdaIva, factLamdaFinal;
        if (modoNorm === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA') {
            factProdNeto = prodNetoCaja;
            factProdIva = prodIvaCaja;
            factProdFinal = prodFinalCaja;
            factLamdaNeto = round2(fleteNetoCaja + comNetaCaja);
            factLamdaIva = round2(fleteIvaCaja + comIvaCaja);
            factLamdaFinal = round2(clienteFinalCaja - factProdFinal);
        } else {
            factProdFinal = clienteFinalCaja;
            factProdNeto = round2(clienteFinalCaja / (1 + ivaProdPct / 100));
            factProdIva = round2(factProdFinal - factProdNeto);
            factLamdaNeto = 0;
            factLamdaIva = 0;
            factLamdaFinal = 0;
        }

        return {
            productor_neto_caja: prodNetoCaja,
            productor_iva_caja: prodIvaCaja,
            productor_final_caja: prodFinalCaja,
            flete_neto_caja: fleteNetoCaja,
            flete_iva_caja: fleteIvaCaja,
            flete_final_caja: fleteFinalCaja,
            comision_pct_aplicada: comPctOverride,
            comision_neta_caja: comNetaCaja,
            comision_iva_caja: comIvaCaja,
            comision_final_caja: comFinalCaja,
            netos_reales_caja: netosRealesCaja,
            iva_real_caja: ivaTotalRealCaja,
            diferencial_fiscal_iva_caja: diferencialFiscalIvaCaja,
            cliente_neto_caja: modoNorm === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' ? netosRealesCaja : factProdNeto,
            cliente_neto_kg: round2((modoNorm === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' ? netosRealesCaja : factProdNeto) / pesoKg),
            cliente_final_caja: clienteFinalCaja,
            cliente_final_kg: clienteFinalKg,
            factura_productor_neto_caja: factProdNeto,
            factura_productor_iva_caja: factProdIva,
            factura_productor_final_caja: factProdFinal,
            factura_lamda_comprador_neto_caja: factLamdaNeto,
            factura_lamda_comprador_iva_caja: factLamdaIva,
            factura_lamda_comprador_final_caja: factLamdaFinal
        };
    };

    const escAnt = calcEscalon(pAnt, comPct);
    const escSena = calcEscalon(pSena, comPct);
    const escArr = calcEscalon(pArribo, comPct);

    // Tabla de precios consolidados por tramo (uniendo ambos bolsillos sin mezclarlos)
    const tablaPreciosPorTramo = [];
    if (usarEscala || atProdVolNorm.length > 0) {
        const cortesMin = new Set([1]);
        if (usarEscala) escalaComNorm.forEach(t => cortesMin.add(t.min_cajas));
        atProdVolNorm.forEach(t => cortesMin.add(t.min_cajas));
        const ordenCortes = Array.from(cortesMin).sort((a, b) => a - b);

        for (let i = 0; i < ordenCortes.length; i++) {
            const minC = ordenCortes[i];
            const maxC = i < ordenCortes.length - 1 ? ordenCortes[i + 1] - 1 : null;
            const cPctTr = usarEscala ? resolverComisionPctParaCantidad(escalaComNorm, minC, comPct) : comPct;
            const dProdPct = resolverDescuentoNetoProductorVolumen(atProdVolNorm, minC);
            const pAntTr = round2(pAnt * (1 - dProdPct / 100));
            const pSenaTr = round2(pSena * (1 - dProdPct / 100));
            const pArrTr = round2(pArribo * (1 - dProdPct / 100));
            const calcAntTr = calcEscalon(pAntTr, cPctTr);
            const calcSenaTr = calcEscalon(pSenaTr, cPctTr);
            const calcArrTr = calcEscalon(pArrTr, cPctTr);
            const ahorroVsBase = Math.max(0, round2(escSena.cliente_final_caja - calcSenaTr.cliente_final_caja));
            const ahorroPct = escSena.cliente_final_caja > 0
                ? round2((ahorroVsBase / escSena.cliente_final_caja) * 100)
                : 0;

            tablaPreciosPorTramo.push({
                min_cajas: minC,
                max_cajas: maxC,
                label: labelTramoCajas(minC, maxC),
                comision_lamda_pct: cPctTr,
                descuento_prod_neto_pct: dProdPct,
                productor_neto_caja_sena: pSenaTr,
                cliente_final_caja_anticipado: calcAntTr.cliente_final_caja,
                cliente_final_caja_sena: calcSenaTr.cliente_final_caja,
                cliente_final_caja_arribo: calcArrTr.cliente_final_caja,
                ahorro_vs_1_caja_sena: ahorroVsBase,
                ahorro_pct_sena: ahorroPct,
                factura_productor_final_caja: calcSenaTr.factura_productor_final_caja,
                factura_lamda_comprador_final_caja: calcSenaTr.factura_lamda_comprador_final_caja
            });
        }
    }

    return {
        modo_facturacion_pool: modoNorm,
        alicuota_iva_producto: ivaProdPct,
        peso_neto_caja_kg: pesoKg,
        cupo_base_prorrateo_cajas: cupo,
        comision_porcentaje: comPct,
        comision_minima_por_caja: comMin,
        usar_escala_comision_lamda: usarEscala,
        escala_comision_lamda_json: usarEscala ? escalaComNorm : [],
        atencion_prod_anticipado_pct: atAntPct,
        atencion_prod_volumen_json: atProdVolNorm,
        habilitar_escalon_anticipo: Boolean(habilitarAnticipado),
        habilitar_escalon_sena: Boolean(habilitarSena),
        habilitar_escalon_arribo: Boolean(habilitarArribo),
        flete_resumen: resumenTramos,
        flete_prorrateado_por_caja: fleteNetoCaja,
        diferencial_fiscal_iva_caja: escSena.diferencial_fiscal_iva_caja,
        escalon_anticipado: escAnt,
        escalon_sena: escSena,
        escalon_arribo: escArr,
        tabla_precios_por_tramo: tablaPreciosPorTramo
    };
}

/**
 * Calcula los beneficios dinámicos (preventa primeras cajas + escala volumen)
 * y el desglose fiscal exacto (Modo A o Modo B) para una reserva concreta.
 * Soporta ambos modos:
 *  - Motor "Dos Bolsillos" (usar_escala_comision_lamda o atenciones del productor activas):
 *    la escala de gestión LAMDA jamás erosiona el neto del productor.
 *  - Compatibilidad Legacy (cuando no se activan Dos Bolsillos).
 */
function calcularPrecioOrdenConBeneficios(camp, {
    modalidadPago = 'RESERVA_CON_SENA',
    cantidadCajas = 1,
    cajasReservadasAntesDeEstaOrden = 0
}) {
    const qty = Math.max(1, parseInt(cantidadCajas, 10) || 1);
    const prevCajas = Math.max(0, parseInt(cajasReservadasAntesDeEstaOrden, 10) || 0);
    const modNorm = String(modalidadPago || 'RESERVA_CON_SENA').toUpperCase();

    const usarEscalaLamda = Boolean(camp.usar_escala_comision_lamda) && normalizarEscalaComisionLamda(camp.escala_comision_lamda_json).length > 0;
    const atProdVolNorm = normalizarAtencionProdVolumen(camp.atencion_prod_volumen_json);
    const atProdAntPct = Number(camp.atencion_prod_anticipado_pct || 0);
    const usaDosBolsillos = usarEscalaLamda || atProdVolNorm.length > 0 || atProdAntPct > 0;

    let pUnitFinalBase = Number(camp.precio_plano_final_caja || 0);
    let pUnitNetoBase = Number(camp.precio_plano_neto_caja || 0);
    let comCaja = Number(camp.comision_neta_por_caja || 0);
    let escalonNombre = 'RESERVA_CON_SENA';

    if (modNorm === 'PAGO_ANTICIPADO_TOTAL') {
        escalonNombre = 'ANTICIPADO_TOTAL';
        pUnitNetoBase = Number(camp.precio_anticipado_neto_caja || camp.precio_plano_neto_caja || 0);
        pUnitFinalBase = Number(camp.precio_anticipado_final_caja || camp.precio_plano_final_caja || 0);
        comCaja = Number(camp.comision_anticipado_neta_caja || camp.comision_neta_por_caja || 0);
    } else if (modNorm === 'RESERVA_CON_SENA') {
        escalonNombre = 'RESERVA_CON_SENA';
        pUnitNetoBase = Number(camp.precio_sena_neto_caja || camp.precio_plano_neto_caja || 0);
        pUnitFinalBase = Number(camp.precio_sena_final_caja || camp.precio_plano_final_caja || 0);
        comCaja = Number(camp.comision_sena_neta_caja || camp.comision_neta_por_caja || 0);
    } else {
        escalonNombre = 'PAGO_AL_ARRIBO';
        pUnitNetoBase = Number(camp.precio_arribo_neto_caja || camp.precio_plano_neto_caja || 0);
        pUnitFinalBase = Number(camp.precio_arribo_final_caja || camp.precio_plano_final_caja || 0);
        comCaja = Number(camp.comision_arribo_neta_caja || camp.comision_neta_por_caja || 0);
    }

    const modoFact = camp.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        ? 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
        : 'MODO_A_FACTURA_UNICA_PRODUCTOR';
    const ivaProdPct = Number(camp.alicuota_iva_producto ?? 21);
    const dfJson = (camp.desglose_fiscal_json && typeof camp.desglose_fiscal_json === 'object') ? camp.desglose_fiscal_json : {};
    const escKey = modNorm === 'PAGO_ANTICIPADO_TOTAL'
        ? 'escalon_anticipado'
        : (modNorm === 'RESERVA_CON_SENA' ? 'escalon_sena' : 'escalon_arribo');
    const escInfo = dfJson[escKey] || null;

    // 1. Preventa primeras cajas ("Butacas de lanzamiento")
    const cupoPrev = Math.max(0, parseInt(camp.preventa_primeras_cajas_cupo || 0, 10));
    const dtoPrevPct = Math.max(0, Math.min(40, Number(camp.preventa_primeras_cajas_descuento_pct || 0)));
    const dispPrev = Math.max(0, cupoPrev - prevCajas);
    const cajasConPrev = (cupoPrev > 0 && dtoPrevPct > 0) ? Math.min(qty, dispPrev) : 0;

    if (usaDosBolsillos) {
        // BOLSILLO 1: Productor (100% independiente de la comisión LAMDA)
        const prodNetoBaseMod = Number(
            modNorm === 'PAGO_ANTICIPADO_TOTAL'
                ? (camp.precio_prod_anticipado_neto || camp.precio_productor_neto_caja || escInfo?.productor_neto_caja || 0)
                : (modNorm === 'RESERVA_CON_SENA'
                    ? (camp.precio_prod_sena_neto || camp.precio_productor_neto_caja || escInfo?.productor_neto_caja || 0)
                    : (camp.precio_prod_arribo_neto || camp.precio_productor_neto_caja || escInfo?.productor_neto_caja || 0))
        );
        const dtoProdVolPct = resolverDescuentoNetoProductorVolumen(atProdVolNorm, qty);
        const prodNetoCaja = round2(prodNetoBaseMod * (1 - dtoProdVolPct / 100));
        const prodIvaCaja = round2(prodNetoCaja * (ivaProdPct / 100));
        const prodFinalCaja = round2(prodNetoCaja + prodIvaCaja);

        // BOLSILLO 2: Flete fijo por caja + Comisión LAMDA según tramo de cantidad
        const fleteNetoCaja = escInfo ? Number(escInfo.flete_neto_caja || 0) : Number(camp.flete_prorrateado_por_caja || 0);
        const fleteIvaCaja = escInfo ? Number(escInfo.flete_iva_caja || round2(fleteNetoCaja * 0.21)) : round2(fleteNetoCaja * 0.21);

        const comPctQty = usarEscalaLamda
            ? resolverComisionPctParaCantidad(camp.escala_comision_lamda_json, qty, Number(camp.comision_valor || 8))
            : Number(camp.comision_valor || 8);
        const comMinCaja = Number(camp.comision_minima_por_caja || 0);
        const comNetaCajaQty = round2(Math.max(round2((prodNetoCaja * comPctQty) / 100), comMinCaja));

        let ahorroPrevNetoCom = 0;
        if (cajasConPrev > 0 && dtoPrevPct > 0) {
            const ahorroPrevFinalDeseado = round2((cajasConPrev * pUnitFinalBase) * (dtoPrevPct / 100));
            const maxComNetoOrden = round2(qty * comNetaCajaQty);
            if (camp.preventa_absorbe_comision_lamda !== false) {
                ahorroPrevNetoCom = Math.min(maxComNetoOrden, round2(ahorroPrevFinalDeseado / 1.21));
            }
        }
        const comNetaOrdTotal = round2(Math.max(0, qty * comNetaCajaQty - ahorroPrevNetoCom));
        const comIvaOrdTotal = round2(comNetaOrdTotal * 0.21);
        const comNetaCajaEfectiva = round2(comNetaOrdTotal / qty);

        const prodNetoOrd = round2(qty * prodNetoCaja);
        const prodIvaOrd = round2(qty * prodIvaCaja);
        const prodFinalOrd = round2(prodNetoOrd + prodIvaOrd);

        const lamdaNetoOrd = round2(qty * fleteNetoCaja + comNetaOrdTotal);
        const lamdaIvaOrd = round2(qty * fleteIvaCaja + comIvaOrdTotal);
        const lamdaFinalOrd = round2(lamdaNetoOrd + lamdaIvaOrd);

        const totalFinal = round2(prodFinalOrd + lamdaFinalOrd);
        const totalBaseAncla = round2(qty * pUnitFinalBase);
        const ahorroTotal = Math.max(0, round2(totalBaseAncla - totalFinal));
        const dtoVolPctEfectivo = totalBaseAncla > 0 ? round2((ahorroTotal / totalBaseAncla) * 100) : 0;
        const pUnitFinalEfectivo = round2(totalFinal / qty);

        let factProdNeto, factProdIva, factProdFinal, factLamdaNeto, factLamdaIva, factLamdaFinal;
        if (modoFact === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA') {
            factProdNeto = prodNetoOrd;
            factProdIva = prodIvaOrd;
            factProdFinal = prodFinalOrd;
            factLamdaNeto = lamdaNetoOrd;
            factLamdaIva = lamdaIvaOrd;
            factLamdaFinal = lamdaFinalOrd;
        } else {
            factProdFinal = totalFinal;
            factProdNeto = round2(totalFinal / (1 + ivaProdPct / 100));
            factProdIva = round2(factProdFinal - factProdNeto);
            factLamdaNeto = 0;
            factLamdaIva = 0;
            factLamdaFinal = 0;
        }

        const totalNeto = modoFact === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
            ? round2(prodNetoOrd + lamdaNetoOrd)
            : factProdNeto;
        const pUnitNetoEfectivo = round2(totalNeto / qty);

        return {
            escalon_precio_nombre: escalonNombre,
            cantidad_cajas: qty,
            precio_base_unitario_neto: pUnitNetoBase,
            precio_base_unitario_final: pUnitFinalBase,
            precio_unitario_neto: pUnitNetoEfectivo,
            precio_unitario_final: pUnitFinalEfectivo,
            total_neto: totalNeto,
            total_final: totalFinal,
            comision_pct_lamda_aplicada: comPctQty,
            comision_neta_lamda_caja: comNetaCajaEfectiva,
            descuento_productor_neto_pct: dtoProdVolPct,
            cajas_con_beneficio_preventa: cajasConPrev,
            descuento_preventa_pct: cajasConPrev > 0 ? dtoPrevPct : 0,
            descuento_volumen_pct: dtoVolPctEfectivo,
            ahorro_beneficios_total: ahorroTotal,
            modo_facturacion_aplicado: modoFact,
            monto_facturable_productor_neto: factProdNeto,
            monto_facturable_productor_iva: factProdIva,
            monto_facturable_productor_final: factProdFinal,
            monto_facturable_lamda_neto: factLamdaNeto,
            monto_facturable_lamda_iva: factLamdaIva,
            monto_facturable_lamda_final: factLamdaFinal
        };
    }

    // RAMA LEGACY (100% compatible con suites Ola 1 existentes)
    const totalBaseFinal = round2(qty * pUnitFinalBase);
    const totalBaseNeto = round2(qty * pUnitNetoBase);

    const escala = normalizarEscalaVolumen(camp.escala_volumen_json);
    let dtoVolPct = 0;
    for (const tr of escala) {
        if (qty >= tr.min_cajas) dtoVolPct = tr.descuento_pct;
    }

    const montoPrevAhorro = cajasConPrev > 0 ? round2((cajasConPrev * pUnitFinalBase) * (dtoPrevPct / 100)) : 0;
    const subtotalPostPrev = round2(totalBaseFinal - montoPrevAhorro);
    const montoVolAhorro = dtoVolPct > 0 ? round2(subtotalPostPrev * (dtoVolPct / 100)) : 0;
    const ahorroBruto = round2(montoPrevAhorro + montoVolAhorro);
    const maxAhorro = round2(totalBaseFinal * 0.40);
    const ahorroTotal = Math.min(ahorroBruto, maxAhorro);

    const totalFinal = round2(totalBaseFinal - ahorroTotal);
    const factorDto = totalBaseFinal > 0 ? (totalFinal / totalBaseFinal) : 1;
    const pUnitFinalEfectivo = round2(totalFinal / qty);
    const totalNeto = round2(totalBaseNeto * factorDto);
    const pUnitNetoEfectivo = round2(totalNeto / qty);

    let factProdNeto, factProdIva, factProdFinal, factLamdaNeto, factLamdaIva, factLamdaFinal;
    if (modoFact === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA' && escInfo && Number(escInfo.factura_productor_final_caja) > 0) {
        const baseLamdaFinal = round2(qty * Number(escInfo.factura_lamda_comprador_final_caja || 0));
        const baseLamdaNeto = round2(qty * Number(escInfo.factura_lamda_comprador_neto_caja || 0));
        factLamdaFinal = Math.min(totalFinal, baseLamdaFinal);
        factLamdaNeto = baseLamdaFinal > 0 ? round2(baseLamdaNeto * (factLamdaFinal / baseLamdaFinal)) : 0;
        factLamdaIva = round2(factLamdaFinal - factLamdaNeto);

        factProdFinal = round2(totalFinal - factLamdaFinal);
        factProdNeto = round2(factProdFinal / (1 + ivaProdPct / 100));
        factProdIva = round2(factProdFinal - factProdNeto);
    } else if (modoFact === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA') {
        const fleteNetoOrd = round2(qty * Number(camp.flete_prorrateado_por_caja || 0));
        const comNetaOrd = round2(qty * comCaja);
        factLamdaNeto = round2(fleteNetoOrd + comNetaOrd);
        factLamdaIva = round2(factLamdaNeto * 0.21);
        factLamdaFinal = Math.min(totalFinal, round2(factLamdaNeto + factLamdaIva));
        factProdFinal = round2(totalFinal - factLamdaFinal);
        factProdNeto = round2(factProdFinal / (1 + ivaProdPct / 100));
        factProdIva = round2(factProdFinal - factProdNeto);
    } else {
        factProdFinal = totalFinal;
        factProdNeto = round2(totalFinal / (1 + ivaProdPct / 100));
        factProdIva = round2(factProdFinal - factProdNeto);
        factLamdaNeto = 0;
        factLamdaIva = 0;
        factLamdaFinal = 0;
    }

    return {
        escalon_precio_nombre: escalonNombre,
        cantidad_cajas: qty,
        precio_base_unitario_neto: pUnitNetoBase,
        precio_base_unitario_final: pUnitFinalBase,
        precio_unitario_neto: pUnitNetoEfectivo,
        precio_unitario_final: pUnitFinalEfectivo,
        total_neto: totalNeto,
        total_final: totalFinal,
        comision_neta_lamda_caja: comCaja,
        cajas_con_beneficio_preventa: cajasConPrev,
        descuento_preventa_pct: cajasConPrev > 0 ? dtoPrevPct : 0,
        descuento_volumen_pct: dtoVolPct,
        ahorro_beneficios_total: ahorroTotal,
        modo_facturacion_aplicado: modoFact,
        monto_facturable_productor_neto: factProdNeto,
        monto_facturable_productor_iva: factProdIva,
        monto_facturable_productor_final: factProdFinal,
        monto_facturable_lamda_neto: factLamdaNeto,
        monto_facturable_lamda_iva: factLamdaIva,
        monto_facturable_lamda_final: factLamdaFinal
    };
}

/**
 * Guarda desde la Torre LAMDA la configuración económica y operativa completa de Ola 1.
 */
async function guardarConfiguracionEconomicaOla1(db, campanaId, payload = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const cRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = cRes.rows[0];
        if (camp.snapshot_congelado_at) {
            throw crearErrorHttp(409, 'La campaña ya tiene snapshot congelado; solo podés editar visibilidad operativa.');
        }

        const tramos = await listarTramosFleteCampana(client, camp.id);
        const fleteNetoFallback = payload.flete_total_neto !== undefined
            ? Number(payload.flete_total_neto)
            : (camp.cotizacion_flete_aprobada_id
                ? Number((await client.query(`SELECT monto_neto FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id])).rows[0]?.monto_neto || 0)
                : 0);

        const cupoMin = parseInt(payload.cupo_minimo_cajas ?? camp.cupo_minimo_cajas, 10) || 1;
        const cupoMax = payload.cupo_maximo_cajas !== undefined
            ? (payload.cupo_maximo_cajas ? parseInt(payload.cupo_maximo_cajas, 10) : null)
            : camp.cupo_maximo_cajas;
        const cupoBaseProrrateo = parseInt(payload.cupo_base_prorrateo_cajas || cupoMin, 10) || cupoMin;

        const modoFact = payload.modo_facturacion_pool === 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
            ? 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA'
            : 'MODO_A_FACTURA_UNICA_PRODUCTOR';

        const reglaSena = ['AL_COMPLETAR_CUPO', 'CONTRA_GUIA_TRANSPORTE', 'INMEDIATA_NIVEL_2'].includes(String(payload.regla_activacion_sena || '').toUpperCase())
            ? String(payload.regla_activacion_sena).toUpperCase()
            : (camp.regla_activacion_sena || 'AL_COMPLETAR_CUPO');

        const visibilidad = ['ENSAYO_PRIVADO', 'SOLO_PILOTO', 'GENERAL'].includes(String(payload.visibilidad_campana || '').toUpperCase())
            ? String(payload.visibilidad_campana).toUpperCase()
            : (camp.visibilidad_campana || 'GENERAL');

        const habAnt = payload.habilitar_escalon_anticipo !== undefined ? Boolean(payload.habilitar_escalon_anticipo) : Boolean(camp.habilitar_escalon_anticipo);
        const habSena = payload.habilitar_escalon_sena !== undefined ? Boolean(payload.habilitar_escalon_sena) : Boolean(camp.habilitar_escalon_sena);
        const habArr = payload.habilitar_escalon_arribo !== undefined ? Boolean(payload.habilitar_escalon_arribo) : Boolean(camp.habilitar_escalon_arribo);
        if (!habAnt && !habSena && !habArr) {
            throw crearErrorHttp(400, 'Debés habilitar al menos un escalón de pago.');
        }

        const usarEscalaComIn = payload.usar_escala_comision_lamda !== undefined
            ? Boolean(payload.usar_escala_comision_lamda)
            : Boolean(camp.usar_escala_comision_lamda);
        const escalaComIn = payload.escala_comision_lamda_json !== undefined
            ? payload.escala_comision_lamda_json
            : camp.escala_comision_lamda_json;
        const atProdAntIn = payload.atencion_prod_anticipado_pct !== undefined
            ? Number(payload.atencion_prod_anticipado_pct || 0)
            : Number(camp.atencion_prod_anticipado_pct || 0);
        const atProdVolIn = payload.atencion_prod_volumen_json !== undefined
            ? payload.atencion_prod_volumen_json
            : camp.atencion_prod_volumen_json;

        const calc = calcularEstructuraEconomicaOla1({
            precioProdAnticipadoNeto: payload.precio_prod_anticipado_neto ?? payload.precio_productor_neto_caja ?? camp.precio_prod_anticipado_neto ?? camp.precio_productor_neto_caja,
            precioProdSenaNeto: payload.precio_prod_sena_neto !== undefined && payload.precio_prod_sena_neto !== '' ? Number(payload.precio_prod_sena_neto) : camp.precio_prod_sena_neto,
            precioProdArriboNeto: payload.precio_prod_arribo_neto !== undefined && payload.precio_prod_arribo_neto !== '' ? Number(payload.precio_prod_arribo_neto) : camp.precio_prod_arribo_neto,
            recargoSenaPorcentaje: payload.recargo_sena_porcentaje ?? 4,
            recargoArriboPorcentaje: payload.recargo_arribo_porcentaje ?? 8,
            pesoNetoCajaKg: payload.peso_neto_caja_kg ?? camp.peso_neto_caja_kg,
            alicuotaIvaProducto: payload.alicuota_iva_producto ?? camp.alicuota_iva_producto,
            tramosFlete: tramos,
            fleteTotalNeto: fleteNetoFallback,
            alicuotaIvaFleteDefault: payload.alicuota_iva_flete_default ?? 21,
            cupoBaseProrrateoCajas: cupoBaseProrrateo,
            comisionPorcentaje: payload.comision_porcentaje ?? payload.comision_valor ?? camp.comision_valor ?? 8,
            comisionMinimaPorCaja: payload.comision_minima_por_caja ?? camp.comision_minima_por_caja ?? 0,
            modoFacturacion: modoFact,
            habilitarAnticipado: habAnt,
            habilitarSena: habSena,
            habilitarArribo: habArr,
            usarEscalaComisionLamda: usarEscalaComIn,
            escalaComisionLamda: escalaComIn,
            atencionProdAnticipadoPct: atProdAntIn,
            atencionProdVolumen: atProdVolIn
        });

        const pctSena = Math.min(95, Math.max(5, Number(payload.porcentaje_sena ?? camp.porcentaje_sena ?? 50)));
        const prevCupo = Math.max(0, parseInt(payload.preventa_primeras_cajas_cupo ?? camp.preventa_primeras_cajas_cupo ?? 0, 10));
        const prevDto = Math.min(40, Math.max(0, round2(Number(payload.preventa_primeras_cajas_descuento_pct ?? camp.preventa_primeras_cajas_descuento_pct ?? 0))));
        const escalaVol = normalizarEscalaVolumen(payload.escala_volumen_json !== undefined ? payload.escala_volumen_json : camp.escala_volumen_json);

        // El precio ancla V1 queda alineado al primer escalón habilitado (priorizando Anticipado > Seña > Arribo)
        const escRef = habAnt ? calc.escalon_anticipado : (habSena ? calc.escalon_sena : calc.escalon_arribo);

        const upd = await client.query(
            `UPDATE public.pool_campanas
             SET visibilidad_campana = $2,
                 es_ensayo = $3,
                 modo_facturacion_pool = $4,
                 regla_activacion_sena = $5,
                 habilitar_escalon_anticipo = $6,
                 habilitar_escalon_sena = $7,
                 habilitar_escalon_arribo = $8,
                 cupo_minimo_cajas = $9,
                 cupo_maximo_cajas = $10,
                 alicuota_iva_producto = $11,
                 porcentaje_sena = $12,
                 plazo_horas_subir_comprobante = COALESCE($13, plazo_horas_subir_comprobante),
                 plazo_horas_pagar_saldo_arribo = COALESCE($14, plazo_horas_pagar_saldo_arribo),
                 flete_multitramo_neto_total = $15,
                 flete_multitramo_iva_total = $16,
                 flete_prorrateado_por_caja = $17,
                 diferencial_fiscal_iva_caja = $18,
                 desglose_fiscal_json = $19::jsonb,
                 comision_tipo = 'PORCENTAJE',
                 comision_valor = $20,
                 comision_minima_por_caja = $21,
                 precio_productor_neto_caja = $22,
                 precio_prod_anticipado_neto = $22,
                 precio_prod_sena_neto = $23,
                 precio_prod_arribo_neto = $24,
                 comision_neta_por_caja = $25,
                 comision_anticipado_neta_caja = $26,
                 comision_sena_neta_caja = $27,
                 comision_arribo_neta_caja = $28,
                 precio_plano_neto_caja = $29,
                 precio_plano_neto_kg = $30,
                 precio_plano_final_caja = $31,
                 precio_plano_final_kg = $32,
                 precio_anticipado_neto_caja = $33,
                 precio_anticipado_final_caja = $34,
                 precio_anticipado_final_kg = $35,
                 precio_sena_neto_caja = $36,
                 precio_sena_final_caja = $37,
                 precio_sena_final_kg = $38,
                 precio_arribo_neto_caja = $39,
                 precio_arribo_final_caja = $40,
                 precio_arribo_final_kg = $41,
                 preventa_primeras_cajas_cupo = $42,
                 preventa_primeras_cajas_descuento_pct = $43,
                 escala_volumen_json = $44::jsonb,
                 atencion_prod_anticipado_pct = $48,
                 atencion_prod_volumen_json = $49::jsonb,
                 usar_escala_comision_lamda = $50,
                 escala_comision_lamda_json = $51::jsonb,
                 estado = CASE WHEN estado IN ('BORRADOR','EN_CARGA_PRODUCTOR','EN_COTIZACION_FLETE') THEN 'EN_REVISION_LAMDA' ELSE estado END,
                 fecha_corte_efectiva = COALESCE($45, fecha_corte_efectiva),
                 fecha_llegada_estimada = COALESCE($46, fecha_llegada_estimada),
                 fecha_salida_comprometida = COALESCE($47, fecha_salida_comprometida),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [
                camp.id,
                visibilidad,
                visibilidad === 'ENSAYO_PRIVADO',
                modoFact,
                reglaSena,
                habAnt,
                habSena,
                habArr,
                cupoMin,
                cupoMax,
                calc.alicuota_iva_producto,
                pctSena,
                payload.plazo_horas_subir_comprobante ? parseInt(payload.plazo_horas_subir_comprobante, 10) : null,
                payload.plazo_horas_pagar_saldo_arribo ? parseInt(payload.plazo_horas_pagar_saldo_arribo, 10) : null,
                calc.flete_resumen.neto_total,
                calc.flete_resumen.iva_total,
                calc.flete_prorrateado_por_caja,
                calc.diferencial_fiscal_iva_caja,
                JSON.stringify(calc),
                calc.comision_porcentaje,
                calc.comision_minima_por_caja,
                calc.escalon_anticipado.productor_neto_caja,
                calc.escalon_sena.productor_neto_caja,
                calc.escalon_arribo.productor_neto_caja,
                escRef.comision_neta_caja,
                calc.escalon_anticipado.comision_neta_caja,
                calc.escalon_sena.comision_neta_caja,
                calc.escalon_arribo.comision_neta_caja,
                escRef.cliente_neto_caja,
                escRef.cliente_neto_kg,
                escRef.cliente_final_caja,
                escRef.cliente_final_kg,
                calc.escalon_anticipado.cliente_neto_caja,
                calc.escalon_anticipado.cliente_final_caja,
                calc.escalon_anticipado.cliente_final_kg,
                calc.escalon_sena.cliente_neto_caja,
                calc.escalon_sena.cliente_final_caja,
                calc.escalon_sena.cliente_final_kg,
                calc.escalon_arribo.cliente_neto_caja,
                calc.escalon_arribo.cliente_final_caja,
                calc.escalon_arribo.cliente_final_kg,
                prevCupo,
                prevDto,
                JSON.stringify(escalaVol),
                payload.fecha_corte_efectiva ? new Date(payload.fecha_corte_efectiva) : null,
                payload.fecha_llegada_estimada ? new Date(payload.fecha_llegada_estimada) : null,
                payload.fecha_salida_comprometida ? new Date(payload.fecha_salida_comprometida) : null,
                calc.atencion_prod_anticipado_pct,
                JSON.stringify(calc.atencion_prod_volumen_json),
                calc.usar_escala_comision_lamda,
                JSON.stringify(calc.escala_comision_lamda_json)
            ]
        );

        await registrarEventoOla1(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'ECONOMIA_OLA1_CONFIGURADA',
            entidadAfectada: 'CAMPANA',
            payload: {
                modo_facturacion_pool: modoFact,
                regla_activacion_sena: reglaSena,
                porcentaje_sena: pctSena,
                visibilidad_campana: visibilidad,
                preventa_primeras_cajas_cupo: prevCupo,
                preventa_primeras_cajas_descuento_pct: prevDto,
                escala_volumen_json: escalaVol
            }
        });

        return { campana: upd.rows[0], calculo: calc };
    });
}

// ============================================================================
// 4. GARANTÍAS SIMÉTRICAS: CUPO -> SEÑAS -> PRE-AUDITORÍA -> LUZ VERDE DESPACHO
// ============================================================================

/**
 * Desbloquea todos los hitos en BLOQUEADO_ESPERANDO_CUPO cuando el lote alcanza el cupo mínimo
 * (ya sea por reservas reales o con absorción opcional de LAMDA).
 */
async function desbloquearHitosSenaAlCompletarCupo(client, campanaId, { motivo = 'Cupo mínimo alcanzado', actorTipo = 'SISTEMA', actorNombre = 'Motor de Garantías LAMDA' } = {}) {
    const campRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
    if (campRes.rowCount === 0) return { hitos_desbloqueados: 0 };
    const camp = campRes.rows[0];
    const horasVentana = parseInt(camp.plazo_horas_subir_comprobante || 48, 10);
    const venceAt = new Date(Date.now() + horasVentana * 3600 * 1000);

    await client.query(
        `UPDATE public.pool_campanas
         SET estado = 'CUPO_CONFIRMADO_INTEGRANDO_SENAS',
             cupo_confirmado_sena_at = COALESCE(cupo_confirmado_sena_at, NOW()),
             ventana_sena_vence_at = COALESCE(ventana_sena_vence_at, $2),
             updated_at = NOW()
         WHERE id = $1 AND estado IN ('PUBLICADA','CUPO_ALCANZADO_ABIERTA','PUBLICADA_PREVENTA','EN_DECISION_CORTE')`,
        [camp.id, venceAt]
    );

    const updHitos = await client.query(
        `UPDATE public.pool_orden_pagos
         SET estado = 'EXIGIBLE',
             exigible_desde = NOW(),
             vence_at = $2,
             updated_at = NOW()
         WHERE campana_id = $1
           AND estado = 'BLOQUEADO_ESPERANDO_CUPO'
           AND tipo_hito IN ('SENA', 'ANTICIPADO_100')
         RETURNING id, orden_id, tipo_hito, monto_final`,
        [camp.id, venceAt]
    );

    if (updHitos.rowCount > 0) {
        const ordIds = [...new Set(updHitos.rows.map(r => Number(r.orden_id)))];
        await client.query(
            `UPDATE public.pool_ordenes
             SET habilitada_para_pagar = TRUE,
                 habilitada_para_pagar_at = NOW(),
                 vencimiento_pago_actual_at = $2,
                 estado = CASE WHEN modalidad_pago = 'RESERVA_CON_SENA' THEN 'PENDIENTE_SENA' ELSE 'PENDIENTE_PAGO' END,
                 estado_pago = CASE WHEN estado_pago = 'NO_EXIGIBLE' THEN 'PENDIENTE_COMPROBANTE' ELSE estado_pago END,
                 updated_at = NOW()
             WHERE id = ANY($1::bigint[])`,
            [ordIds, venceAt]
        );

        for (const oid of ordIds) {
            await registrarEventoOla1(client, {
                campanaId: camp.id,
                ordenId: oid,
                actorTipo,
                actorNombre,
                tipoEvento: 'VENTANA_SENA_HABILITADA_CUPO_OK',
                entidadAfectada: 'HITO_PAGO',
                estadoAnterior: 'BLOQUEADO_ESPERANDO_CUPO',
                estadoNuevo: 'EXIGIBLE',
                visibleCliente: true,
                tituloVisibleCliente: `¡Cupo completo! Ya podés transferir tu seña/pago (${horasVentana} hs para subir el comprobante).`,
                payload: { motivo, vence_at: venceAt }
            });
        }
    }

    await registrarEventoOla1(client, {
        campanaId: camp.id,
        actorTipo,
        actorNombre,
        tipoEvento: 'CUPO_CONFIRMADO_INTEGRANDO_SENAS',
        entidadAfectada: 'CAMPANA',
        estadoAnterior: camp.estado,
        estadoNuevo: 'CUPO_CONFIRMADO_INTEGRANDO_SENAS',
        payload: { motivo, hitos_desbloqueados: updHitos.rowCount, vence_at: venceAt }
    });

    return { hitos_desbloqueados: updHitos.rowCount, ventana_sena_vence_at: venceAt };
}

async function activarVentanaSenasConAbsorcionLamda(db, campanaId, { absorberCajasFaltantes = false, nota = '' } = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const cRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = cRes.rows[0];
        const activas = Number(camp.cajas_reservadas_activas || 0);
        const minCajas = Number(camp.cupo_minimo_cajas || 1);
        const faltantes = Math.max(0, minCajas - activas);

        let absorcion = Number(camp.cajas_garantizadas_absorcion_lamda || 0);
        if (faltantes > 0 && absorberCajasFaltantes) {
            absorcion = faltantes;
            await client.query(
                `UPDATE public.pool_campanas
                 SET cajas_garantizadas_absorcion_lamda = $2, updated_at = NOW()
                 WHERE id = $1`,
                [camp.id, absorcion]
            );
        } else if (activas + absorcion < minCajas) {
            throw crearErrorHttp(409, `Faltan ${faltantes} caja(s) para alcanzar el cupo mínimo (${activas}/${minCajas}). Activá la opción de absorción LAMDA o esperá más reservas.`);
        }

        const out = await desbloquearHitosSenaAlCompletarCupo(client, camp.id, {
            motivo: absorcion > 0
                ? `Activado con absorción garantizada LAMDA de ${absorcion} caja(s)${nota ? ` · ${nota}` : ''}`
                : `Activado manualmente desde Torre LAMDA${nota ? ` · ${nota}` : ''}`,
            actorTipo: 'LAMDA_ADMIN',
            actorNombre: usuario?.usuario || 'Operador LAMDA'
        });

        const finalCamp = (await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1`, [camp.id])).rows[0];
        return { campana: finalCamp, cajas_absorbidas_lamda: absorcion, ...out };
    });
}

async function preauditarHitoPagoLamda(db, { hitoId, nota = '', acreditarDirecto = false }, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const hRes = await client.query(`SELECT * FROM public.pool_orden_pagos WHERE id = $1 FOR UPDATE`, [Number(hitoId)]);
        if (hRes.rowCount === 0) throw crearErrorHttp(404, 'Hito de pago no encontrado.');
        const hito = hRes.rows[0];

        if (!['COMPROBANTE_SUBIDO', 'EXIGIBLE', 'PREAUDITADO_LAMDA', 'RECHAZADO'].includes(hito.estado)) {
            throw crearErrorHttp(409, `El hito no puede pre-auditarse en estado ${hito.estado}.`);
        }

        const nuevoEstadoHito = acreditarDirecto ? 'ACREDITADO' : 'PREAUDITADO_LAMDA';
        const notaClean = String(nota || 'Verificado por LAMDA (monto, CUIT y referencia OK)').trim().slice(0, 300);

        const updH = await client.query(
            `UPDATE public.pool_orden_pagos
             SET estado = $2,
                 preauditado_lamda = TRUE,
                 preauditado_lamda_at = NOW(),
                 preauditado_lamda_por = $3,
                 preauditado_lamda_nota = $4,
                 validado_por_actor = CASE WHEN $5::boolean THEN 'LAMDA_ASISTIDO' ELSE validado_por_actor END,
                 validado_at = CASE WHEN $5::boolean THEN NOW() ELSE validado_at END,
                 motivo_rechazo = NULL,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [hito.id, nuevoEstadoHito, usuario?.usuario || 'Operador LAMDA', notaClean, Boolean(acreditarDirecto)]
        );

        if (acreditarDirecto) {
            const allH = await client.query(`SELECT * FROM public.pool_orden_pagos WHERE orden_id = $1`, [hito.orden_id]);
            const quedanPend = allH.rows.some(x => x.id !== hito.id && !['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(x.estado));
            await client.query(
                `UPDATE public.pool_ordenes
                 SET estado = $2,
                     estado_pago = 'ACREDITADO',
                     liberado_para_despacho = $3,
                     liberado_tipo = CASE WHEN $3 THEN 'LIBERACION_ASISTIDA_LAMDA' ELSE liberado_tipo END,
                     liberado_at = CASE WHEN $3 THEN NOW() ELSE liberado_at END,
                     liberado_por_actor = CASE WHEN $3 THEN 'LAMDA_ASISTIDO' ELSE liberado_por_actor END,
                     liberado_motivo = CASE WHEN $3 THEN $4 ELSE 'Seña acreditada — resta saldo al arribo' END,
                     estado_logistico_lamda = CASE WHEN $3 AND cajas_aprobadas_qc > 0 AND estado_logistico_lamda = 'BLOQUEADO_SIN_LIBERACION' THEN 'PENDIENTE_ASIGNAR' ELSE estado_logistico_lamda END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [hito.orden_id, quedanPend ? 'SENA_ACREDITADA_PENDIENTE_SALDO' : 'PAGO_LIBERADO', !quedanPend, notaClean]
            );
        }

        await registrarEventoOla1(client, {
            campanaId: hito.campana_id,
            ordenId: hito.orden_id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: acreditarDirecto ? 'HITO_ACREDITADO_POR_LAMDA' : 'HITO_PREAUDITADO_POR_LAMDA',
            entidadAfectada: 'HITO_PAGO',
            estadoAnterior: hito.estado,
            estadoNuevo: nuevoEstadoHito,
            visibleCliente: true,
            tituloVisibleCliente: acreditarDirecto
                ? `Pago ${hito.tipo_hito} acreditado y confirmado`
                : `Comprobante de ${hito.tipo_hito} pre-auditado por LAMDA — Enviado en planilla al productor`,
            payload: { hito_id: hito.id, nota: notaClean }
        });

        return updH.rows[0];
    });
}

async function aprobarPlanillaPreauditadaProductor(db, { campanaId, productorId, facturasPorOrden = {}, hitosIdsConfirmados = null }, actorNombre = 'Productor') {
    return ejecutarTransaccion(async (client) => {
        const cRes = await client.query(
            `SELECT * FROM public.pool_campanas WHERE id = $1 AND productor_id = $2 FOR UPDATE`,
            [Number(campanaId), Number(productorId)]
        );
        if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Viaje no encontrado para este productor.');

        const tieneListaIds = Array.isArray(hitosIdsConfirmados) && hitosIdsConfirmados.length > 0;
        const hitosRes = tieneListaIds
            ? await client.query(
                `SELECT * FROM public.pool_orden_pagos
                 WHERE campana_id = $1 AND id = ANY($2::bigint[])
                   AND estado IN ('EXIGIBLE', 'COMPROBANTE_SUBIDO', 'PREAUDITADO_LAMDA')
                 FOR UPDATE`,
                [Number(campanaId), hitosIdsConfirmados.map(Number).filter(n => Number.isInteger(n) && n > 0)]
            )
            : await client.query(
                `SELECT * FROM public.pool_orden_pagos
                 WHERE campana_id = $1 AND estado = 'PREAUDITADO_LAMDA'
                 FOR UPDATE`,
                [Number(campanaId)]
            );

        const acreditados = [];
        for (const h of hitosRes.rows) {
            await client.query(
                `UPDATE public.pool_orden_pagos
                 SET estado = 'ACREDITADO', validado_por_actor = 'PRODUCTOR', validado_at = NOW(), updated_at = NOW()
                 WHERE id = $1`,
                [h.id]
            );
            const allH = await client.query(`SELECT * FROM public.pool_orden_pagos WHERE orden_id = $1`, [h.orden_id]);
            const quedanPend = allH.rows.some(x => x.id !== h.id && !['ACREDITADO', 'CTA_CTE_AUTORIZADA'].includes(x.estado));
            const nroFac = facturasPorOrden[String(h.orden_id)] || '';
            await client.query(
                `UPDATE public.pool_ordenes
                 SET estado = $2,
                     estado_pago = 'ACREDITADO',
                     liberado_para_despacho = $3,
                     liberado_tipo = CASE WHEN $3 THEN 'PAGO_ACREDITADO' ELSE liberado_tipo END,
                     liberado_at = CASE WHEN $3 THEN NOW() ELSE liberado_at END,
                     liberado_por_actor = CASE WHEN $3 THEN 'PRODUCTOR' ELSE liberado_por_actor END,
                     factura_productor_nro = COALESCE(NULLIF($4,''), factura_productor_nro),
                     estado_logistico_lamda = CASE WHEN $3 AND cajas_aprobadas_qc > 0 AND estado_logistico_lamda = 'BLOQUEADO_SIN_LIBERACION' THEN 'PENDIENTE_ASIGNAR' ELSE estado_logistico_lamda END,
                     updated_at = NOW()
                 WHERE id = $1`,
                [h.orden_id, quedanPend ? 'SENA_ACREDITADA_PENDIENTE_SALDO' : 'PAGO_LIBERADO', !quedanPend, String(nroFac || '').trim()]
            );
            await registrarEventoOla1(client, {
                campanaId: Number(campanaId),
                ordenId: h.orden_id,
                actorTipo: 'PRODUCTOR',
                actorNombre,
                tipoEvento: 'PLANILLA_PREAUDITADA_ACREDITADA_PRODUCTOR',
                entidadAfectada: 'HITO_PAGO',
                estadoAnterior: 'PREAUDITADO_LAMDA',
                estadoNuevo: 'ACREDITADO',
                visibleCliente: true,
                tituloVisibleCliente: quedanPend
                    ? 'Seña acreditada por el productor — Tu cupo quedó firme; saldo al arribo a La Plata.'
                    : 'Pago total acreditado por el productor — Liberado.'
            });
            acreditados.push(Number(h.id));
        }

        // También imputar facturas enviadas para otras órdenes del mismo viaje
        for (const [ordIdKey, facVal] of Object.entries(facturasPorOrden || {})) {
            const facClean = String(facVal || '').trim();
            if (!facClean || !/^\d+$/.test(ordIdKey)) continue;
            await client.query(
                `UPDATE public.pool_ordenes SET factura_productor_nro = $2, updated_at = NOW()
                 WHERE id = $1 AND campana_id = $3`,
                [Number(ordIdKey), facClean, Number(campanaId)]
            );
        }

        return { hitos_acreditados: acreditados.length, ids: acreditados };
    });
}

async function darConformidadLoteProductor(db, { campanaId, productorId }, actorNombre = 'Productor') {
    const upd = await db.query(
        `UPDATE public.pool_campanas
         SET conformidad_lote_productor_at = NOW(),
             conformidad_lote_productor_por = $3,
             updated_at = NOW()
         WHERE id = $1 AND productor_id = $2
         RETURNING *`,
        [Number(campanaId), Number(productorId), String(actorNombre || 'Productor').slice(0, 140)]
    );
    if (upd.rowCount === 0) throw crearErrorHttp(404, 'Lote no encontrado para este productor.');
    await registrarEventoOla1(db, {
        campanaId: Number(campanaId),
        actorTipo: 'PRODUCTOR',
        actorNombre,
        tipoEvento: 'CONFORMIDAD_LOTE_PRODUCTOR',
        entidadAfectada: 'CAMPANA',
        payload: { confirmado_por: actorNombre }
    });
    return upd.rows[0];
}

async function autorizarDespachoGarantizadoLamda(db, campanaId, { nota = '', fechaRetiroConfirmada = null, franjaRetiroConfirmada = '' } = {}, usuario = {}) {
    return ejecutarTransaccion(async (client) => {
        const cRes = await client.query(`SELECT * FROM public.pool_campanas WHERE id = $1 FOR UPDATE`, [Number(campanaId)]);
        if (cRes.rowCount === 0) throw crearErrorHttp(404, 'Campaña no encontrada.');
        const camp = cRes.rows[0];

        // Verificar que toda orden activa con hito inicial (SENA o ANTICIPADO_100) lo tenga cubierto (ACREDITADO / CTA_CTE_AUTORIZADA / PREAUDITADO_LAMDA)
        const pendRes = await client.query(
            `SELECT o.codigo_orden, hp.tipo_hito, hp.estado
             FROM public.pool_ordenes o
             INNER JOIN public.pool_orden_pagos hp ON hp.orden_id = o.id
             WHERE o.campana_id = $1
               AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
               AND hp.tipo_hito IN ('SENA', 'ANTICIPADO_100')
               AND hp.estado NOT IN ('ACREDITADO', 'CTA_CTE_AUTORIZADA', 'PREAUDITADO_LAMDA')`,
            [camp.id]
        );
        if (pendRes.rowCount > 0) {
            const lista = pendRes.rows.map(r => `${r.codigo_orden} (${r.tipo_hito}: ${r.estado})`).join(', ');
            throw crearErrorHttp(409, `No se puede emitir Luz Verde de despacho todavía. Quedan señas/pagos sin conciliar: ${lista}`);
        }

        const fRetRaw = fechaRetiroConfirmada ? String(fechaRetiroConfirmada).trim().slice(0, 10) : null;
        const fRetOk = fRetRaw && /^\d{4}-\d{2}-\d{2}$/.test(fRetRaw) ? fRetRaw : null;
        const franjaClean = String(franjaRetiroConfirmada || '').trim().slice(0, 120) || null;

        const updCamp = await client.query(
            `UPDATE public.pool_campanas
             SET estado = 'DESPACHO_GARANTIZADO_AUTORIZADO',
                 despacho_garantizado_autorizado_at = NOW(),
                 despacho_garantizado_autorizado_por = $2,
                 fecha_retiro_confirmada = COALESCE($3::date, fecha_retiro_confirmada),
                 franja_retiro_confirmada = COALESCE($4, franja_retiro_confirmada),
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [camp.id, usuario?.usuario || 'Operador LAMDA', fRetOk, franjaClean]
        );

        if (fRetOk && camp.compulsa_flete_activa_id) {
            await client.query(
                `UPDATE public.pool_flete_compulsas
                 SET fecha_retiro_estimada = $2::date,
                     ventana_retiro_horario = COALESCE($3, ventana_retiro_horario),
                     updated_at = NOW()
                 WHERE id = $1`,
                [camp.compulsa_flete_activa_id, fRetOk, franjaClean]
            ).catch(() => {});
        }

        // Asegurar envío troncal listo para cargar guía/remito
        if (camp.cotizacion_flete_aprobada_id) {
            const cotR = await client.query(`SELECT transportista_id FROM public.pool_flete_cotizaciones WHERE id = $1`, [camp.cotizacion_flete_aprobada_id]);
            await client.query(
                `INSERT INTO public.pool_envios_troncales (campana_id, cotizacion_aprobada_id, transportista_id, estado, fecha_eta_deposito)
                 VALUES ($1,$2,$3,'PENDIENTE_RETIRO',$4)
                 ON CONFLICT (campana_id) DO NOTHING`,
                [camp.id, camp.cotizacion_flete_aprobada_id, cotR.rows[0]?.transportista_id || null, camp.fecha_llegada_estimada || null]
            );
        }

        await registrarEventoOla1(client, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento: 'DESPACHO_GARANTIZADO_AUTORIZADO',
            entidadAfectada: 'CAMPANA',
            estadoAnterior: camp.estado,
            estadoNuevo: 'DESPACHO_GARANTIZADO_AUTORIZADO',
            payload: { nota: String(nota || '').trim() || '100% de señas auditadas y cubiertas.' }
        });

        const ordIds = (await client.query(
            `SELECT id FROM public.pool_ordenes
             WHERE campana_id = $1
               AND estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')`,
            [camp.id]
        )).rows;
        for (const r of ordIds) {
            await registrarEventoOla1(client, {
                campanaId: camp.id,
                ordenId: r.id,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario?.id,
                actorNombre: usuario?.usuario || 'Operador LAMDA',
                tipoEvento: 'ORDEN_DESPACHO_GARANTIZADO',
                entidadAfectada: 'ORDEN',
                visibleCliente: true,
                tituloVisibleCliente: 'Señas del lote 100% conciliadas — Orden de despacho garantizado emitida al productor.'
            });
        }

        return updCamp.rows[0];
    });
}

async function obtenerContactosOmnicanalCliente(db, bunkerClienteId) {
    const cid = Number(bunkerClienteId);
    const cliRes = await db.query(
        `SELECT bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social,
                bc.whatsapp_facturas, bc.email_facturas, bc.email_portal,
                nm.cliente_madre_bunker_id, nm.gestor_telefono, nm.gestor_email,
                bcm.whatsapp_facturas AS madre_wa, bcm.email_facturas AS madre_email_fact, bcm.email_portal AS madre_email_portal,
                bcm.razon_social AS madre_razon_social
         FROM public.bunker_clientes bc
         LEFT JOIN public.nodos_maestro nm
           ON (nm.bunker_cliente_id = bc.id OR nm.cliente_operativo_id = bc.id)
          AND COALESCE(nm.activo, TRUE) = TRUE
         LEFT JOIN public.bunker_clientes bcm ON bcm.id = nm.cliente_madre_bunker_id
         WHERE bc.id = $1
         LIMIT 1`,
        [cid]
    );
    if (cliRes.rowCount === 0) throw crearErrorHttp(404, 'Cliente no encontrado.');
    const r = cliRes.rows[0];

    const domRes = await db.query(
        `SELECT alias, telefono_contacto FROM public.clientes_domicilios
         WHERE bunker_cliente_id = $1 AND COALESCE(activo, TRUE) = TRUE AND NULLIF(TRIM(COALESCE(telefono_contacto,'')),'') IS NOT NULL`,
        [cid]
    );

    const { parsearListaJsonContactos } = require('../../shared/whatsappPermisosService');

    const telefonosMap = new Map();
    const addTel = (raw, label) => {
        if (!raw) return;
        const s = String(raw).trim();
        if (!s) return;
        if (s.startsWith('[')) {
            const lista = parsearListaJsonContactos(s, 'whatsapp');
            if (Array.isArray(lista) && lista.length > 0) {
                for (const item of lista) {
                    const num = String(item?.numero || item?.telefono || item?.valor || '').trim();
                    if (num.replace(/\D/g, '').length >= 8 && !telefonosMap.has(num)) {
                        const subLbl = [item?.nombre, item?.cargo].filter(Boolean).join(' · ') || label;
                        telefonosMap.set(num, { valor: num, label: subLbl });
                    }
                }
                return;
            }
        }
        if (s.replace(/\D/g, '').length >= 8 && !telefonosMap.has(s)) {
            telefonosMap.set(s, { valor: s, label });
        }
    };
    addTel(r.whatsapp_facturas, 'WhatsApp Ficha / Facturas');
    addTel(r.gestor_telefono, 'Teléfono Gestor Nodo');
    addTel(r.madre_wa, `Cuenta Madre (${r.madre_razon_social || 'Unificada'})`);
    domRes.rows.forEach(d => addTel(d.telefono_contacto, `Domicilio ${d.alias || ''}`.trim()));

    const emailsMap = new Map();
    const addEm = (raw, label) => {
        if (!raw) return;
        const s = String(raw).trim();
        if (!s) return;
        if (s.startsWith('[')) {
            const lista = parsearListaJsonContactos(s, 'email');
            if (Array.isArray(lista) && lista.length > 0) {
                for (const item of lista) {
                    const em = String(item?.email || item?.valor || '').trim().toLowerCase();
                    if (em.includes('@') && !emailsMap.has(em)) {
                        const subLbl = [item?.nombre, item?.cargo].filter(Boolean).join(' · ') || label;
                        emailsMap.set(em, { valor: em, label: subLbl });
                    }
                }
                return;
            }
        }
        const low = s.toLowerCase();
        if (low.includes('@') && !emailsMap.has(low)) {
            emailsMap.set(low, { valor: low, label });
        }
    };
    addEm(r.email_portal, 'Email Portal B2B');
    addEm(r.email_facturas, 'Email Facturación');
    addEm(r.gestor_email, 'Email Gestor Nodo');
    addEm(r.madre_email_portal, 'Email Portal Cuenta Madre');
    addEm(r.madre_email_fact, 'Email Facturas Cuenta Madre');

    return {
        cliente: {
            id: Number(r.id),
            codigo_bunker_cliente: r.codigo_bunker_cliente,
            razon_social: r.razon_social || r.cliente_nombre
        },
        telefonos: Array.from(telefonosMap.values()),
        emails: Array.from(emailsMap.values())
    };
}

// ============================================================================
// 6. ALTA DIFERIDA EN BÚNKER, RETRO-VINCULACIÓN Y FACTURACIÓN MODO B COMPRADOR
// ============================================================================

/**
 * Retro-vincula todas las órdenes de Pool Mayorista huérfanas (bunker_cliente_id IS NULL)
 * asociadas a un prospecto o a un CUIT limpio hacia su cliente formal en bunker_clientes.
 */
async function vincularOrdenesPoolDeProspectoACliente(db, {
    prospectoId = null,
    cuit = '',
    bunkerClienteId,
    usuarioId = null,
    usuarioNombre = 'sistema'
}) {
    const cid = Number(bunkerClienteId);
    if (!Number.isInteger(cid) || cid <= 0) return { ordenes_vinculadas: 0, ids: [] };

    const pid = prospectoId ? Number(prospectoId) : null;
    const cuitClean = String(cuit || '').replace(/\D/g, '');
    if (!pid && cuitClean.length !== 11) return { ordenes_vinculadas: 0, ids: [] };

    const conds = [];
    const params = [cid];
    if (pid && Number.isInteger(pid) && pid > 0) {
        params.push(pid);
        conds.push(`prospecto_id = $${params.length}`);
    }
    if (cuitClean.length === 11) {
        params.push(cuitClean);
        conds.push(`regexp_replace(COALESCE(comprador_cuit,''), '[^0-9]', '', 'g') = $${params.length}`);
    }

    const upd = await db.query(
        `UPDATE public.pool_ordenes
         SET bunker_cliente_id = $1,
             tipo_comprador = 'CLIENTE_B2B',
             updated_at = NOW()
         WHERE bunker_cliente_id IS NULL
           AND (${conds.join(' OR ')})
         RETURNING id, campana_id, codigo_orden, entrega_direccion, entrega_localidad,
                   entrega_latitud, entrega_longitud, contacto_whatsapp, comprador_razon_social`,
        params
    );

    const ordenesVinculadas = upd.rows || [];

    // Si el cliente aún no tiene domicilio activo en clientes_domicilios, crearlo desde la última orden vinculada
    if (ordenesVinculadas.length > 0) {
        const domCount = await db.query(
            `SELECT COUNT(*)::int AS c FROM public.clientes_domicilios
             WHERE bunker_cliente_id = $1 AND COALESCE(activo, TRUE) = TRUE`,
            [cid]
        );
        if ((domCount.rows[0]?.c || 0) === 0) {
            const refOrd = ordenesVinculadas.find(o => String(o.entrega_direccion || '').trim().length >= 4);
            if (refOrd) {
                const insDom = await db.query(
                    `INSERT INTO public.clientes_domicilios (
                        bunker_cliente_id, alias, direccion, localidad, provincia,
                        latitud, longitud, telefono_contacto, es_predeterminado, activo
                     ) VALUES ($1,'Principal (Pool)',$2,$3,'Buenos Aires',$4,$5,$6,TRUE,TRUE)
                     RETURNING id`,
                    [
                        cid,
                        String(refOrd.entrega_direccion).trim(),
                        String(refOrd.entrega_localidad || 'La Plata').trim(),
                        refOrd.entrega_latitud !== null && refOrd.entrega_latitud !== undefined ? Number(refOrd.entrega_latitud) : null,
                        refOrd.entrega_longitud !== null && refOrd.entrega_longitud !== undefined ? Number(refOrd.entrega_longitud) : null,
                        refOrd.contacto_whatsapp || null
                    ]
                ).catch(() => ({ rows: [] }));
                if (insDom.rows[0]?.id) {
                    await db.query(
                        `UPDATE public.pool_ordenes
                         SET domicilio_id = $2
                         WHERE id = ANY($1::bigint[]) AND domicilio_id IS NULL`,
                        [ordenesVinculadas.map(o => Number(o.id)), Number(insDom.rows[0].id)]
                    ).catch(() => {});
                }
            }
        }
    }

    // Actualizar vistas de radar del prospecto
    if (pid && Number.isInteger(pid) && pid > 0) {
        await db.query(
            `UPDATE public.pool_vistas_campana
             SET bunker_cliente_id = $1,
                 tipo_visitante = 'CLIENTE_B2B'
             WHERE bunker_cliente_id IS NULL AND prospecto_id = $2`,
            [cid, pid]
        ).catch(() => {});
    }

    // Habilitar automáticamente en lista blanca piloto
    const PoolModo = require('./poolModoService');
    await PoolModo.toggleClientePilotoPool(db, {
        bunkerClienteId: cid,
        habilitado: true,
        origen: 'ALTA_DIFERIDA_POOL',
        nota: `Alta/vinculación diferida (${ordenesVinculadas.length} orden/es Pool)`,
        usuarioId,
        usuarioNombre
    }).catch(() => {});

    for (const o of ordenesVinculadas) {
        await registrarEventoOla1(db, {
            campanaId: o.campana_id,
            ordenId: o.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuarioId,
            actorNombre: usuarioNombre,
            tipoEvento: 'ORDEN_FORMALIZADA_BUNKER',
            entidadAfectada: 'ORDEN',
            payload: { bunker_cliente_id: cid, prospecto_id: pid, codigo_orden: o.codigo_orden }
        }).catch(() => {});
    }

    return {
        ordenes_vinculadas: ordenesVinculadas.length,
        ids: ordenesVinculadas.map(o => Number(o.id))
    };
}

/**
 * Formaliza en 1 clic el comprador de una orden Pool en bunker_clientes:
 * - Si el CUIT ya existe en bunker_clientes, vincula sin duplicar.
 * - Si no existe, asegura bunker_prospectos y ejecuta aprobarYHabilitarPortalProspecto.
 */
async function formalizarCompradorOrdenEnBunker(db, ordenId, { listaPrecioId = 5, usuario = {} } = {}) {
    const oid = Number(ordenId);
    if (!Number.isInteger(oid) || oid <= 0) throw crearErrorHttp(400, 'ordenId inválido.');

    const ordRes = await db.query(`SELECT * FROM public.pool_ordenes WHERE id = $1 LIMIT 1`, [oid]);
    if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden Pool no encontrada.');
    const ord = ordRes.rows[0];

    if (ord.bunker_cliente_id) {
        const cliRes = await db.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil
             FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
            [Number(ord.bunker_cliente_id)]
        );
        return {
            ya_formalizada: true,
            accion: 'YA_VINCULADA',
            bunker_cliente_id: Number(ord.bunker_cliente_id),
            cliente: cliRes.rows[0] || null,
            ordenes_vinculadas: 0
        };
    }

    const cuitClean = String(ord.comprador_cuit || '').replace(/\D/g, '');
    if (cuitClean.length !== 11) {
        throw crearErrorHttp(400, 'La orden no tiene un CUIT válido de 11 dígitos para formalizar en Búnker.');
    }

    // 1. Verificar si el CUIT ya existe en bunker_clientes (vincular sin duplicar)
    const cliExistRes = await db.query(
        `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil, condicion_iva
         FROM public.bunker_clientes
         WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
           AND regexp_replace(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $1
         LIMIT 1`,
        [cuitClean]
    );
    if (cliExistRes.rowCount > 0) {
        const cliExist = cliExistRes.rows[0];
        if (ord.prospecto_id) {
            await db.query(
                `UPDATE public.bunker_prospectos
                 SET estado = 'CONVERTIDO',
                     convertido_cliente_id = $1,
                     convertido_at = CURRENT_TIMESTAMP,
                     cuit_cuil = COALESCE(NULLIF(regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g'), ''), $2),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $3`,
                [cliExist.id, cuitClean, Number(ord.prospecto_id)]
            );
        }
        const vinc = await vincularOrdenesPoolDeProspectoACliente(db, {
            prospectoId: ord.prospecto_id || null,
            cuit: cuitClean,
            bunkerClienteId: cliExist.id,
            usuarioId: usuario?.id || 1,
            usuarioNombre: usuario?.usuario || 'Operador LAMDA'
        });
        return {
            success: true,
            ya_formalizada: false,
            accion: 'VINCULADO_EXISTENTE',
            cliente: cliExist,
            ordenes_vinculadas: vinc.ordenes_vinculadas
        };
    }

    // 2. Asegurar fila de prospecto estructurada con datos de la orden
    let prospectoId = ord.prospecto_id ? Number(ord.prospecto_id) : null;
    if (!prospectoId) {
        const pByCuit = await db.query(
            `SELECT id FROM public.bunker_prospectos
             WHERE activo = TRUE
               AND regexp_replace(COALESCE(cuit_cuil,''), '[^0-9]', '', 'g') = $1
             ORDER BY id DESC LIMIT 1`,
            [cuitClean]
        );
        if (pByCuit.rowCount > 0) prospectoId = Number(pByCuit.rows[0].id);
    }

    if (prospectoId) {
        await db.query(
            `UPDATE public.bunker_prospectos
             SET cuit_cuil = $2,
                 razon_social = COALESCE(NULLIF(TRIM(COALESCE(razon_social,'')), ''), $3),
                 condicion_iva = COALESCE(NULLIF(TRIM(COALESCE(condicion_iva,'')), ''), $4),
                 nombre_fantasia = COALESCE(NULLIF(TRIM(COALESCE(nombre_fantasia,'')), ''), $5),
                 contacto_nombre = COALESCE(NULLIF(TRIM(COALESCE(contacto_nombre,'')), ''), $6),
                 telefono_whatsapp = COALESCE(NULLIF(TRIM(COALESCE(telefono_whatsapp,'')), ''), $7),
                 email = COALESCE(NULLIF(TRIM(COALESCE(email,'')), ''), $8),
                 direccion = COALESCE(NULLIF(TRIM(COALESCE(direccion,'')), ''), $9),
                 localidad = COALESCE(NULLIF(TRIM(COALESCE(localidad,'')), ''), $10),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [
                prospectoId,
                cuitClean,
                ord.comprador_razon_social,
                ord.comprador_condicion_iva || 'Responsable Inscripto',
                ord.comprador_nombre_fantasia || ord.comprador_razon_social,
                ord.contacto_nombre || ord.comprador_razon_social,
                ord.contacto_whatsapp || null,
                ord.contacto_email || null,
                ord.entrega_direccion || null,
                ord.entrega_localidad || 'La Plata'
            ]
        );
        await db.query(
            `UPDATE public.pool_ordenes SET prospecto_id = $2 WHERE id = $1 AND prospecto_id IS NULL`,
            [oid, prospectoId]
        );
    } else {
        const crypto = require('crypto');
        const codPros = `PPOOL-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const insP = await db.query(
            `INSERT INTO public.bunker_prospectos (
                codigo_prospecto, origen_contacto, nombre_fantasia, rubro, direccion, localidad,
                latitud, longitud, contacto_nombre, telefono_whatsapp, email,
                cuit_cuil, razon_social, condicion_iva, estado, notas, en_pool_logistica, activo
             ) VALUES ($1,'POOL_MAYORISTA',$2,'Dietética / Gastronomía',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'CONTACTO_POOL',$13,FALSE,TRUE)
             RETURNING id`,
            [
                codPros,
                ord.comprador_nombre_fantasia || ord.comprador_razon_social,
                ord.entrega_direccion || null,
                ord.entrega_localidad || 'La Plata',
                ord.entrega_latitud !== null && ord.entrega_latitud !== undefined ? Number(ord.entrega_latitud) : null,
                ord.entrega_longitud !== null && ord.entrega_longitud !== undefined ? Number(ord.entrega_longitud) : null,
                ord.contacto_nombre || ord.comprador_razon_social,
                ord.contacto_whatsapp || null,
                ord.contacto_email || null,
                cuitClean,
                ord.comprador_razon_social,
                ord.comprador_condicion_iva || 'Responsable Inscripto',
                `Alta diferida desde orden ${ord.codigo_orden}`
            ]
        );
        prospectoId = Number(insP.rows[0].id);
        await db.query(`UPDATE public.pool_ordenes SET prospecto_id = $2 WHERE id = $1`, [oid, prospectoId]);
    }

    // 3. Crear cliente Búnker + public.clientes + lista de precios y retro-vincular órdenes Pool
    const b2bSolicitudAltaService = require('./b2bSolicitudAltaService');
    const aprobRes = await b2bSolicitudAltaService.aprobarYHabilitarPortalProspecto({
        dbPool: db,
        prospectoId,
        listaPrecioId: parseInt(listaPrecioId || 5, 10) || 5,
        usuarioAprobador: usuario?.usuario || 'admin'
    });

    // Verificar que la orden actual quedó vinculada (por si el hook tuvo alguna excepción silenciosa)
    const vinc = await vincularOrdenesPoolDeProspectoACliente(db, {
        prospectoId,
        cuit: cuitClean,
        bunkerClienteId: aprobRes.cliente.id,
        usuarioId: usuario?.id || 1,
        usuarioNombre: usuario?.usuario || 'Operador LAMDA'
    });

    return {
        success: true,
        ya_formalizada: false,
        accion: 'CREADO_NUEVO',
        ...aprobRes,
        ordenes_vinculadas: Math.max(1, vinc.ordenes_vinculadas)
    };
}

/**
 * Emite borrador de factura local LAMDA al comprador (Modo B desdoblada),
 * exigiendo previamente que el comprador esté formalizado en bunker_clientes.
 */
async function generarBorradorFacturaModoBComprador(db, ordenId, usuario = {}) {
    const oid = Number(ordenId);
    if (!Number.isInteger(oid) || oid <= 0) throw crearErrorHttp(400, 'ordenId inválido.');

    const ordRes = await db.query(
        `SELECT o.*, c.codigo AS campana_codigo, c.titulo_comercial, c.producto_nombre
         FROM public.pool_ordenes o
         INNER JOIN public.pool_campanas c ON c.id = o.campana_id
         WHERE o.id = $1 LIMIT 1`,
        [oid]
    );
    if (ordRes.rowCount === 0) throw crearErrorHttp(404, 'Orden no encontrada.');
    const ord = ordRes.rows[0];

    if (ord.modo_facturacion_aplicado !== 'MODO_B_DESDOBLADA_PRODUCTOR_LAMDA') {
        throw crearErrorHttp(409, 'Esta orden no opera bajo Facturación Desdoblada (Modo B).');
    }

    // Candado obligatorio: alta formal en Búnker antes de emitir factura local LAMDA
    if (!ord.bunker_cliente_id) {
        throw crearErrorHttp(409, 'Debés formalizar al comprador en Búnker Clientes (1 clic) antes de emitir la facturación local LAMDA (Modo B).', {
            code: 'ALTA_BUNKER_PENDIENTE'
        });
    }

    const montoNeto = round2(Number(ord.monto_facturable_lamda_neto || 0));
    if (montoNeto <= 0) {
        throw crearErrorHttp(400, 'El monto facturable local LAMDA (Modo B) debe ser mayor a $0.');
    }

    // Idempotencia: si ya tiene borrador o factura vigente no anulada, devolverla sin duplicar
    if (ord.factura_lamda_comprador_id) {
        const fExist = await db.query(
            `SELECT * FROM public.factura_facturas WHERE id = $1::bigint LIMIT 1`,
            [Number(ord.factura_lamda_comprador_id)]
        );
        if (fExist.rowCount > 0 && !['ANULADA', 'RECHAZADA'].includes(String(fExist.rows[0].estado || '').toUpperCase())) {
            return {
                idempotente: true,
                factura: fExist.rows[0],
                orden_id: oid
            };
        }
    }

    const { PTO_VTA, ENTORNO, IS_MODO_LABORATORIO, TIPOS_COMPROBANTE, CONDICIONES_IVA } = require('../../facturacion/config/afip');
    const { validarCUIT } = require('../../facturacion/utils/validaciones');
    const facturaService = require('../../facturacion/services/facturaService');

    const cliRes = await db.query(
        `SELECT id, lomas_soft_id, codigo_bunker_cliente, razon_social, cliente_nombre, cuit_cuil, condicion_iva, domicilio_fiscal, email_portal
         FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
        [Number(ord.bunker_cliente_id)]
    );
    const cli = cliRes.rows[0];
    const cuitClean = String(cli?.cuit_cuil || ord.comprador_cuit || '').replace(/\D+/g, '');
    const valCuit = validarCUIT(cuitClean);
    if (!valCuit.valido) {
        throw crearErrorHttp(400, `CUIT del comprador inválido para ARCA: ${valCuit.error}`);
    }

    const txtIva = String(cli?.condicion_iva || ord.comprador_condicion_iva || '');
    const condIvaId = /monotrib/i.test(txtIva) ? 6 : (/exent/i.test(txtIva) ? 4 : (/consumidor/i.test(txtIva) ? 5 : 1));
    const tipoCbte = condIvaId === 1 ? 1 : 6;
    const hoyStr = new Date().toISOString().slice(0, 10);
    const vtoStr = new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10);

    const borrador = await facturaService.crearBorrador({
        tipo_cbte: tipoCbte,
        pto_vta: PTO_VTA,
        concepto: 2, // Servicios
        fecha_emision: hoyStr,
        fch_serv_desde: hoyStr,
        fch_serv_hasta: hoyStr,
        fch_vto_pago: vtoStr,
        precio_modo: 'NETO',
        requiere_afip: true,
        stock_descontado: true,
        mover_stock: false,
        moneda: 'PES',
        mon_cotiz: 1,
        cliente: {
            cliente_id: cli?.lomas_soft_id ? Number(cli.lomas_soft_id) : null,
            doc_tipo: 80,
            doc_nro: cuitClean,
            condicion_iva_id: condIvaId
        },
        receptor_snapshot_json: {
            origen: 'POOL_MAYORISTA_MODO_B_COMPRADOR',
            campana_id: Number(ord.campana_id),
            orden_id: oid,
            codigo_orden: ord.codigo_orden,
            codigo_bunker_cliente: cli?.codigo_bunker_cliente || null,
            razon_social: cli?.razon_social || ord.comprador_razon_social,
            doc_tipo: 80,
            doc_nro: cuitClean,
            cuit: cuitClean,
            condicion_iva_id: condIvaId,
            condicion_iva: CONDICIONES_IVA[condIvaId] || 'Responsable Inscripto',
            domicilio: ord.entrega_direccion || cli?.domicilio_fiscal || null,
            email: ord.contacto_email || cli?.email_portal || null
        },
        items: [{
            descripcion: `Servicio de consolidación, QC y logística multi-tramo Pool [${ord.campana_codigo}] · Orden ${ord.codigo_orden} (${ord.cantidad_cajas} cj)`,
            articulo_id: null,
            qty: 1,
            p_unit: montoNeto,
            alic_iva_id: 1, // IVA 21%
            costo_unitario: 0.01
        }]
    });

    await db.query(
        `UPDATE public.factura_facturas
         SET fch_serv_desde = $2::date, fch_serv_hasta = $3::date, fch_vto_pago = $4::date, updated_at = NOW()
         WHERE id = $1::bigint`,
        [Number(borrador.id), hoyStr, hoyStr, vtoStr]
    );

    await db.query(
        `UPDATE public.pool_ordenes
         SET factura_lamda_comprador_id = $2::bigint, updated_at = NOW()
         WHERE id = $1`,
        [oid, Number(borrador.id)]
    );

    await registrarEventoOla1(db, {
        campanaId: ord.campana_id,
        ordenId: oid,
        actorTipo: 'LAMDA_ADMIN',
        actorId: usuario?.id || 1,
        actorNombre: usuario?.usuario || 'Operador LAMDA',
        tipoEvento: 'FACTURA_MODO_B_COMPRADOR_BORRADOR',
        entidadAfectada: 'ORDEN',
        payload: {
            factura_id: Number(borrador.id),
            tipo_cbte: tipoCbte,
            tipo_cbte_nombre: TIPOS_COMPROBANTE[tipoCbte] || 'Factura',
            pto_vta: PTO_VTA,
            imp_neto: montoNeto,
            entorno_afip: ENTORNO,
            modo_laboratorio: IS_MODO_LABORATORIO
        }
    });

    return {
        idempotente: false,
        entorno_laboratorio: IS_MODO_LABORATORIO,
        entorno_afip: ENTORNO,
        factura: borrador,
        orden_id: oid
    };
}

module.exports = {
    CATEGORIAS_VIDRIERA_PRODUCTOR,
    actualizarVidrieraProductor,
    obtenerMediaVidrieraPorProductores,
    construirVidrieraPublicaDesdeRow,
    listarTramosFleteCampana,
    resumirTramosFlete,
    guardarTramosFleteCampana,
    normalizarEscalaVolumen,
    ESCALA_COMISION_LAMDA_DEFAULT,
    normalizarEscalaComisionLamda,
    resolverComisionPctParaCantidad,
    normalizarAtencionProdVolumen,
    resolverDescuentoNetoProductorVolumen,
    calcularEstructuraEconomicaOla1,
    calcularPrecioOrdenConBeneficios,
    guardarConfiguracionEconomicaOla1,
    desbloquearHitosSenaAlCompletarCupo,
    activarVentanaSenasConAbsorcionLamda,
    preauditarHitoPagoLamda,
    aprobarPlanillaPreauditadaProductor,
    darConformidadLoteProductor,
    autorizarDespachoGarantizadoLamda,
    obtenerContactosOmnicanalCliente,
    vincularOrdenesPoolDeProspectoACliente,
    formalizarCompradorOrdenEnBunker,
    generarBorradorFacturaModoBComprador
};
