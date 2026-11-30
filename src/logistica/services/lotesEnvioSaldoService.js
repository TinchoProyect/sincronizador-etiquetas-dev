'use strict';

const crypto = require('crypto');
const {
    normalizarTelefonoCanonicoAR,
    sanitizarEmailReal
} = require('./portalB2BAccesoService');

const VENTANA_IDEMPOTENCIA_MINUTOS_DEFAULT = 20;

const INDICES_LOTES_ESPERADOS = [
    'idx_cc_lotes_envio_estado',
    'idx_cc_lotes_envio_items_lote_orden',
    'idx_cc_lotes_envio_items_idemp_reciente',
    'idx_cc_lotes_envio_items_idemp_key'
];

if (!globalThis.__lamdaLotesEnvioCCState) {
    globalThis.__lamdaLotesEnvioCCState = {
        chain: Promise.resolve(),
        activos: new Set()
    };
}

function normalizarModoCorteIdemp(modoCorte) {
    const raw = String(modoCorte || 'todo').trim().toLowerCase();
    return raw === 'ultimo_cero' ? 'ultimo_cero' : 'todo';
}

function normalizarDestinoIdemp(canal, destino) {
    const canalUp = String(canal || '').trim().toUpperCase();
    if (canalUp === 'WHATSAPP') {
        return normalizarTelefonoCanonicoAR(destino) || String(destino || '').replace(/\D/g, '');
    }
    return sanitizarEmailReal(destino) || String(destino || '').trim().toLowerCase();
}

function calcularHuellaIdempotenciaSaldo({
    cuentaCorrienteId,
    canal,
    destino,
    filename,
    saldoConsolidado,
    modoCorte,
    detallado
}) {
    const canalUp = String(canal || 'WHATSAPP').trim().toUpperCase();
    const destinoCanon = normalizarDestinoIdemp(canalUp, destino);
    const saldoNorm = Number.isFinite(Number(saldoConsolidado)) ? Number(saldoConsolidado).toFixed(2) : '0.00';
    const base = [
        Number(cuentaCorrienteId) || 0,
        canalUp,
        destinoCanon,
        String(filename || '').trim(),
        saldoNorm,
        normalizarModoCorteIdemp(modoCorte),
        detallado ? '1' : '0'
    ].join('|');
    return crypto.createHash('sha256').update(base).digest('hex').slice(0, 40);
}

function formatearMensajeDuplicado(minutosDesdeEnvio) {
    const min = Math.max(0, Math.round(Number(minutosDesdeEnvio) || 0));
    if (min < 1) {
        return '⏭️ Ya enviado hace menos de 1 min — evitado duplicado';
    }
    return `⏭️ Ya enviado hace ${min} min — evitado duplicado`;
}

function extraerSaldoTextoMensajeWa(cuerpo) {
    const m = /\*Saldo consolidado actual:\*\s*\*([^*]+)\*/i.exec(String(cuerpo || ''));
    return m ? m[1].trim() : null;
}

/**
 * Migración idempotente con fast-path 100% solo lectura (0 DDL en arranques posteriores).
 */
