'use strict';

/**
 * Motor Determinista de Contexto Omnicanal para el CRM y Asistente Híbrido de WhatsApp
 * ------------------------------------------------------------------------------------
 * Une en una sola línea de tiempo cronológica las burbujas reales de WhatsApp con los hitos
 * ocurridos FUERA del chat dentro de LAMDA:
 *  - Formularios web (`web_consultas_contacto`)
 *  - Pre-altas y solicitudes B2B (`bunker_prospectos`, incluso luego de CONVERTIDO)
 *  - Logins OTP exitosos e intentos rechazados en Portal B2B (`portal_b2b_otp`, `portal_b2b_intentos_no_cliente`)
 *  - Puntos de entrega completados en web (`clientes_domicilios_solicitudes`, `clientes_domicilios`)
 *  - Pedidos / entregas / modificaciones en Portal (`presupuestos`)
 *  - Facturas emitidas (`factura_facturas`)
 *  - Sobres de efectivo / ensobrados (`factura_pagos_efectivo`)
 *  - Reservas Pool Mayorista (`pool_ordenes`)
 *  - Proveedores, artículos vinculados y Órdenes de Compra (`proveedores`, `articulos_proveedor`, `ordenes_compra`, `pool_productores`, `pool_transportistas`)
 *  - Reacciones nativas del contacto en burbujas de WhatsApp (`reacciones_json.cliente`)
 *
 * También calcula de forma 100% determinista el `delta_operativo` (qué pasó después del último
 * mensaje de WhatsApp que todavía falta gestionar o comunicarle al contacto).
 */

function aMsValido(valor) {
    if (!valor) return 0;
    const ms = new Date(valor).getTime();
    return Number.isFinite(ms) ? ms : 0;
}

function formatearFechaHoraAr(valor) {
    const ms = aMsValido(valor);
    if (!ms) return '';
    try {
        const d = new Date(ms);
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Argentina/Buenos_Aires',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(d);
        const get = (t) => parts.find(p => p.type === t)?.value || '00';
        return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
    } catch (_) {
        return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    }
}

function formatearMontoArs(valor) {
    const n = Number(valor || 0);
    if (!Number.isFinite(n) || n <= 0) return '';
    try {
        return `$${Math.round(n).toLocaleString('es-AR')}`;
    } catch (_) {
        return `$${Math.round(n)}`;
    }
}