async function asegurarEsquemaLotesEnvioCC(runner) {
    if (!runner || typeof runner.query !== 'function') {
        return { ok: false, fast_path: false, ddl_emitidos: 0, error: 'Runner DB inválido' };
    }

    const [tblRes, idxRes] = await Promise.all([
        runner.query(`
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name IN ('cc_lotes_envio', 'cc_lotes_envio_items', 'crm_whatsapp_mensajes')
        `),
        runner.query(`
            SELECT indexname
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND indexname = ANY($1::text[])
        `, [[...INDICES_LOTES_ESPERADOS, 'idx_crm_wa_msg_idemp_doc']])
    ]);

    const tablas = new Set(tblRes.rows.map(r => r.table_name));
    const indices = new Set(idxRes.rows.map(r => r.indexname));
    const tieneCrmMsgs = tablas.has('crm_whatsapp_mensajes');
    const faltanIndicesLote = INDICES_LOTES_ESPERADOS.some(n => !indices.has(n));
    const faltaIndiceCrm = tieneCrmMsgs && !indices.has('idx_crm_wa_msg_idemp_doc');

    if (tablas.has('cc_lotes_envio') && tablas.has('cc_lotes_envio_items') && !faltanIndicesLote && !faltaIndiceCrm) {
        return { ok: true, fast_path: true, ddl_emitidos: 0 };
    }

    let ddlEmitidos = 0;

    if (!tablas.has('cc_lotes_envio') || !tablas.has('cc_lotes_envio_items')) {
        await runner.query(`
            CREATE TABLE IF NOT EXISTS public.cc_lotes_envio (
                id BIGSERIAL PRIMARY KEY,
                estado VARCHAR(30) NOT NULL DEFAULT 'EN_PROGRESO',
                creado_por VARCHAR(120) DEFAULT NULL,
                detallado_forzado BOOLEAN NOT NULL DEFAULT FALSE,
                forzar_reenvio BOOLEAN NOT NULL DEFAULT FALSE,
                cancelado_solicitado BOOLEAN NOT NULL DEFAULT FALSE,
                total_clientes INTEGER NOT NULL DEFAULT 0,
                total_items INTEGER NOT NULL DEFAULT 0,
                metadatos JSONB NOT NULL DEFAULT '{}'::jsonb,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                started_at TIMESTAMPTZ DEFAULT NULL,
                finished_at TIMESTAMPTZ DEFAULT NULL,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE TABLE IF NOT EXISTS public.cc_lotes_envio_items (
                id BIGSERIAL PRIMARY KEY,
                lote_id BIGINT NOT NULL REFERENCES public.cc_lotes_envio(id) ON DELETE CASCADE,
                orden INTEGER NOT NULL DEFAULT 0,
                cliente_id INTEGER NOT NULL,
                cuenta_corriente_id INTEGER NOT NULL,
                codigo_bunker_cliente VARCHAR(50) NOT NULL,
                cliente_nombre VARCHAR(255) NOT NULL,
                saldo_consolidado NUMERIC(15, 2) DEFAULT NULL,
                saldo_fmt VARCHAR(60) DEFAULT NULL,
                portal_modo VARCHAR(40) DEFAULT NULL,
                canal VARCHAR(20) NOT NULL,
                destino VARCHAR(180) NOT NULL,
                destino_etiqueta VARCHAR(180) DEFAULT NULL,
                filename VARCHAR(255) DEFAULT NULL,
                modo_corte VARCHAR(40) DEFAULT NULL,
                detallado BOOLEAN NOT NULL DEFAULT FALSE,
                idempotency_key VARCHAR(128) DEFAULT NULL,
                estado VARCHAR(30) NOT NULL DEFAULT 'EN_COLA',
                msg_id VARCHAR(180) DEFAULT NULL,
                detalle TEXT DEFAULT NULL,
                error_codigo VARCHAR(60) DEFAULT NULL,
                simulated BOOLEAN NOT NULL DEFAULT FALSE,
                duplicado_previo_at TIMESTAMPTZ DEFAULT NULL,
                duplicado_previo_msg_id VARCHAR(180) DEFAULT NULL,
                started_at TIMESTAMPTZ DEFAULT NULL,
                finished_at TIMESTAMPTZ DEFAULT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );
        `);
        ddlEmitidos += 1;
    }

    if (faltanIndicesLote) {
        await runner.query(`
            CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_estado
                ON public.cc_lotes_envio (estado, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_lote_orden
                ON public.cc_lotes_envio_items (lote_id, orden, id);
            CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_idemp_reciente
                ON public.cc_lotes_envio_items (cuenta_corriente_id, canal, destino, created_at DESC)
                WHERE estado IN ('ENVIANDO', 'ENVIADO');
            CREATE INDEX IF NOT EXISTS idx_cc_lotes_envio_items_idemp_key
                ON public.cc_lotes_envio_items (idempotency_key, created_at DESC)
                WHERE idempotency_key IS NOT NULL AND estado IN ('ENVIANDO', 'ENVIADO');
        `);
        ddlEmitidos += 1;
    }

    if (faltaIndiceCrm) {
        await runner.query(`
            CREATE INDEX IF NOT EXISTS idx_crm_wa_msg_idemp_doc
                ON public.crm_whatsapp_mensajes (chat_id, media_filename, fecha_mensaje DESC)
                WHERE from_me = true AND media_filename IS NOT NULL;
        `);
        ddlEmitidos += 1;
    }

    return { ok: true, fast_path: false, ddl_emitidos: ddlEmitidos };
}

/**
 * Verifica en ventana corta (default 20 min) si ya se envió o está enviándose exactamente
 * este resumen de cuenta corriente a ese destino, consultando lotes recientes y `crm_whatsapp_mensajes`.
 */
async function verificarDuplicadoEnvioSaldoReciente(runner, {
    cuentaCorrienteId,
    canal = 'WHATSAPP',
    destino,
    filename,
    saldoConsolidado = null,
    saldoFmt = null,
    modoCorte = 'todo',
    detallado = false,
    idempotencyKey = null,
    excludeItemId = null,
    ventanaMinutos = VENTANA_IDEMPOTENCIA_MINUTOS_DEFAULT
}) {
    if (!runner || typeof runner.query !== 'function') {
        return { duplicado: false };
    }

    const canalUp = String(canal || 'WHATSAPP').trim().toUpperCase();
    const destinoCanon = normalizarDestinoIdemp(canalUp, destino);
    if (!destinoCanon) {
        return { duplicado: false };
    }

    const ventana = Math.max(1, Number(ventanaMinutos) || VENTANA_IDEMPOTENCIA_MINUTOS_DEFAULT);
    const huella = idempotencyKey || calcularHuellaIdempotenciaSaldo({
        cuentaCorrienteId,
        canal: canalUp,
        destino: destinoCanon,
        filename,
        saldoConsolidado,
        modoCorte,
        detallado
    });

    // 1. Verificar en lotes recientes (cubre envíos en curso ENVIANDO o completados ENVIADO)
    try {
        const resLote = await runner.query(`
            SELECT id, estado, msg_id,
                   COALESCE(finished_at, started_at, created_at) AS enviado_at,
                   GREATEST(0, EXTRACT(EPOCH FROM (NOW() - COALESCE(finished_at, started_at, created_at))) / 60.0) AS minutos_desde_envio
            FROM public.cc_lotes_envio_items
            WHERE id <> COALESCE($1::bigint, -1)
              AND idempotency_key = $2
              AND estado IN ('ENVIANDO', 'ENVIADO')
              AND COALESCE(finished_at, started_at, created_at) >= NOW() - ($3::numeric * INTERVAL '1 minute')
            ORDER BY COALESCE(finished_at, started_at, created_at) DESC, id DESC
            LIMIT 1
        `, [excludeItemId ? Number(excludeItemId) : null, huella, ventana]);

        if (resLote.rows.length > 0) {
            const row = resLote.rows[0];
            return {
                duplicado: true,
                fuente: 'lote_activo',
                estado_previo: row.estado,
                enviado_at: row.enviado_at,
                msg_id_previo: row.msg_id || null,
                minutos_desde_envio: Math.round(Number(row.minutos_desde_envio || 0)),
                huella,
                mensaje: row.estado === 'ENVIANDO'
                    ? '⏭️ Envío ya en curso para este contacto — evitado duplicado'
                    : formatearMensajeDuplicado(row.minutos_desde_envio)
            };
        }
    } catch (errLoteCheck) {
        // Si la tabla todavía no existe en un entorno puntual, continuar con crm_whatsapp_mensajes
        if (!/does not exist/i.test(errLoteCheck.message || '')) {
            console.warn('⚠️ [LOTES-CC] Error verificando idempotencia en cc_lotes_envio_items:', errLoteCheck.message);
        }
    }

    // 2. Verificar en crm_whatsapp_mensajes (cubre envíos individuales o previos desde cualquier origen)
    if (canalUp === 'WHATSAPP' && filename) {
        const digits = destinoCanon.replace(/\D/g, '');
        const cola10 = digits.length >= 10 ? digits.slice(-10) : digits;
        const chatIdExacto = `${digits}@c.us`;

        try {
            const resCrm = await runner.query(`
                SELECT msg_id, chat_id, media_filename, cuerpo,
                       GREATEST(fecha_mensaje, COALESCE(created_at, fecha_mensaje)) AS ref_ts,
                       GREATEST(0, EXTRACT(EPOCH FROM (LOCALTIMESTAMP - GREATEST(fecha_mensaje, COALESCE(created_at, fecha_mensaje)))) / 60.0) AS minutos_desde_envio
                FROM public.crm_whatsapp_mensajes
                WHERE from_me = true
                  AND media_filename = $1
                  AND (
                      chat_id = $2
                      OR ($3 <> '' AND RIGHT(REGEXP_REPLACE(SPLIT_PART(chat_id, '@', 1), '[^0-9]', '', 'g'), 10) = $3)
                  )
                  AND GREATEST(fecha_mensaje, COALESCE(created_at, fecha_mensaje)) >= LOCALTIMESTAMP - ($4::numeric * INTERVAL '1 minute')
                ORDER BY GREATEST(fecha_mensaje, COALESCE(created_at, fecha_mensaje)) DESC, id DESC
                LIMIT 1
            `, [String(filename).trim(), chatIdExacto, cola10, ventana]);

            if (resCrm.rows.length > 0) {
                const row = resCrm.rows[0];
                const saldoMsgPrevio = extraerSaldoTextoMensajeWa(row.cuerpo);
                const saldoActualNorm = saldoFmt ? String(saldoFmt).trim() : null;
                const saldoCambio = Boolean(saldoMsgPrevio && saldoActualNorm && saldoMsgPrevio !== saldoActualNorm);

                if (!saldoCambio) {
                    return {
                        duplicado: true,
                        fuente: 'crm_whatsapp_mensajes',
                        estado_previo: 'ENVIADO',
                        enviado_at: row.ref_ts,
                        msg_id_previo: row.msg_id || null,
                        minutos_desde_envio: Math.round(Number(row.minutos_desde_envio || 0)),
                        huella,
                        mensaje: formatearMensajeDuplicado(row.minutos_desde_envio)
                    };
                }
            }
        } catch (errCrmCheck) {
            if (!/does not exist/i.test(errCrmCheck.message || '')) {
                console.warn('⚠️ [LOTES-CC] Error verificando idempotencia en crm_whatsapp_mensajes:', errCrmCheck.message);
            }
        }
    }

    return { duplicado: false, huella };
}