function formatearDniVisual(dniRaw) {
    const d = String(dniRaw || '').replace(/\D/g, '');
    if (d.length === 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
    if (d.length === 7) return `${d.slice(0, 1)}.${d.slice(1, 4)}.${d.slice(4)}`;
    return d;
}

function formatearCuitVisual(cuitRaw) {
    const d = String(cuitRaw || '').replace(/\D/g, '');
    if (d.length === 11) return `${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`;
    return d;
}

function limpiarTextoBreve(txt, max = 140) {
    const s = String(txt || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.length > max ? `${s.slice(0, max - 1).trim()}…` : s;
}

function esMensajeConversacionalReal(m) {
    if (!m) return false;
    const cuerpo = String(m.cuerpo || '').trim();
    if (cuerpo === 'Cliente Búnker vinculado') return false;
    const origen = String(m.origen_envio || '').trim().toLowerCase();
    if (origen === 'general' && /sistema|vinculado/i.test(cuerpo)) return false;
    return true;
}

function extraerHoraCorta(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const m = s.match(/^(\d{1,2}:\d{2})/);
    return m ? m[1] : s.slice(0, 5);
}

/**
 * Construye el contexto omnicanal completo para un chat de WhatsApp.
 * Nunca lanza excepciones hacia el llamador: cualquier consulta fallida degrada en vacío.
 */
async function construirContextoOmnicanalChatWa({
    dbPool,
    chatRow = null,
    cliRow = null,
    mensajesRecientes = [],
    ahoraMs = Date.now()
} = {}) {
    const resultadoVacio = {
        delta_operativo: {
            activo: false,
            codigo: 'SIN_NOVEDAD_POST_CHAT',
            prioridad: 0,
            requiere_accion: null,
            badge_bandeja: '',
            cintilla_copiloto: '',
            resumen_para_ia: '',
            directiva_ia: '',
            prohibir_frases_tipo: [],
            sugerir_mensaje_base: ''
        },
        hitos_sistema_ui: [],
        hitos_recientes: [],
        historial_omnicanal_texto: '',
        ultimo_hito_ts: '',
        dossier_origen_prospecto: null,
        dossier_proveedor: null,
        metricas_portal: {
            total_ingresos_portal: 0,
            ultimo_ingreso_portal_at: null,
            tiene_solicitud_domicilio_pendiente: false
        },
        alta_b2b_pendiente_aprobar: false,
        alta_b2b_aprobada_sin_avisar: false
    };

    if (!dbPool || (!chatRow && !cliRow)) return resultadoVacio;

    const chatPk = Number(chatRow?.id || 0) > 0 ? Number(chatRow.id) : null;
    const bunkerClienteId = Number(cliRow?.id || chatRow?.bunker_cliente_id || 0) > 0
        ? Number(cliRow?.id || chatRow?.bunker_cliente_id)
        : null;
    const codigoBunker = String(cliRow?.codigo_bunker_cliente || chatRow?.codigo_bunker_cliente || '').trim().toUpperCase();
    const lomasSoftRaw = String(cliRow?.lomas_soft_id || '').trim();
    const lomasIdInt = /^\d+$/.test(lomasSoftRaw)
        ? parseInt(lomasSoftRaw.replace(/^0+/, '') || '0', 10) || null
        : null;

    const telDigits = String(chatRow?.telefono_normalizado || '').replace(/\D/g, '');
    const tel10 = telDigits.length >= 10 ? telDigits.slice(-10) : '';
    const tel8 = telDigits.length >= 8 ? telDigits.slice(-8) : '';
    const catNorm = String(chatRow?.categoria_contacto || '').trim().toUpperCase();

    const safeQuery = (sql, params) => dbPool.query(sql, params).catch(() => ({ rows: [] }));

    // 1. Recolección paralela rápida de hitos de todos los módulos
    const [
        prospRes,
        webRes,
        otpRes,
        intentoNoCliRes,
        domSolRes,
        domActivosRes,
        presupRes,
        facturasRes,
        sobresRes,
        provRes,
        prodPoolRes,
        transpPoolRes
    ] = await Promise.all([
        (chatPk || bunkerClienteId || tel10)
            ? safeQuery(`
                SELECT id, codigo_prospecto, origen_contacto, nombre_fantasia, rubro,
                       direccion, entre_calles, localidad, zona, latitud, longitud,
                       contacto_nombre, telefono_whatsapp, email, estado, notas,
                       lista_precios_sugerida_id, convertido_cliente_id, convertido_at,
                       cliente_domicilio_id, cuit_cuil, dni, tipo_documento,
                       razon_social, condicion_iva, horario_recepcion_desde,
                       horario_recepcion_hasta, instrucciones_entrega,
                       token_alta_rapida, chat_wa_id, created_at, updated_at
                FROM public.bunker_prospectos
                WHERE COALESCE(activo, TRUE) = TRUE
                  AND (
                      ($1::int IS NOT NULL AND chat_wa_id = $1::int)
                      OR ($2::int IS NOT NULL AND convertido_cliente_id = $2::int)
                      OR ($3::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g')) >= 10
                          AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g'), 10) = $3::text)
                  )
                ORDER BY
                    CASE WHEN estado = 'CONVERTIDO' AND $2::int IS NOT NULL AND convertido_cliente_id = $2::int THEN 0
                         WHEN origen_contacto = 'PORTAL_B2B_SOLICITUD' THEN 1
                         ELSE 2 END,
                    updated_at DESC NULLS LAST,
                    id DESC
                LIMIT 2
            `, [chatPk, bunkerClienteId, tel10])
            : Promise.resolve({ rows: [] }),

        tel10
            ? safeQuery(`
                SELECT id, codigo_consulta, canal_preferido, perfil, subgrupo_comercial,
                       nombre, mensaje, estado_verificacion, otp_verificado_at, created_at
                FROM public.web_consultas_contacto
                WHERE LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                  AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) = $1::text
                ORDER BY created_at DESC
                LIMIT 2
            `, [tel10])
            : Promise.resolve({ rows: [] }),

        (codigoBunker || tel10)
            ? safeQuery(`
                SELECT id, cliente_id, telefono_canonico, contacto_nombre, proposito, usado, usado_en, created_at
                FROM public.portal_b2b_otp
                WHERE usado = TRUE
                  AND (
                      ($1::text <> '' AND UPPER(cliente_id) = $1::text)
                      OR ($2::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                          AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) = $2::text)
                  )
                ORDER BY COALESCE(usado_en, created_at) DESC
                LIMIT 5
            `, [codigoBunker, tel10])
            : Promise.resolve({ rows: [] }),

        (!bunkerClienteId && tel10)
            ? safeQuery(`
                SELECT id, identificador_normalizado, tipo_identificador, created_at
                FROM public.portal_b2b_intentos_no_cliente
                WHERE created_at >= NOW() - INTERVAL '7 days'
                  AND LENGTH(REGEXP_REPLACE(COALESCE(identificador_normalizado, ''), '[^0-9]', '', 'g')) >= 10
                  AND RIGHT(REGEXP_REPLACE(COALESCE(identificador_normalizado, ''), '[^0-9]', '', 'g'), 10) = $1::text
                ORDER BY created_at DESC
                LIMIT 2
            `, [tel10])
            : Promise.resolve({ rows: [] }),

        bunkerClienteId
            ? safeQuery(`
                SELECT id, modo, estado, expires_at, usado_at, domicilio_creado_id,
                       payload_recibido, created_at, updated_at
                FROM public.clientes_domicilios_solicitudes
                WHERE bunker_cliente_id = $1::int
                ORDER BY COALESCE(usado_at, updated_at, created_at) DESC
                LIMIT 3
            `, [bunkerClienteId])
            : Promise.resolve({ rows: [] }),

        bunkerClienteId
            ? safeQuery(`
                SELECT id, alias, direccion, localidad, provincia, es_predeterminado,
                       horario_atencion_desde, horario_atencion_hasta, instrucciones_entrega,
                       coordenadas_validadas, origen_carga
                FROM public.clientes_domicilios
                WHERE bunker_cliente_id = $1::int
                  AND COALESCE(activo, TRUE) = TRUE
                ORDER BY es_predeterminado DESC, id DESC
                LIMIT 3
            `, [bunkerClienteId])
            : Promise.resolve({ rows: [] }),

        lomasIdInt
            ? safeQuery(`
                SELECT id, secuencia, fecha, fecha_entrega, fecha_entrega_real,
                       fecha_asignacion_ruta, estado, estado_logistico, modificado_portal,
                       ventana_estimada_label, nota, fecha_actualizacion
                FROM public.presupuestos
                WHERE id_cliente::text ~ '^0*[0-9]+$'
                  AND NULLIF(REGEXP_REPLACE(TRIM(id_cliente::text), '^0+', ''), '')::int = $1::int
                  AND COALESCE(activo, TRUE) = TRUE
                  AND COALESCE(archivado, FALSE) = FALSE
                  AND LOWER(COALESCE(estado, '')) NOT IN ('anulado', 'anulada', 'cancelado', 'cancelada', 'baja', 'eliminado', 'eliminada')
                  AND COALESCE(fecha_actualizacion, fecha) >= NOW() - INTERVAL '30 days'
                ORDER BY COALESCE(fecha_actualizacion, fecha) DESC, id DESC
                LIMIT 3
            `, [lomasIdInt])
            : Promise.resolve({ rows: [] }),

        lomasIdInt
            ? safeQuery(`
                SELECT id, tipo_cbte, pto_vta, cbte_nro, serie_interna, nro_interno,
                       imp_total, estado, emitida_en, created_at
                FROM public.factura_facturas
                WHERE cliente_id = $1::int
                  AND COALESCE(emitida_en, created_at) >= NOW() - INTERVAL '30 days'
                  AND LOWER(COALESCE(estado, '')) NOT IN ('anulada', 'anulado', 'borrador')
                ORDER BY COALESCE(emitida_en, created_at) DESC, id DESC
                LIMIT 2
            `, [lomasIdInt])
            : Promise.resolve({ rows: [] }),

        (bunkerClienteId || lomasIdInt || codigoBunker)
            ? safeQuery(`
                SELECT id, codigo_sobre, monto_declarado, monto_auditado, estado,
                       modalidad_entrega, fecha_creacion, fecha_auditoria
                FROM public.factura_pagos_efectivo
                WHERE COALESCE(fecha_creacion, NOW()) >= NOW() - INTERVAL '30 days'
                  AND (
                      ($1::text <> '' AND UPPER(TRIM(COALESCE(cliente_id::text, ''))) = $1::text)
                      OR ($2::text <> '' AND TRIM(COALESCE(cliente_id::text, '')) = $2::text)
                      OR ($3::text <> '' AND TRIM(COALESCE(cliente_id::text, '')) = $3::text)
                  )
                ORDER BY COALESCE(fecha_auditoria, fecha_creacion) DESC, id DESC
                LIMIT 2
            `, [codigoBunker, lomasIdInt ? String(lomasIdInt) : '', bunkerClienteId ? String(bunkerClienteId) : ''])
            : Promise.resolve({ rows: [] }),

        (tel8 && (catNorm === 'PROVEEDOR' || !bunkerClienteId))
            ? safeQuery(`
                SELECT id, nombre, cuit, contacto, telefono, email, updated_at
                FROM public.proveedores
                WHERE LENGTH(REGEXP_REPLACE(COALESCE(telefono, ''), '[^0-9]', '', 'g')) >= 8
                  AND RIGHT(REGEXP_REPLACE(COALESCE(telefono, ''), '[^0-9]', '', 'g'), 8) = $1::text
                ORDER BY id DESC
                LIMIT 1
            `, [tel8])
            : Promise.resolve({ rows: [] }),

        (tel8 && (catNorm === 'PROVEEDOR' || !bunkerClienteId))
            ? safeQuery(`
                SELECT id, codigo, razon_social, nombre_marca, localidad, provincia, contacto_nombre, telefono_whatsapp, updated_at
                FROM public.pool_productores
                WHERE COALESCE(activo, TRUE) = TRUE
                  AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g')) >= 8
                  AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g'), 8) = $1::text
                ORDER BY id DESC
                LIMIT 1
            `, [tel8])
            : Promise.resolve({ rows: [] }),

        (tel8 && (catNorm === 'PROVEEDOR' || !bunkerClienteId))
            ? safeQuery(`
                SELECT id, razon_social, nombre_comercial, contacto_nombre, telefono_whatsapp, zonas_cobertura, updated_at
                FROM public.pool_transportistas
                WHERE COALESCE(activo, TRUE) = TRUE
                  AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g')) >= 8
                  AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_whatsapp, ''), '[^0-9]', '', 'g'), 8) = $1::text
                ORDER BY id DESC
                LIMIT 1
            `, [tel8])
            : Promise.resolve({ rows: [] })
    ]);

    const prospectoRow = prospRes.rows[0] || null;
    const prospectoIdParaPool = prospectoRow?.id ? Number(prospectoRow.id) : null;

    // 2. Consultas secundarias dependientes (Pool Mayorista + Órdenes de Compra/Artículos de Proveedor)
    const proveedorRow = provRes.rows[0] || null;
    const prodPoolRow = prodPoolRes.rows[0] || null;
    const transpPoolRow = transpPoolRes.rows[0] || null;

    const [poolOrdRes, ocRes, artProvRes, otpCountRes] = await Promise.all([
        (bunkerClienteId || prospectoIdParaPool || tel10)
            ? safeQuery(`
                SELECT id, codigo_orden, cantidad_cajas, kilos_totales, estado, estado_pago,
                       comprobante_subido_at, created_at, updated_at
                FROM public.pool_ordenes
                WHERE COALESCE(updated_at, created_at) >= NOW() - INTERVAL '45 days'
                  AND (
                      ($1::int IS NOT NULL AND bunker_cliente_id = $1::int)
                      OR ($2::int IS NOT NULL AND prospecto_id = $2::int)
                      OR ($3::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(contacto_whatsapp, ''), '[^0-9]', '', 'g')) >= 10
                          AND RIGHT(REGEXP_REPLACE(COALESCE(contacto_whatsapp, ''), '[^0-9]', '', 'g'), 10) = $3::text)
                  )
                ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
                LIMIT 2
            `, [bunkerClienteId, prospectoIdParaPool, tel10])
            : Promise.resolve({ rows: [] }),

        proveedorRow?.id
            ? safeQuery(`
                SELECT id, estado, fecha_emision, total_estimado, observaciones, created_at, updated_at
                FROM public.ordenes_compra
                WHERE proveedor_id = $1::int
                ORDER BY COALESCE(updated_at, created_at, fecha_emision) DESC, id DESC
                LIMIT 3
            `, [Number(proveedorRow.id)])
            : Promise.resolve({ rows: [] }),

        proveedorRow?.id
            ? safeQuery(`
                SELECT codigo_proveedor, descripcion_proveedor, precio_costo, fecha_actualizacion
                FROM public.articulos_proveedor
                WHERE proveedor_id = $1::int
                ORDER BY fecha_actualizacion DESC NULLS LAST, id DESC
                LIMIT 8
            `, [Number(proveedorRow.id)])
            : Promise.resolve({ rows: [] }),

        (codigoBunker || tel10)
            ? safeQuery(`
                SELECT COUNT(*)::int AS total,
                       MAX(COALESCE(usado_en, created_at)) AS ultimo_at
                FROM public.portal_b2b_otp
                WHERE usado = TRUE
                  AND (
                      ($1::text <> '' AND UPPER(cliente_id) = $1::text)
                      OR ($2::text <> '' AND LENGTH(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g')) >= 10
                          AND RIGHT(REGEXP_REPLACE(COALESCE(telefono_canonico, ''), '[^0-9]', '', 'g'), 10) = $2::text)
                  )
            `, [codigoBunker, tel10])
            : Promise.resolve({ rows: [] })
    ]);

    // 3. Extraer timestamps clave del hilo real de WhatsApp
    const msgsArr = Array.isArray(mensajesRecientes) ? mensajesRecientes : [];
    const msgsReales = msgsArr.filter(esMensajeConversacionalReal);
    let ultimoSalienteMs = 0;
    let ultimoSalienteTexto = '';
    let ultimoEntranteMs = 0;
    let ultimoMsgMs = 0;

    for (const m of msgsReales) {
        const ms = aMsValido(m.fecha_mensaje || m.creado_en || m.fecha);
        if (ms > ultimoMsgMs) ultimoMsgMs = ms;
        if (m.from_me) {
            if (ms >= ultimoSalienteMs) {
                ultimoSalienteMs = ms;
                ultimoSalienteTexto = String(m.cuerpo || '').trim();
            }
        } else if (ms >= ultimoEntranteMs) {
            ultimoEntranteMs = ms;
        }
    }
    if (!ultimoMsgMs && chatRow?.ultimo_mensaje_at) {
        ultimoMsgMs = aMsValido(chatRow.ultimo_mensaje_at);
    }
    if (!ultimoSalienteMs && chatRow?.ultimo_mensaje_from_me && chatRow?.ultimo_mensaje_at) {
        ultimoSalienteMs = aMsValido(chatRow.ultimo_mensaje_at);
        ultimoSalienteTexto = String(chatRow.ultimo_mensaje_texto || '').trim();
    }

    // 4. Armar lista unificada de hitos del sistema (UI + IA)
    const hitos = [];
    const agregarHito = ({ id, ts, tipo, origen, icono, titulo_corto, detalle, nivel = 'info' }) => {
        const ms = aMsValido(ts);
        if (!ms) return;
        hitos.push({
            id: String(id || `${tipo}_${ms}`),
            ts: new Date(ms).toISOString(),
            ts_ms: ms,
            tipo,
            origen: origen || 'LAMDA',
            icono: icono || '⚡',
            titulo_corto: String(titulo_corto || '').trim(),
            detalle: limpiarTextoBreve(detalle || '', 180),
            nivel
        });
    };

    // 4.a Reacciones nativas del contacto sobre burbujas recientes (para no ignorar un 👍🏻)
    for (const m of msgsReales.slice(-10)) {
        const rx = m?.reacciones_json;
        if (rx && typeof rx === 'object' && rx.cliente) {
            const rxTs = rx.cliente_at || m.fecha_mensaje || m.created_at;
            agregarHito({
                id: `rx_${m.id || m.msg_id}`,
                ts: rxTs,
                tipo: 'REACCION_WHATSAPP_CONTACTO',
                origen: 'WHATSAPP',
                icono: String(rx.cliente),
                titulo_corto: `Reaccionó con ${rx.cliente}`,
                detalle: `al mensaje "${limpiarTextoBreve(m.cuerpo || '', 70)}"`,
                nivel: 'info'
            });
        }
    }

    // 4.b Consultas web verificadas
    for (const wc of webRes.rows) {
        agregarHito({
            id: `web_${wc.id}`,
            ts: wc.otp_verificado_at || wc.created_at,
            tipo: 'CONSULTA_WEB_RECIBIDA',
            origen: 'WEB',
            icono: '🌐',
            titulo_corto: `Consulta web ${wc.codigo_consulta || ''}`.trim(),
            detalle: [wc.subgrupo_comercial || wc.perfil, limpiarTextoBreve(wc.mensaje, 90)].filter(Boolean).join(' · '),
            nivel: 'info'
        });
    }

    // 4.c Dossier de origen de prospecto (preservado incluso luego de pasar a CLIENTE_BUNKER)
    let dossierOrigenProspecto = null;
    if (prospectoRow) {
        const docTipo = prospectoRow.tipo_documento || (prospectoRow.cuit_cuil ? 'CUIT' : (prospectoRow.dni ? 'DNI' : ''));
        const docVisual = prospectoRow.cuit_cuil
            ? `CUIT ${formatearCuitVisual(prospectoRow.cuit_cuil)}`
            : (prospectoRow.dni ? `DNI ${formatearDniVisual(prospectoRow.dni)}` : '');
        const horarioStr = (prospectoRow.horario_recepcion_desde || prospectoRow.horario_recepcion_hasta)
            ? `${extraerHoraCorta(prospectoRow.horario_recepcion_desde) || '--:--'} a ${extraerHoraCorta(prospectoRow.horario_recepcion_hasta) || '--:--'}`
            : '';

        dossierOrigenProspecto = {
            id: prospectoRow.id,
            codigo_prospecto: prospectoRow.codigo_prospecto,
            origen_contacto: prospectoRow.origen_contacto,
            estado: prospectoRow.estado,
            nombre_fantasia: prospectoRow.nombre_fantasia || '',
            contacto_nombre: prospectoRow.contacto_nombre || '',
            rubro: prospectoRow.rubro || '',
            localidad: prospectoRow.localidad || prospectoRow.zona || '',
            direccion: prospectoRow.direccion || '',
            entre_calles: prospectoRow.entre_calles || '',
            tiene_mapa: prospectoRow.latitud !== null && prospectoRow.latitud !== undefined && prospectoRow.longitud !== null && prospectoRow.longitud !== undefined,
            horario_recepcion: horarioStr,
            instrucciones_entrega: prospectoRow.instrucciones_entrega || '',
            tipo_documento: docTipo,
            documento_visual: docVisual,
            condicion_iva: prospectoRow.condicion_iva || '',
            email: prospectoRow.email || '',
            convertido_cliente_id: prospectoRow.convertido_cliente_id || null,
            convertido_at: prospectoRow.convertido_at || null,
            cliente_domicilio_id: prospectoRow.cliente_domicilio_id || null
        };

        const yaCargoSolicitud = prospectoRow.origen_contacto === 'PORTAL_B2B_SOLICITUD'
            || Boolean(prospectoRow.cuit_cuil || prospectoRow.dni)
            || String(prospectoRow.notas || '').includes('[Solicitud Portal B2B]');

        if (prospectoRow.origen_contacto === 'WHATSAPP_PREALTA' || String(prospectoRow.notas || '').includes('[Pre-alta rápida generada desde WhatsApp]')) {
            agregarHito({
                id: `prealta_${prospectoRow.id}`,
                ts: prospectoRow.created_at,
                tipo: 'PREALTA_LINK_GENERADO',
                origen: 'PORTAL_B2B',
                icono: '🔗',
                titulo_corto: `Link de alta generado (${prospectoRow.codigo_prospecto})`,
                detalle: [prospectoRow.rubro, prospectoRow.direccion, prospectoRow.localidad].filter(Boolean).join(' · '),
                nivel: 'info'
            });
        }

        if (yaCargoSolicitud) {
            const convMs = aMsValido(prospectoRow.convertido_at);
            const updMs = aMsValido(prospectoRow.updated_at);
            const crMs = aMsValido(prospectoRow.created_at);
            let solTs = prospectoRow.updated_at || prospectoRow.created_at;
            if (prospectoRow.estado === 'CONVERTIDO' && convMs > 0 && updMs >= convMs) {
                solTs = new Date(convMs - 1000).toISOString();
            } else if (!updMs && crMs > 0) {
                solTs = prospectoRow.created_at;
            }
            const detallesSol = [
                docVisual || 'Datos cargados',
                prospectoRow.email || null,
                prospectoRow.direccion ? `${prospectoRow.direccion}${prospectoRow.localidad ? ` (${prospectoRow.localidad})` : ''}` : null,
                horarioStr ? `Recepción ${horarioStr}` : null,
                prospectoRow.instrucciones_entrega ? `Ref: ${prospectoRow.instrucciones_entrega}` : null
            ].filter(Boolean).join(' · ');

            agregarHito({
                id: `sol_alta_${prospectoRow.id}`,
                ts: solTs,
                tipo: 'SOLICITUD_ALTA_B2B_COMPLETADA',
                origen: 'PORTAL_B2B',
                icono: '📝',
                titulo_corto: `Completó formulario de alta B2B (${prospectoRow.codigo_prospecto})`,
                detalle: detallesSol,
                nivel: prospectoRow.estado === 'CONVERTIDO' ? 'info' : 'success'
            });
        }

        if (prospectoRow.estado === 'CONVERTIDO' && prospectoRow.convertido_at) {
            agregarHito({
                id: `alta_ok_${prospectoRow.id}`,
                ts: prospectoRow.convertido_at,
                tipo: 'ALTA_B2B_APROBADA',
                origen: 'BUNKER',
                icono: '✅',
                titulo_corto: `Alta mayorista aprobada (${codigoBunker || 'Cliente Búnker'})`,
                detalle: [
                    docVisual || null,
                    prospectoRow.cliente_domicilio_id ? 'Punto de entrega creado' : null,
                    'Cuenta habilitada para ingresar con celular o DNI/CUIT'
                ].filter(Boolean).join(' · '),
                nivel: 'success'
            });
        }
    }

    // 4.d Logins OTP exitosos en Portal B2B e intentos rechazados
    const totalIngresosPortal = Number(otpCountRes.rows[0]?.total || otpRes.rows.length || 0);
    const ultimoIngresoPortalAt = otpCountRes.rows[0]?.ultimo_at || otpRes.rows[0]?.usado_en || null;
    for (const o of otpRes.rows.slice(0, 2)) {
        agregarHito({
            id: `otp_${o.id}`,
            ts: o.usado_en || o.created_at,
            tipo: 'PORTAL_LOGIN_EXITOSO',
            origen: 'PORTAL_B2B',
            icono: '🔓',
            titulo_corto: 'Ingresó al Portal B2B',
            detalle: `Acceso verificado por WhatsApp${o.contacto_nombre ? ` (${o.contacto_nombre})` : ''}`,
            nivel: 'success'
        });
    }
    for (const inc of intentoNoCliRes.rows) {
        agregarHito({
            id: `nocl_${inc.id}`,
            ts: inc.created_at,
            tipo: 'PORTAL_INTENTO_NO_CLIENTE',
            origen: 'PORTAL_B2B',
            icono: '🚪',
            titulo_corto: 'Intentó entrar al Portal sin cuenta',
            detalle: `Ingresó ${inc.tipo_identificador || 'dato'}: ${inc.identificador_normalizado || ''}`,
            nivel: 'warning'
        });
    }

    // 4.e Puntos de entrega completados en web
    const tieneSolicitudDomicilioPendiente = domSolRes.rows.some(s =>
        String(s.estado || '').toUpperCase() === 'PENDIENTE'
        && (!s.expires_at || aMsValido(s.expires_at) > ahoraMs)
    );
    for (const ds of domSolRes.rows) {
        if (String(ds.estado || '').toUpperCase() === 'COMPLETADA' || ds.usado_at) {
            const p = (ds.payload_recibido && typeof ds.payload_recibido === 'object') ? ds.payload_recibido : {};
            agregarHito({
                id: `domsol_${ds.id}`,
                ts: ds.usado_at || ds.updated_at,
                tipo: 'PUNTO_ENTREGA_COMPLETADO_WEB',
                origen: 'PORTAL_B2B',
                icono: '📍',
                titulo_corto: 'Completó ubicación de entrega en web',
                detalle: [p.direccion || p.alias, p.localidad].filter(Boolean).join(' · ') || 'Coordenadas y horario actualizados',
                nivel: 'success'
            });
        }
    }

    // 4.f Pedidos / Presupuestos / Entregas
    for (const pr of presupRes.rows) {
        const numPed = `#${pr.id}`;
        const rawEstLog = String(pr.estado_logistico || '').trim().toUpperCase();
        const estLog = (rawEstLog && rawEstLog !== 'SIN_ESTADO') ? rawEstLog : '';
        if (estLog === 'ENTREGADO' && pr.fecha_entrega_real) {
            agregarHito({
                id: `ped_ent_${pr.id}`,
                ts: pr.fecha_entrega_real,
                tipo: 'PEDIDO_ENTREGADO',
                origen: 'LOGISTICA',
                icono: '🚚',
                titulo_corto: `Pedido ${numPed} entregado`,
                detalle: pr.ventana_estimada_label || 'Entrega confirmada',
                nivel: 'success'
            });
        } else if (estLog === 'EN_CAMINO' || estLog === 'EN_REPARTO') {
            agregarHito({
                id: `ped_rep_${pr.id}`,
                ts: pr.fecha_asignacion_ruta || pr.fecha_actualizacion || pr.fecha,
                tipo: 'PEDIDO_EN_REPARTO',
                origen: 'LOGISTICA',
                icono: '🚛',
                titulo_corto: `Pedido ${numPed} en reparto`,
                detalle: pr.ventana_estimada_label || 'En hoja de ruta',
                nivel: 'info'
            });
        } else if (pr.modificado_portal) {
            agregarHito({
                id: `ped_mod_${pr.id}`,
                ts: pr.fecha_actualizacion || pr.fecha,
                tipo: 'PEDIDO_MODIFICADO_PORTAL',
                origen: 'PORTAL_B2B',
                icono: '🛒',
                titulo_corto: `Pedido ${numPed} actualizado desde Portal`,
                detalle: `Estado: ${pr.estado || 'abierto'}`,
                nivel: 'info'
            });
        } else {
            agregarHito({
                id: `ped_reg_${pr.id}`,
                ts: pr.fecha_actualizacion || pr.fecha,
                tipo: 'PEDIDO_REGISTRADO',
                origen: 'PEDIDOS',
                icono: '📦',
                titulo_corto: `Pedido ${numPed} registrado`,
                detalle: `Estado: ${pr.estado || 'activo'}${estLog ? ` · ${estLog}` : ''}`,
                nivel: 'info'
            });
        }
    }

    // 4.g Facturas emitidas
    for (const f of facturasRes.rows) {
        const comp = f.cbte_nro
            ? `Cbte ${String(f.pto_vta || '').padStart(4, '0')}-${String(f.cbte_nro).padStart(8, '0')}`
            : `${f.serie_interna || 'INT'} ${f.nro_interno || f.id}`;
        agregarHito({
            id: `fac_${f.id}`,
            ts: f.emitida_en || f.created_at,
            tipo: 'FACTURA_EMITIDA',
            origen: 'FACTURACION',
            icono: '🧾',
            titulo_corto: `Comprobante emitido (${comp})`,
            detalle: f.imp_total ? `Total ${formatearMontoArs(f.imp_total)}` : (f.estado || 'Emitida'),
            nivel: 'info'
        });
    }

    // 4.h Sobres de efectivo / Ensobrado
    for (const sb of sobresRes.rows) {
        const auditado = Boolean(sb.fecha_auditoria) || String(sb.estado || '').toUpperCase() === 'AUDITADO' || String(sb.estado || '').toUpperCase() === 'ACREDITADO';
        agregarHito({
            id: `sobre_${sb.id}`,
            ts: auditado ? (sb.fecha_auditoria || sb.fecha_creacion) : sb.fecha_creacion,
            tipo: auditado ? 'SOBRE_AUDITADO' : 'SOBRE_EFECTIVO_DECLARADO',
            origen: 'PAGOS',
            icono: '💵',
            titulo_corto: auditado
                ? `Sobre ${sb.codigo_sobre || ''} auditado`.trim()
                : `Declaró sobre ${sb.codigo_sobre || ''}`.trim(),
            detalle: `${formatearMontoArs(auditado ? (sb.monto_auditado || sb.monto_declarado) : sb.monto_declarado)} · ${sb.estado || 'PENDIENTE'}`,
            nivel: auditado ? 'success' : 'warning'
        });
    }

    // 4.i Pool Mayorista
    for (const po of poolOrdRes.rows) {
        agregarHito({
            id: `pool_${po.id}`,
            ts: po.comprobante_subido_at || po.updated_at || po.created_at,
            tipo: 'RESERVA_POOL_MAYORISTA',
            origen: 'POOL',
            icono: '🧺',
            titulo_corto: `Reserva Pool ${po.codigo_orden || ''}`.trim(),
            detalle: `${po.cantidad_cajas || 0} cajas (${po.kilos_totales || 0} kg) · ${po.estado || ''}`,
            nivel: 'info'
        });
    }

    // 4.j Dossier de Proveedor / Productor / Transportista
    let dossierProveedor = null;
    if (proveedorRow || prodPoolRow || transpPoolRow) {
        const ocsActivas = ocRes.rows.filter(oc => !['CANCELADA', 'ANULADA', 'CERRADA', 'RECIBIDA', 'FINALIZADA'].includes(String(oc.estado || '').toUpperCase()));
        dossierProveedor = {
            es_proveedor_registrado: true,
            proveedor_id: proveedorRow?.id || null,
            nombre: proveedorRow?.nombre || prodPoolRow?.nombre_marca || transpPoolRow?.nombre_comercial || '',
            cuit: proveedorRow?.cuit || '',
            contacto: proveedorRow?.contacto || prodPoolRow?.contacto_nombre || transpPoolRow?.contacto_nombre || '',
            email: proveedorRow?.email || '',
            es_productor_pool: Boolean(prodPoolRow),
            es_transportista_pool: Boolean(transpPoolRow),
            ordenes_compra_recientes: ocRes.rows.map(oc => ({
                id: oc.id,
                estado: oc.estado,
                fecha_emision: oc.fecha_emision,
                total_estimado: Number(oc.total_estimado || 0),
                observaciones: limpiarTextoBreve(oc.observaciones || '', 90)
            })),
            tiene_oc_activa: ocsActivas.length > 0,
            articulos_vinculados: artProvRes.rows.map(a => ({
                codigo: a.codigo_proveedor || '',
                descripcion: a.descripcion_proveedor || '',
                precio_costo: Number(a.precio_costo || 0),
                actualizado: a.fecha_actualizacion || null
            }))
        };

        for (const oc of ocRes.rows.slice(0, 2)) {
            agregarHito({
                id: `oc_${oc.id}`,
                ts: oc.updated_at || oc.created_at || oc.fecha_emision,
                tipo: 'ORDEN_COMPRA_PROVEEDOR',
                origen: 'COMPRAS',
                icono: '📋',
                titulo_corto: `Orden de Compra #${oc.id} (${oc.estado || 'EMITIDA'})`,
                detalle: [oc.total_estimado ? `Est. ${formatearMontoArs(oc.total_estimado)}` : null, limpiarTextoBreve(oc.observaciones, 60)].filter(Boolean).join(' · '),
                nivel: ocsActivas.some(x => x.id === oc.id) ? 'warning' : 'info'
            });
        }
    }

    // Ordenar hitos ASC y tomar los últimos 12 relevantes
    hitos.sort((a, b) => a.ts_ms - b.ts_ms);
    const hitosRecientes = hitos.slice(-12);
    const ultimoHitoTs = hitosRecientes.length > 0 ? hitosRecientes[hitosRecientes.length - 1].ts : '';

    // 5. Calcular Delta Operativo Determinista (prioridad de mayor a menor urgencia)
    let altaB2bPendienteAprobar = false;
    let altaB2bAprobadaSinAvisar = false;
    let deltaOperativo = { ...resultadoVacio.delta_operativo };

    const ultimoHitoDeTipo = (tipo) => {
        for (let i = hitos.length - 1; i >= 0; i--) {
            if (hitos[i].tipo === tipo) return hitos[i];
        }
        return null;
    };

    const hitoSolAlta = ultimoHitoDeTipo('SOLICITUD_ALTA_B2B_COMPLETADA');
    const hitoAltaOk = ultimoHitoDeTipo('ALTA_B2B_APROBADA');
    const hitoOtp = ultimoHitoDeTipo('PORTAL_LOGIN_EXITOSO');
    const hitoDomWeb = ultimoHitoDeTipo('PUNTO_ENTREGA_COMPLETADO_WEB');
    const hitoSobre = ultimoHitoDeTipo('SOBRE_EFECTIVO_DECLARADO');
    const hitoPedido = [...hitos].reverse().find(h => ['PEDIDO_REGISTRADO', 'PEDIDO_MODIFICADO_PORTAL', 'PEDIDO_EN_REPARTO', 'PEDIDO_ENTREGADO'].includes(h.tipo)) || null;
    const hitoIntentoNoCli = ultimoHitoDeTipo('PORTAL_INTENTO_NO_CLIENTE');

    const yaAvisoHabilitacionPostAlta = Boolean(
        hitoAltaOk
        && ultimoSalienteMs >= (hitoAltaOk.ts_ms - 90000)
        && /(habilit|activ|cuenta\s+mayorista|portal\.lamdaser\.com(?!\/\?alta=))/i.test(ultimoSalienteTexto)
    );

    const dosDiasMs = 48 * 3600 * 1000;
    const tresDiasMs = 72 * 3600 * 1000;
    const sieteDiasMs = 7 * 24 * 3600 * 1000;
    const catorceDiasMs = 14 * 24 * 3600 * 1000;

    if (!bunkerClienteId && prospectoRow && String(prospectoRow.estado || '').toUpperCase() !== 'CONVERTIDO'
        && (prospectoRow.origen_contacto === 'PORTAL_B2B_SOLICITUD' || prospectoRow.cuit_cuil || prospectoRow.dni)) {
        altaB2bPendienteAprobar = true;
        const detResumen = [
            dossierOrigenProspecto?.documento_visual,
            dossierOrigenProspecto?.direccion,
            dossierOrigenProspecto?.horario_recepcion ? `horario ${dossierOrigenProspecto.horario_recepcion}` : null,
            dossierOrigenProspecto?.instrucciones_entrega ? `ref. "${dossierOrigenProspecto.instrucciones_entrega}"` : null
        ].filter(Boolean).join(' · ');

        deltaOperativo = {
            activo: true,
            codigo: 'SOLICITUD_ALTA_RECIBIDA_FALTA_APROBAR',
            prioridad: 100,
            requiere_accion: 'APROBAR_ALTA_PORTAL',
            badge_bandeja: '🟢 Completó alta · Aprobar',
            cintilla_copiloto: `Completó el formulario de alta (${detResumen || prospectoRow.codigo_prospecto}) — listo para aprobar en 1 clic`,
            resumen_para_ia: `El contacto YA COMPLETÓ el formulario de alta mayorista (${prospectoRow.codigo_prospecto}: ${detResumen}). Todavía está pendiente de aprobación por Martín.`,
            directiva_ia: 'PROHIBIDO volver a pasarle el link ?alta=, pedirle que complete datos o preguntarle si pudo entrar al link. Informá en 1 línea natural que recibiste sus datos y ya lo estás habilitando (y avisale a Martín en explicacion_razonamiento que puede tocar "✅ Aprobar Portal").',
            prohibir_frases_tipo: ['alta=', 'pudiste ingresar', 'pudiste cargar', 'completá cuit', 'cargá tus datos'],
            sugerir_mensaje_base: 'Recibí tus datos, en un toque te habilito la cuenta mayorista y te aviso para que entres con tu celular'
        };
    } else if (bunkerClienteId && hitoAltaOk && totalIngresosPortal === 0 && !yaAvisoHabilitacionPostAlta) {
        altaB2bAprobadaSinAvisar = true;
        const docTipoTxt = dossierOrigenProspecto?.tipo_documento === 'CUIT' ? 'CUIT' : (dossierOrigenProspecto?.tipo_documento === 'DNI' ? 'DNI' : 'documento');
        const extraHor = dossierOrigenProspecto?.horario_recepcion ? ` (recepción ${dossierOrigenProspecto.horario_recepcion})` : '';
        deltaOperativo = {
            activo: true,
            codigo: 'ALTA_APROBADA_FALTA_AVISAR_CLIENTE',
            prioridad: 95,
            requiere_accion: 'AVISAR_CUENTA_HABILITADA',
            badge_bandeja: '🟡 Alta aprobada · Avisar',
            cintilla_copiloto: `Cuenta ${codigoBunker} aprobada tras el último WhatsApp — falta avisarle al cliente`,
            resumen_para_ia: `La cuenta mayorista ${codigoBunker} YA FUE APROBADA (${formatearFechaHoraAr(hitoAltaOk.ts)})${dossierOrigenProspecto?.documento_visual ? ` con ${dossierOrigenProspecto.documento_visual}` : ''}${extraHor}, pero TODAVÍA NO SE LE AVISÓ por WhatsApp al cliente.`,
            directiva_ia: `DECISIÓN OBLIGATORIA: Este cliente YA TIENE SU CUENTA HABILITADA. PROHIBIDO preguntarle si pudo ingresar al link, si pudo cargar los datos de la invitación o pedirle que llene un formulario. Proponé en Opción 1 avisarle en 1ra persona singular (cortito y acorde a la hora actual de Argentina) que ya le habilitaste la cuenta mayorista y puede entrar a https://portal.lamdaser.com con su celular o su ${docTipoTxt} (sin contraseña) para ver toda la lista actualizada. En Opción 2 podés sumar en media línea la referencia natural a su zona/horario${extraHor} si aporta.`,
            prohibir_frases_tipo: ['pudiste ingresar', 'pudiste cargar', 'datos de la invitación', 'activar la cuenta', 'alta='],
            sugerir_mensaje_base: `Ya te habilité la cuenta mayorista. Entrá a https://portal.lamdaser.com con tu celular o ${docTipoTxt} para ver toda la lista actualizada`
        };
    } else if (bunkerClienteId && hitoOtp && (ahoraMs - hitoOtp.ts_ms) <= tresDiasMs && hitoOtp.ts_ms > ultimoSalienteMs && (!hitoPedido || hitoPedido.ts_ms < hitoOtp.ts_ms)) {
        deltaOperativo = {
            activo: true,
            codigo: 'CLIENTE_PRIMER_INGRESO_PORTAL_RECIENTE',
            prioridad: 80,
            requiere_accion: null,
            badge_bandeja: '🔵 Entró al Portal',
            cintilla_copiloto: `Ingresó al Portal B2B el ${formatearFechaHoraAr(hitoOtp.ts)} después del último WhatsApp`,
            resumen_para_ia: `El cliente YA INGRESÓ al Portal B2B el ${formatearFechaHoraAr(hitoOtp.ts)} y vio la lista de precios (aún no envió pedido tras ese ingreso).`,
            directiva_ia: 'PROHIBIDO preguntarle si pudo entrar al portal o reenviarle instrucciones de acceso. Reconocé con naturalidad que ya estuvo viendo la lista y consultale en corto si necesitó algo o tiene alguna duda.',
            prohibir_frases_tipo: ['pudiste ingresar', 'pudiste entrar', 'datos de la invitación'],
            sugerir_mensaje_base: ''
        };
    } else if (hitoDomWeb && (ahoraMs - hitoDomWeb.ts_ms) <= sieteDiasMs && hitoDomWeb.ts_ms > ultimoSalienteMs) {
        deltaOperativo = {
            activo: true,
            codigo: 'PUNTO_ENTREGA_COMPLETADO_POST_CHAT',
            prioridad: 78,
            requiere_accion: null,
            badge_bandeja: '📍 Ubicación cargada',
            cintilla_copiloto: `Completó su punto de entrega en web (${hitoDomWeb.detalle})`,
            resumen_para_ia: `Después del último WhatsApp, el cliente completó en la web su punto de entrega (${hitoDomWeb.detalle}).`,
            directiva_ia: 'PROHIBIDO volver a pedirle la ubicación o dirección. Acusá recibo natural de los datos cargados si corresponde.',
            prohibir_frases_tipo: ['pasame la dirección', 'marcá en el mapa'],
            sugerir_mensaje_base: ''
        };
    } else if (hitoSobre && (ahoraMs - hitoSobre.ts_ms) <= sieteDiasMs && hitoSobre.ts_ms > ultimoSalienteMs) {
        deltaOperativo = {
            activo: true,
            codigo: 'SOBRE_EFECTIVO_CARGADO_POST_CHAT',
            prioridad: 76,
            requiere_accion: null,
            badge_bandeja: '💵 Sobre declarado',
            cintilla_copiloto: `${hitoSobre.titulo_corto} (${hitoSobre.detalle})`,
            resumen_para_ia: `Después del último WhatsApp, el cliente declaró un sobre de efectivo en el sistema (${hitoSobre.titulo_corto} · ${hitoSobre.detalle}).`,
            directiva_ia: 'No le vuelvas a pedir que declare o arme el sobre. Tené presente que ya está registrado en el sistema.',
            prohibir_frases_tipo: ['armá el sobre'],
            sugerir_mensaje_base: ''
        };
    } else if (hitoPedido && (ahoraMs - hitoPedido.ts_ms) <= dosDiasMs && hitoPedido.ts_ms > ultimoSalienteMs) {
        deltaOperativo = {
            activo: true,
            codigo: 'PEDIDO_O_ENTREGA_POST_CHAT',
            prioridad: 72,
            requiere_accion: null,
            badge_bandeja: hitoPedido.titulo_corto,
            cintilla_copiloto: `${hitoPedido.titulo_corto} (${hitoPedido.detalle})`,
            resumen_para_ia: `Después del último WhatsApp se registró en el sistema: ${hitoPedido.titulo_corto} (${hitoPedido.detalle}).`,
            directiva_ia: 'Tomá en cuenta este estado exacto del pedido/entrega en tu sugerencia para no quedar desactualizado.',
            prohibir_frases_tipo: [],
            sugerir_mensaje_base: ''
        };
    } else if (!bunkerClienteId && hitoIntentoNoCli && (ahoraMs - hitoIntentoNoCli.ts_ms) <= tresDiasMs) {
        deltaOperativo = {
            activo: true,
            codigo: 'INTENTO_LOGIN_PORTAL_RECHAZADO_RECIENTE',
            prioridad: 70,
            requiere_accion: 'ENVIAR_LINK_ALTA',
            badge_bandeja: '🚪 Intentó entrar',
            cintilla_copiloto: `Intentó ingresar al Portal B2B sin cuenta el ${formatearFechaHoraAr(hitoIntentoNoCli.ts)}`,
            resumen_para_ia: `El contacto intentó ingresar a portal.lamdaser.com el ${formatearFechaHoraAr(hitoIntentoNoCli.ts)} sin tener cuenta mayorista activa.`,
            directiva_ia: 'Facilitale el link de alta rápida (?alta=<token>) en 1 línea clara para que cargue CUIT, CUIL o DNI y quede habilitado.',
            prohibir_frases_tipo: [],
            sugerir_mensaje_base: ''
        };
    } else if (bunkerClienteId && hitoAltaOk && (ahoraMs - hitoAltaOk.ts_ms) <= catorceDiasMs && totalIngresosPortal === 0 && yaAvisoHabilitacionPostAlta) {
        const docTipoTxt = dossierOrigenProspecto?.tipo_documento === 'CUIT' ? 'CUIT' : (dossierOrigenProspecto?.tipo_documento === 'DNI' ? 'DNI' : 'documento');
        deltaOperativo = {
            activo: true,
            codigo: 'CLIENTE_RECIEN_ALTA_SIN_PRIMER_INGRESO',
            prioridad: 60,
            requiere_accion: null,
            badge_bandeja: '⏳ Alta sin 1er ingreso',
            cintilla_copiloto: `Cuenta ${codigoBunker} habilitada y avisada — aún no registró su 1er ingreso al Portal`,
            resumen_para_ia: `Cliente recién dado de alta (${codigoBunker}) que ya fue avisado pero aún no registró su primer ingreso OTP a https://portal.lamdaser.com.`,
            directiva_ia: `Mantené memoria de su rubro/zona de origen. Si le recordás el acceso, recordale que entra directo en https://portal.lamdaser.com con su celular o ${docTipoTxt} (sin contraseña ni volver a completar formulario).`,
            prohibir_frases_tipo: ['cargar los datos de la invitación', 'alta='],
            sugerir_mensaje_base: ''
        };
    } else if (dossierProveedor?.tiene_oc_activa) {
        const oc = dossierProveedor.ordenes_compra_recientes[0];
        deltaOperativo = {
            activo: true,
            codigo: 'ORDEN_COMPRA_PROVEEDOR_ACTIVA',
            prioridad: 55,
            requiere_accion: null,
            badge_bandeja: `📋 OC #${oc.id}`,
            cintilla_copiloto: `Proveedor registrado · OC #${oc.id} (${oc.estado})`,
            resumen_para_ia: `Proveedor registrado (${dossierProveedor.nombre}) con Orden de Compra activa #${oc.id} (${oc.estado}).`,
            directiva_ia: 'Tené presente la OC activa y sus artículos vinculados al redactar la respuesta de compras. Aislamiento estricto: cero links de portal de clientes ni precios de venta.',
            prohibir_frases_tipo: ['portal.lamdaser.com', 'cuenta corriente'],
            sugerir_mensaje_base: ''
        };
    }

    // 6. Construir línea de tiempo cronológica intercalada (mensajes WA + hitos sistema)
    const eventosTexto = [];
    for (const m of msgsArr.slice(-14)) {
        const ms = aMsValido(m.fecha_mensaje || m.creado_en || m.fecha);
        const fTxt = ms ? formatearFechaHoraAr(ms) : '';
        const quien = m.from_me ? 'NOSOTROS (Martín/LAMDA)' : 'INTERLOCUTOR';
        const cuerpoRaw = String(m.cuerpo || '').replace(/\s+/g, ' ').trim();
        const fnRaw = String(m.media_filename || '').trim();
        const esAudioSinTr = (m.tipo_mensaje === 'ptt' || m.tipo_mensaje === 'audio')
            && (!cuerpoRaw || cuerpoRaw === '🎤 Mensaje de audio');
        let cuerpoFinal = esAudioSinTr
            ? (m.from_me ? '[audio enviado por Martín sin transcripción]' : '[audio del interlocutor sin transcripción]')
            : cuerpoRaw;
        if (fnRaw && !cuerpoFinal.includes(fnRaw)) {
            cuerpoFinal = `[Adjunto: ${fnRaw}] ${cuerpoFinal}`.trim();
        }
        eventosTexto.push({
            ts_ms: ms,
            linea: `[${fTxt}] ${quien}: ${cuerpoFinal}`
        });
    }
    for (const h of hitosRecientes) {
        if (h.tipo === 'PREALTA_LINK_GENERADO' && hitoSolAlta) continue;
        eventosTexto.push({
            ts_ms: h.ts_ms,
            linea: `[${formatearFechaHoraAr(h.ts_ms)}] ⚡ [EVENTO SISTEMA · ${h.origen}]: ${h.titulo_corto}${h.detalle ? ` — ${h.detalle}` : ''}`
        });
    }
    eventosTexto.sort((a, b) => a.ts_ms - b.ts_ms);
    const historialOmnicanalTexto = eventosTexto.map(e => e.linea).join('\n');

    return {
        delta_operativo: deltaOperativo,
        hitos_sistema_ui: hitosRecientes.map(h => ({
            id: h.id,
            ts: h.ts,
            tipo: h.tipo,
            origen: h.origen,
            icono: h.icono,
            titulo_corto: h.titulo_corto,
            detalle: h.detalle,
            nivel: h.nivel
        })),
        hitos_recientes: hitosRecientes.map(h => `${formatearFechaHoraAr(h.ts_ms)} · ${h.titulo_corto}${h.detalle ? ` (${h.detalle})` : ''}`),
        historial_omnicanal_texto: historialOmnicanalTexto,
        ultimo_hito_ts: ultimoHitoTs,
        dossier_origen_prospecto: dossierOrigenProspecto,
        dossier_proveedor: dossierProveedor,
        domicilios_activos: domActivosRes.rows.map(d => ({
            alias: d.alias || '',
            direccion: d.direccion || '',
            localidad: d.localidad || '',
            es_predeterminado: Boolean(d.es_predeterminado),
            horario_desde: extraerHoraCorta(d.horario_atencion_desde),
            horario_hasta: extraerHoraCorta(d.horario_atencion_hasta),
            instrucciones_entrega: d.instrucciones_entrega || '',
            coordenadas_validadas: Boolean(d.coordenadas_validadas)
        })),
        metricas_portal: {
            total_ingresos_portal: totalIngresosPortal,
            ultimo_ingreso_portal_at: ultimoIngresoPortalAt ? new Date(ultimoIngresoPortalAt).toISOString() : null,
            tiene_solicitud_domicilio_pendiente: tieneSolicitudDomicilioPendiente
        },
        alta_b2b_pendiente_aprobar: altaB2bPendienteAprobar,
        alta_b2b_aprobada_sin_avisar: altaB2bAprobadaSinAvisar
    };
}

module.exports = {
    construirContextoOmnicanalChatWa,
    formatearFechaHoraAr
};