function construirItemsDespachablesDesdePayload(items = []) {
    const itemsDespachables = [];
    const omitidosSoloPdf = [];
    let orden = 0;

    for (const cli of items) {
        if (!cli || !cli.cuenta_corriente_id) continue;

        const wpsRaw = Array.isArray(cli.whatsapp)
            ? cli.whatsapp
            : (Array.isArray(cli.destinatarios?.whatsapp) ? cli.destinatarios.whatsapp : []);
        const wpsDet = Array.isArray(cli.whatsapp_detalle)
            ? cli.whatsapp_detalle
            : (Array.isArray(cli.destinatarios?.whatsapp_detalle) ? cli.destinatarios.whatsapp_detalle : []);
        const wpLabels = new Map(wpsDet.map(d => [normalizarTelefonoCanonicoAR(d?.numero), String(d?.etiqueta || '').trim()]));

        const emailsRaw = Array.isArray(cli.email)
            ? cli.email
            : (Array.isArray(cli.destinatarios?.email) ? cli.destinatarios.email : []);
        const emailsDet = Array.isArray(cli.email_detalle)
            ? cli.email_detalle
            : (Array.isArray(cli.destinatarios?.email_detalle) ? cli.destinatarios.email_detalle : []);
        const emLabels = new Map(emailsDet.map(d => [sanitizarEmailReal(d?.email), String(d?.etiqueta || '').trim()]));

        const wpsUnicos = Array.from(new Set(wpsRaw.map(normalizarTelefonoCanonicoAR).filter(Boolean)));
        const emailsUnicos = Array.from(new Set(emailsRaw.map(sanitizarEmailReal).filter(Boolean)));

        if (wpsUnicos.length === 0 && emailsUnicos.length === 0) {
            omitidosSoloPdf.push({
                cliente_id: Number(cli.cliente_id) || 0,
                cuenta_corriente_id: Number(cli.cuenta_corriente_id),
                codigo_bunker_cliente: String(cli.codigo_bunker_cliente || ''),
                cliente_nombre: String(cli.cliente_nombre || ''),
                saldo_fmt: String(cli.saldo_fmt || cli.saldoResumen?.saldoConsolidadoFmt || ''),
                portal_modo: String(cli.portal_modo || cli.portalAcceso?.modo || '')
            });
            continue;
        }

        const baseCli = {
            cliente_id: Number(cli.cliente_id) || 0,
            cuenta_corriente_id: Number(cli.cuenta_corriente_id),
            codigo_bunker_cliente: String(cli.codigo_bunker_cliente || ''),
            cliente_nombre: String(cli.cliente_nombre || 'Cliente'),
            saldo_consolidado: cli.saldo_consolidado !== undefined
                ? Number(cli.saldo_consolidado)
                : (cli.saldoResumen?.saldoConsolidado !== undefined ? Number(cli.saldoResumen.saldoConsolidado) : null),
            saldo_fmt: String(cli.saldo_fmt || cli.saldoResumen?.saldoConsolidadoFmt || ''),
            portal_modo: String(cli.portal_modo || cli.portalAcceso?.modo || ''),
            modo_corte: String(cli.modo_corte || cli.configuracion_reporte?.modo_corte || 'todo'),
            detallado: Boolean(cli.detallado ?? cli.configuracion_reporte?.detallado)
        };

        for (const wp of wpsUnicos) {
            orden += 1;
            itemsDespachables.push({
                ...baseCli,
                orden,
                canal: 'WHATSAPP',
                destino: wp,
                destino_etiqueta: wpLabels.get(wp) || null
            });
        }

        for (const em of emailsUnicos) {
            orden += 1;
            itemsDespachables.push({
                ...baseCli,
                orden,
                canal: 'EMAIL',
                destino: em,
                destino_etiqueta: emLabels.get(em) || null
            });
        }
    }

    return { itemsDespachables, omitidosSoloPdf };
}

/**
 * Crea un lote persistente e inserta sus ítems individuales en estado `EN_COLA`.
 */
async function crearLoteEnvio(runner, {
    items = [],
    detalladoForzado = false,
    forzarReenvio = false,
    creadoPor = null,
    omitidosSinDefinir = []
}) {
    const { itemsDespachables, omitidosSoloPdf } = construirItemsDespachablesDesdePayload(items);
    const totalClientes = new Set(itemsDespachables.map(it => it.cuenta_corriente_id)).size;

    const esPool = typeof runner.connect === 'function' && typeof runner.release !== 'function';
    const client = esPool ? await runner.connect() : runner;

    try {
        if (esPool) await client.query('BEGIN');

        const estadoInicial = itemsDespachables.length === 0 ? 'COMPLETADO' : 'EN_PROGRESO';
        const metadatos = {
            omitidos_solo_pdf: omitidosSoloPdf,
            omitidos_sin_definir: Array.isArray(omitidosSinDefinir) ? omitidosSinDefinir : []
        };

        const loteRes = await client.query(`
            INSERT INTO public.cc_lotes_envio (
                estado, creado_por, detallado_forzado, forzar_reenvio,
                total_clientes, total_items, metadatos,
                started_at, finished_at
            ) VALUES (
                $1, $2, $3, $4,
                $5, $6, $7::jsonb,
                NOW(), $8
            )
            RETURNING *
        `, [
            estadoInicial,
            creadoPor || null,
            Boolean(detalladoForzado),
            Boolean(forzarReenvio),
            totalClientes,
            itemsDespachables.length,
            JSON.stringify(metadatos),
            itemsDespachables.length === 0 ? new Date() : null
        ]);

        const lote = loteRes.rows[0];
        const itemsInsertados = [];

        for (const it of itemsDespachables) {
            const filenameSugerido = `cuenta_corriente_${it.codigo_bunker_cliente}.pdf`;
            const huella = calcularHuellaIdempotenciaSaldo({
                cuentaCorrienteId: it.cuenta_corriente_id,
                canal: it.canal,
                destino: it.destino,
                filename: filenameSugerido,
                saldoConsolidado: it.saldo_consolidado,
                modoCorte: it.modo_corte,
                detallado: Boolean(detalladoForzado || it.detallado)
            });

            const itemRes = await client.query(`
                INSERT INTO public.cc_lotes_envio_items (
                    lote_id, orden, cliente_id, cuenta_corriente_id,
                    codigo_bunker_cliente, cliente_nombre, saldo_consolidado, saldo_fmt,
                    portal_modo, canal, destino, destino_etiqueta,
                    filename, modo_corte, detallado, idempotency_key, estado
                ) VALUES (
                    $1, $2, $3, $4,
                    $5, $6, $7, $8,
                    $9, $10, $11, $12,
                    $13, $14, $15, $16, 'EN_COLA'
                )
                RETURNING *
            `, [
                lote.id,
                it.orden,
                it.cliente_id,
                it.cuenta_corriente_id,
                it.codigo_bunker_cliente,
                it.cliente_nombre,
                it.saldo_consolidado,
                it.saldo_fmt || null,
                it.portal_modo || null,
                it.canal,
                it.destino,
                it.destino_etiqueta,
                filenameSugerido,
                it.modo_corte,
                Boolean(detalladoForzado || it.detallado),
                huella
            ]);
            itemsInsertados.push(itemRes.rows[0]);
        }

        if (esPool) await client.query('COMMIT');
        return { lote, items: itemsInsertados };
    } catch (err) {
        if (esPool) await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        if (esPool) client.release();
    }
}

async function obtenerEstadoLote(runner, loteId) {
    const idNum = Number(loteId);
    if (!Number.isInteger(idNum) || idNum <= 0) return null;

    const [loteRes, itemsRes] = await Promise.all([
        runner.query('SELECT * FROM public.cc_lotes_envio WHERE id = $1', [idNum]),
        runner.query('SELECT * FROM public.cc_lotes_envio_items WHERE lote_id = $1 ORDER BY orden ASC, id ASC', [idNum])
    ]);

    if (loteRes.rows.length === 0) return null;

    const lote = loteRes.rows[0];
    const items = itemsRes.rows;

    let enCola = 0;
    let enviando = 0;
    let enviados = 0;
    let omitidosDuplicado = 0;
    let errores = 0;
    let inciertos = 0;
    let cancelados = 0;

    const clientesMap = new Map();
    for (const it of items) {
        switch (it.estado) {
            case 'EN_COLA': enCola++; break;
            case 'ENVIANDO': enviando++; break;
            case 'ENVIADO': enviados++; break;
            case 'OMITIDO_DUPLICADO': omitidosDuplicado++; break;
            case 'CANCELADO': cancelados++; break;
            case 'ERROR':
                errores++;
                if (it.error_codigo && /INCIERTO/i.test(it.error_codigo)) inciertos++;
                break;
            default: break;
        }

        const keyCli = Number(it.cuenta_corriente_id);
        if (!clientesMap.has(keyCli)) {
            clientesMap.set(keyCli, {
                cliente_id: Number(it.cliente_id),
                cuenta_corriente_id: keyCli,
                codigo_bunker_cliente: it.codigo_bunker_cliente,
                cliente_nombre: it.cliente_nombre,
                saldo_fmt: it.saldo_fmt,
                portal_modo: it.portal_modo,
                items: []
            });
        }
        clientesMap.get(keyCli).items.push(it);
    }

    const totalItems = items.length;
    const procesados = enviados + omitidosDuplicado + errores + cancelados;
    const porcentaje = totalItems > 0 ? Math.round((procesados / totalItems) * 100) : 100;
    const finalizado = ['COMPLETADO', 'COMPLETADO_CON_ERRORES', 'CANCELADO'].includes(lote.estado);

    return {
        lote,
        finalizado,
        resumen: {
            total_clientes: Number(lote.total_clientes || clientesMap.size),
            total_items: totalItems,
            procesados,
            porcentaje,
            en_cola: enCola,
            enviando,
            enviados,
            omitidos_duplicado: omitidosDuplicado,
            errores,
            inciertos,
            cancelados
        },
        clientes: Array.from(clientesMap.values()),
        items
    };
}

/**
 * Cancela únicamente los ítems aún en `EN_COLA`, sin cortar el ítem que esté en `ENVIANDO`.
 */
async function cancelarLote(runner, loteId) {
    const idNum = Number(loteId);
    if (!Number.isInteger(idNum) || idNum <= 0) return null;

    const loteCheck = await runner.query('SELECT id, estado FROM public.cc_lotes_envio WHERE id = $1', [idNum]);
    if (loteCheck.rows.length === 0) return null;

    await runner.query(`
        UPDATE public.cc_lotes_envio
        SET cancelado_solicitado = true,
            updated_at = NOW()
        WHERE id = $1
    `, [idNum]);

    const cancelRes = await runner.query(`
        UPDATE public.cc_lotes_envio_items
        SET estado = 'CANCELADO',
            detalle = 'Cancelado por el operador antes de despacharse',
            finished_at = NOW(),
            updated_at = NOW()
        WHERE lote_id = $1
          AND estado = 'EN_COLA'
        RETURNING id
    `, [idNum]);

    const envRes = await runner.query(`
        SELECT COUNT(*)::int AS en_curso
        FROM public.cc_lotes_envio_items
        WHERE lote_id = $1 AND estado = 'ENVIANDO'
    `, [idNum]);

    if ((envRes.rows[0]?.en_curso || 0) === 0) {
        await runner.query(`
            UPDATE public.cc_lotes_envio
            SET estado = 'CANCELADO',
                finished_at = COALESCE(finished_at, NOW()),
                updated_at = NOW()
            WHERE id = $1
              AND estado = 'EN_PROGRESO'
        `, [idNum]);
    }

    const estadoActual = await obtenerEstadoLote(runner, idNum);
    return {
        ...estadoActual,
        cancelados_ahora: cancelRes.rowCount
    };
}

async function ejecutarWorkerLoteSerial(loteId, {
    runner,
    prepararContextoClienteFn,
    despacharItemFn,
    pausaEntreItemsMs = 350,
    ventanaIdempotenciaMin = VENTANA_IDEMPOTENCIA_MINUTOS_DEFAULT
}) {
    const idNum = Number(loteId);
    const loteRes = await runner.query('SELECT * FROM public.cc_lotes_envio WHERE id = $1', [idNum]);
    if (loteRes.rows.length === 0) return null;

    const loteInicial = loteRes.rows[0];
    if (['COMPLETADO', 'COMPLETADO_CON_ERRORES', 'CANCELADO'].includes(loteInicial.estado)) {
        return obtenerEstadoLote(runner, idNum);
    }

    const itemsRes = await runner.query(
        'SELECT * FROM public.cc_lotes_envio_items WHERE lote_id = $1 ORDER BY orden ASC, id ASC',
        [idNum]
    );

    const cacheContextoCliente = new Map();
    let huboErrores = false;
    let huboCancelados = false;
    let primerDespacho = true;

    for (const item of itemsRes.rows) {
        const flagCancelRes = await runner.query(
            'SELECT cancelado_solicitado, forzar_reenvio FROM public.cc_lotes_envio WHERE id = $1',
            [idNum]
        );
        const canceladoSolicitado = Boolean(flagCancelRes.rows[0]?.cancelado_solicitado);
        const forzarReenvio = Boolean(flagCancelRes.rows[0]?.forzar_reenvio);

        if (canceladoSolicitado) {
            await runner.query(`
                UPDATE public.cc_lotes_envio_items
                SET estado = 'CANCELADO',
                    detalle = 'Cancelado por el operador antes de despacharse',
                    finished_at = COALESCE(finished_at, NOW()),
                    updated_at = NOW()
                WHERE id = $1 AND estado = 'EN_COLA'
            `, [item.id]);
            huboCancelados = true;
            continue;
        }

        // Toma atómica del ítem: si otro proceso o cancelación lo movió, omitir
        const claimRes = await runner.query(`
            UPDATE public.cc_lotes_envio_items
            SET estado = 'ENVIANDO',
                started_at = NOW(),
                updated_at = NOW()
            WHERE id = $1 AND estado = 'EN_COLA'
            RETURNING *
        `, [item.id]);

        if (claimRes.rows.length === 0) {
            if (item.estado === 'CANCELADO') huboCancelados = true;
            continue;
        }

        if (!primerDespacho && pausaEntreItemsMs > 0) {
            await new Promise(resolve => setTimeout(resolve, pausaEntreItemsMs));
        }
        primerDespacho = false;

        try {
            const ccId = Number(item.cuenta_corriente_id);
            let ctx = cacheContextoCliente.get(ccId);
            if (!ctx) {
                ctx = await prepararContextoClienteFn(ccId, {
                    respetar_configuracion_reporte: true,
                    detallado: Boolean(loteInicial.detallado_forzado) ? true : undefined
                }, runner);
                cacheContextoCliente.set(ccId, ctx);
            }

            const filenameEfectivo = ctx.filename || item.filename;
            const saldoActualNum = ctx.saldoInfo?.saldoConsolidado ?? item.saldo_consolidado;
            const saldoFmtEfectivo = ctx.saldoInfo?.saldoConsolidadoFmt || item.saldo_fmt || null;
            const modoCorteEfectivo = ctx.parametrosReporte?.modo_corte || item.modo_corte || 'todo';
            const detalladoEfectivo = Boolean(ctx.parametrosReporte?.detallado ?? item.detallado);

            const huellaExacta = calcularHuellaIdempotenciaSaldo({
                cuentaCorrienteId: ccId,
                canal: item.canal,
                destino: item.destino,
                filename: filenameEfectivo,
                saldoConsolidado: saldoActualNum,
                modoCorte: modoCorteEfectivo,
                detallado: detalladoEfectivo
            });

            await runner.query(`
                UPDATE public.cc_lotes_envio_items
                SET filename = $2,
                    saldo_consolidado = COALESCE($3, saldo_consolidado),
                    saldo_fmt = COALESCE($4, saldo_fmt),
                    modo_corte = $5,
                    detallado = $6,
                    idempotency_key = $7,
                    updated_at = NOW()
                WHERE id = $1
            `, [item.id, filenameEfectivo, saldoActualNum, saldoFmtEfectivo, modoCorteEfectivo, detalladoEfectivo, huellaExacta]);

            if (!forzarReenvio) {
                const dupCheck = await verificarDuplicadoEnvioSaldoReciente(runner, {
                    cuentaCorrienteId: ccId,
                    canal: item.canal,
                    destino: item.destino,
                    filename: filenameEfectivo,
                    saldoConsolidado: saldoActualNum,
                    saldoFmt: saldoFmtEfectivo,
                    modoCorte: modoCorteEfectivo,
                    detallado: detalladoEfectivo,
                    idempotencyKey: huellaExacta,
                    excludeItemId: item.id,
                    ventanaMinutos: ventanaIdempotenciaMin
                });

                if (dupCheck.duplicado) {
                    await runner.query(`
                        UPDATE public.cc_lotes_envio_items
                        SET estado = 'OMITIDO_DUPLICADO',
                            detalle = $2,
                            duplicado_previo_at = $3,
                            duplicado_previo_msg_id = $4,
                            finished_at = NOW(),
                            updated_at = NOW()
                        WHERE id = $1
                    `, [
                        item.id,
                        dupCheck.mensaje,
                        dupCheck.enviado_at || null,
                        dupCheck.msg_id_previo || null
                    ]);
                    continue;
                }
            }

            const resDespacho = await despacharItemFn({
                lote: loteInicial,
                item: { ...item, filename: filenameEfectivo, idempotency_key: huellaExacta },
                contexto: ctx
            });

            if (resDespacho && resDespacho.ok) {
                await runner.query(`
                    UPDATE public.cc_lotes_envio_items
                    SET estado = 'ENVIADO',
                        msg_id = $2,
                        simulated = $3,
                        detalle = $4,
                        finished_at = NOW(),
                        updated_at = NOW()
                    WHERE id = $1
                `, [
                    item.id,
                    resDespacho.msgId || null,
                    Boolean(resDespacho.simulated),
                    resDespacho.detalle || (resDespacho.simulated ? 'Enviado (Simulado Lab)' : 'Enviado correctamente')
                ]);
            } else {
                huboErrores = true;
                await runner.query(`
                    UPDATE public.cc_lotes_envio_items
                    SET estado = 'ERROR',
                        error_codigo = $2,
                        detalle = $3,
                        finished_at = NOW(),
                        updated_at = NOW()
                    WHERE id = $1
                `, [
                    item.id,
                    resDespacho?.estado_entrega || resDespacho?.code || 'ERROR',
                    resDespacho?.message || 'Error al despachar el envío'
                ]);
            }
        } catch (errItem) {
            huboErrores = true;
            await runner.query(`
                UPDATE public.cc_lotes_envio_items
                SET estado = 'ERROR',
                    error_codigo = $2,
                    detalle = $3,
                    finished_at = NOW(),
                    updated_at = NOW()
                WHERE id = $1
            `, [
                item.id,
                errItem.estado_entrega || errItem.code || 'ERROR',
                errItem.message || 'Error inesperado procesando envío'
            ]);
        }
    }

    const postCheckRes = await runner.query(`
        SELECT
            l.cancelado_solicitado,
            COUNT(*) FILTER (WHERE i.estado = 'ERROR')::int AS total_err,
            COUNT(*) FILTER (WHERE i.estado = 'CANCELADO')::int AS total_canc
        FROM public.cc_lotes_envio l
        LEFT JOIN public.cc_lotes_envio_items i ON i.lote_id = l.id
        WHERE l.id = $1
        GROUP BY l.id, l.cancelado_solicitado
    `, [idNum]);

    const rowFinal = postCheckRes.rows[0] || {};
    const estadoFinal = (rowFinal.cancelado_solicitado || (rowFinal.total_canc || 0) > 0 || huboCancelados)
        ? ((rowFinal.total_err || 0) > 0 || huboErrores ? 'COMPLETADO_CON_ERRORES' : 'CANCELADO')
        : ((rowFinal.total_err || 0) > 0 || huboErrores ? 'COMPLETADO_CON_ERRORES' : 'COMPLETADO');

    await runner.query(`
        UPDATE public.cc_lotes_envio
        SET estado = $2,
            finished_at = NOW(),
            updated_at = NOW()
        WHERE id = $1
    `, [idNum, estadoFinal]);

    return obtenerEstadoLote(runner, idNum);
}

/**
 * Encola el procesamiento estrictamente serial en segundo plano (1 lote / 1 ítem por vez).
 */
function procesarLoteEnvioEnSegundoPlano(loteId, opciones) {
    const state = globalThis.__lamdaLotesEnvioCCState;
    const idNum = Number(loteId);
    const run = async () => {
        state.activos.add(idNum);
        try {
            return await ejecutarWorkerLoteSerial(idNum, opciones);
        } finally {
            state.activos.delete(idNum);
        }
    };
    const next = state.chain.then(run, run);
    state.chain = next.catch(() => {});
    return next;
}

module.exports = {
    VENTANA_IDEMPOTENCIA_MINUTOS_DEFAULT,
    asegurarEsquemaLotesEnvioCC,
    calcularHuellaIdempotenciaSaldo,
    formatearMensajeDuplicado,
    verificarDuplicadoEnvioSaldoReciente,
    construirItemsDespachablesDesdePayload,
    crearLoteEnvio,
    obtenerEstadoLote,
    cancelarLote,
    procesarLoteEnvioEnSegundoPlano
};
