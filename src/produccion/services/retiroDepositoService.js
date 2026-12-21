'use strict';

const fs = require('fs');
const path = require('path');
const { pool: defaultPool } = require('../config/database');
const { obtenerClienteUnificado, normalizarContacto } = require('../../logistica/services/clienteResolver');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const { esModoLaboratorioOSinCredencialesB2B } = require('../../actualizaPrecios/b2bAutoSyncTrigger');

const EMAIL_VALID_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const EMAIL_PLACEHOLDER_DOMAINS = ['@lamdaclientes.com', '@placeholder.local', '@noemail.local'];

let _esquemaVerificado = false;
let _esquemaPromesa = null;

/**
 * Asegura de forma idempotente (con fast-path cacheado en memoria) las columnas
 * y el índice parcial necesarios en public.entregas_eventos para retiros en depósito.
 */
async function asegurarEsquemaRetirosDeposito(db = defaultPool) {
    if (_esquemaVerificado) {
        return { ok: true, fastPath: true };
    }
    if (_esquemaPromesa) {
        return _esquemaPromesa;
    }

    _esquemaPromesa = (async () => {
        const client = db || defaultPool;
        const checkRes = await client.query(`
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'entregas_eventos'
              AND column_name IN (
                  'usuario_entrega_id',
                  'usuario_entrega_nombre',
                  'canal_entrega',
                  'notificacion_estado',
                  'notificacion_detalle'
              )
        `);
        const presentes = new Set(checkRes.rows.map(r => r.column_name));
        const faltanCols = [
            'usuario_entrega_id',
            'usuario_entrega_nombre',
            'canal_entrega',
            'notificacion_estado',
            'notificacion_detalle'
        ].some(c => !presentes.has(c));

        const idxRes = await client.query(`
            SELECT 1 FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'entregas_eventos'
              AND indexname = 'idx_entregas_eventos_retiro_deposito'
            LIMIT 1
        `);
        const faltaIdx = idxRes.rowCount === 0;

        const presColsRes = await client.query(`
            SELECT column_name
            FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'presupuestos'
              AND column_name IN ('aviso_retiro_enviado_at', 'aviso_retiro_detalle')
        `);
        const presPresentes = new Set(presColsRes.rows.map(r => r.column_name));
        const faltanColsPres = !presPresentes.has('aviso_retiro_enviado_at') || !presPresentes.has('aviso_retiro_detalle');

        if (faltanCols || faltaIdx) {
            await client.query(`
                ALTER TABLE public.entregas_eventos
                    ADD COLUMN IF NOT EXISTS usuario_entrega_id INTEGER REFERENCES public.usuarios(id),
                    ADD COLUMN IF NOT EXISTS usuario_entrega_nombre TEXT,
                    ADD COLUMN IF NOT EXISTS canal_entrega VARCHAR(30),
                    ADD COLUMN IF NOT EXISTS notificacion_estado VARCHAR(30),
                    ADD COLUMN IF NOT EXISTS notificacion_detalle JSONB;

                CREATE INDEX IF NOT EXISTS idx_entregas_eventos_retiro_deposito
                    ON public.entregas_eventos (id_presupuesto, fecha_entrega DESC)
                    WHERE tipo_evento = 'RETIRO_DEPOSITO';
            `);
        }

        if (faltanColsPres) {
            await client.query(`
                ALTER TABLE public.presupuestos
                    ADD COLUMN IF NOT EXISTS aviso_retiro_enviado_at TIMESTAMPTZ,
                    ADD COLUMN IF NOT EXISTS aviso_retiro_detalle JSONB;
            `);
        }

        _esquemaVerificado = true;
        return { ok: true, fastPath: !faltanCols && !faltaIdx && !faltanColsPres, ddlAplicado: faltanCols || faltaIdx || faltanColsPres };
    })().finally(() => {
        _esquemaPromesa = null;
    });

    return _esquemaPromesa;
}

function sanitizarEmailReal(raw) {
    const clean = String(raw || '').trim().toLowerCase();
    if (!clean || clean === '[]' || clean === '{}' || clean === 'null' || clean === 'undefined') {
        return '';
    }
    if (!EMAIL_VALID_REGEX.test(clean)) {
        return '';
    }
    if (EMAIL_PLACEHOLDER_DOMAINS.some(dom => clean.endsWith(dom))) {
        return '';
    }
    return clean;
}

function normalizarTelefonoAR(raw) {
    let digits = String(raw || '').replace(/\D/g, '').trim();
    if (!digits) return '';
    if (digits.startsWith('00')) digits = digits.slice(2);

    const quitar15Local = (d) => {
        if (d.length === 12 && d.startsWith('22115')) return '221' + d.slice(5);
        if (d.length >= 10 && d.length <= 12 && d.startsWith('1115')) return '11' + d.slice(4);
        return d;
    };

    if (digits.startsWith('540')) {
        digits = '549' + digits.slice(3);
    } else if (digits.startsWith('549')) {
        let rest = digits.slice(3);
        if (rest.startsWith('0')) rest = rest.slice(1);
        rest = quitar15Local(rest);
        digits = '549' + rest;
    } else if (digits.startsWith('54') && digits.length >= 12) {
        let rest = digits.slice(2);
        if (rest.startsWith('0')) rest = rest.slice(1);
        rest = quitar15Local(rest);
        digits = '549' + rest;
    } else {
        if (digits.startsWith('0') && digits.length > 1) digits = digits.slice(1);
        digits = quitar15Local(digits);
        if (digits.length === 10) digits = '549' + digits;
    }
    return digits.length >= 8 ? digits : '';
}

function obtenerHoraActualAR() {
    try {
        return new Intl.DateTimeFormat('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).format(new Date());
    } catch (_) {
        const d = new Date();
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
}

function esNombreGenericoCliente(nom) {
    const s = String(nom || '').trim();
    return !s || /^(cliente(\s+b2b|\s+portal)?|b2b|consumidor\s+final|sin\s+nombre)$/i.test(s);
}

function parsearContactosBunker(clienteUnificado) {
    const waList = [];
    const waSeen = new Set();
    const emailList = [];
    const emailSeen = new Set();

    if (!clienteUnificado) {
        return { contactos_whatsapp: waList, contactos_email: emailList };
    }

    // 1. WhatsApp desde bunker_clientes.whatsapp_facturas
    const rawWp = String(clienteUnificado.whatsapp_facturas || '').trim();
    let parsedWp = [];
    if (rawWp.startsWith('[')) {
        try {
            const arr = JSON.parse(rawWp);
            if (Array.isArray(arr)) parsedWp = arr;
        } catch (_) {}
    } else if (rawWp) {
        parsedWp = rawWp.split(',').map(n => ({ numero: n.trim(), nombre: '', cargo: '', enviar_alerta: true }));
    }

    parsedWp.forEach((rawC, idx) => {
        const c = normalizarContacto(rawC, idx);
        if (!c || !c.numero) return;
        const telNorm = normalizarTelefonoAR(c.numero) || c.numero;
        const key = telNorm.slice(-10);
        if (!telNorm || waSeen.has(key)) return;
        waSeen.add(key);
        const sil = Boolean(c.silenciado_global);
        waList.push({
            id: c.id,
            numero: telNorm,
            nombre: c.nombre || '',
            cargo: c.cargo || '',
            silenciado_global: sil,
            enviar_alerta: !sil && c.enviar_alerta === true,
            checked: !sil && c.enviar_alerta === true,
            origen: 'bunker'
        });
    });

    // Fallback legacy solo si el cliente no tiene ficha Búnker
    if (!clienteUnificado.tiene_bunker_cliente && waList.length === 0) {
        const fallbackRaw = clienteUnificado.legacy_celular || clienteUnificado.legacy_telefono || '';
        const telNorm = normalizarTelefonoAR(fallbackRaw);
        if (telNorm) {
            waList.push({
                id: 'legacy_wa',
                numero: telNorm,
                nombre: clienteUnificado.cliente_nombre || '',
                cargo: 'Ficha Legacy',
                silenciado_global: false,
                enviar_alerta: true,
                checked: true,
                origen: 'legacy'
            });
        }
    }

    // 2. Email desde bunker_clientes.email_facturas
    const rawEm = String(clienteUnificado.email_facturas || '').trim();
    let parsedEm = [];
    if (rawEm.startsWith('[')) {
        try {
            const arr = JSON.parse(rawEm);
            if (Array.isArray(arr)) parsedEm = arr;
        } catch (_) {}
    } else if (rawEm) {
        parsedEm = rawEm.split(',').map(e => ({ email: e.trim(), nombre: '', cargo: '', enviar_alerta: true }));
    }

    parsedEm.forEach((rawE, idx) => {
        if (!rawE || typeof rawE !== 'object') return;
        const emClean = sanitizarEmailReal(rawE.email);
        if (!emClean || emailSeen.has(emClean)) return;
        emailSeen.add(emClean);
        const sil = rawE.silenciado_global === true || rawE.silenciado_global === 'true';
        const alertaOk = !sil && rawE.enviar_alerta !== false && rawE.enviar_alerta !== 'false';
        emailList.push({
            id: rawE.id || `em_${idx}`,
            email: emClean,
            nombre: String(rawE.nombre || '').trim(),
            cargo: String(rawE.cargo || '').trim(),
            silenciado_global: sil,
            enviar_alerta: alertaOk,
            checked: alertaOk,
            origen: 'bunker'
        });
    });

    if (emailList.length === 0) {
        const legEm = sanitizarEmailReal(clienteUnificado.legacy_email);
        if (legEm && !emailSeen.has(legEm)) {
            emailList.push({
                id: 'legacy_em',
                email: legEm,
                nombre: clienteUnificado.cliente_nombre || '',
                cargo: 'Ficha Legacy',
                silenciado_global: false,
                enviar_alerta: true,
                checked: true,
                origen: 'legacy'
            });
        }
    }

    return { contactos_whatsapp: waList, contactos_email: emailList };
}

function resolverNombreTitularLimpio(clienteRow = {}, clienteUnificado = null) {
    const candidatos = [
        clienteUnificado?.cliente_nombre,
        [clienteRow.nombre, clienteRow.apellido].filter(Boolean).join(' '),
        clienteRow.nombre,
        clienteRow.apellido
    ];
    for (const raw of candidatos) {
        const s = String(raw || '').trim();
        if (!s || esNombreGenericoCliente(s)) continue;
        if (s.includes(',')) {
            const parts = s.split(',').map(x => x.trim()).filter(Boolean);
            if (parts.length === 2) {
                return `${parts[1]} ${parts[0]}`.replace(/\s+/g, ' ').trim();
            }
        }
        return s.replace(/\s+/g, ' ').trim();
    }
    return '';
}

async function obtenerRetiradoresFrecuentes(db, idCliente, clienteRow, clienteUnificado, contactosWa) {
    const mapa = new Map();
    const agregar = (item) => {
        const nom = String(item?.nombre || '').trim();
        if (!nom || esNombreGenericoCliente(nom)) return;
        const key = nom.toLowerCase();
        if (!mapa.has(key)) {
            mapa.set(key, {
                nombre: nom,
                dni: String(item.dni || '').trim(),
                vinculo: String(item.vinculo || '').trim(),
                observaciones: String(item.observaciones || '').trim(),
                origen: item.origen || 'frecuente'
            });
        } else {
            const ex = mapa.get(key);
            if (!ex.dni && item.dni) ex.dni = String(item.dni).trim();
            if (!ex.vinculo && item.vinculo) ex.vinculo = String(item.vinculo).trim();
            if (!ex.observaciones && item.observaciones) ex.observaciones = String(item.observaciones).trim();
        }
    };

    // 1. Titular
    const titular = resolverNombreTitularLimpio(clienteRow, clienteUnificado);
    if (titular) {
        agregar({ nombre: titular, vinculo: 'Titular', origen: 'titular' });
    }

    // 2. Contactos Búnker con nombre real
    (contactosWa || []).forEach(c => {
        const nom = String(c.nombre || '').trim();
        if (nom && !esNombreGenericoCliente(nom) && !/^contacto(\s+adicional|\s+directo)?$/i.test(nom)) {
            agregar({
                nombre: nom,
                vinculo: c.cargo || 'Contacto',
                origen: 'bunker'
            });
        }
    });

    // 3. Históricos de entregas_eventos en Depósito para este cliente (LTRIM ceros)
    const idCliLtrim = String(idCliente || '').trim().replace(/^0+/, '');
    if (idCliLtrim) {
        const histRes = await db.query(`
            SELECT ee.receptor_nombre, ee.dni_receptor, ee.receptor_vinculo, ee.observaciones, ee.fecha_entrega
            FROM public.entregas_eventos ee
            JOIN public.presupuestos p ON p.id = ee.id_presupuesto
            WHERE LTRIM(TRIM(p.id_cliente::text), '0') = $1
              AND ee.tipo_evento = 'RETIRO_DEPOSITO'
              AND NULLIF(TRIM(ee.receptor_nombre), '') IS NOT NULL
            ORDER BY ee.fecha_entrega DESC NULLS LAST, ee.id DESC
            LIMIT 12
        `, [idCliLtrim]);

        histRes.rows.forEach(r => {
            agregar({
                nombre: r.receptor_nombre,
                dni: r.dni_receptor || '',
                vinculo: r.receptor_vinculo || 'Frecuente',
                observaciones: r.observaciones || '',
                origen: 'historico'
            });
        });
    }

    return Array.from(mapa.values());
}

async function buscarPresupuestoPorIdOExt(db, idOrExt, { forUpdate = false } = {}) {
    const raw = String(idOrExt ?? '').trim();
    if (!raw) return null;
    const esEntero = /^\d+$/.test(raw);
    const lockSql = forUpdate ? 'FOR UPDATE OF p' : '';

    const q = `
        SELECT
            p.*,
            c.cliente_id AS legacy_cliente_id_num,
            c.nombre AS legacy_nombre,
            c.apellido AS legacy_apellido,
            c.otros AS legacy_otros,
            c.dni AS legacy_dni,
            c.cuit AS legacy_cuit,
            EXISTS (
                SELECT 1 FROM public.factura_facturas f
                WHERE f.presupuesto_id = p.id AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
            ) AS esta_facturado,
            (
                SELECT json_build_object(
                    'id', f.id,
                    'estado', f.estado,
                    'tipo_cbte', f.tipo_cbte,
                    'pto_vta', f.pto_vta,
                    'cbte_nro', f.cbte_nro,
                    'imp_total', f.imp_total,
                    'emitida_en', f.emitida_en
                )
                FROM public.factura_facturas f
                WHERE (f.presupuesto_id = p.id OR f.id = p.factura_id)
                  AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')
                ORDER BY f.id DESC
                LIMIT 1
            ) AS factura_activa
        FROM public.presupuestos p
        LEFT JOIN public.clientes c
            ON c.cliente_id = NULLIF(regexp_replace(LTRIM(TRIM(p.id_cliente::text), '0'), '[^0-9]', '', 'g'), '')::integer
        WHERE p.activo = true
          AND (${esEntero ? 'p.id = $1::integer' : 'p.id_presupuesto_ext = $1::text'})
        LIMIT 1
        ${lockSql}
    `;
    const res = await db.query(q, [esEntero ? parseInt(raw, 10) : raw]);
    return res.rows[0] || null;
}

async function obtenerItemsPresupuesto(db, presupuestoId) {
    try {
        const res = await db.query(`
            SELECT
                id,
                articulo,
                codigo_barras,
                cantidad,
                COALESCE(
                    NULLIF(TRIM(descripcion_bunker), ''),
                    NULLIF(TRIM(descripcion), ''),
                    NULLIF(TRIM(descripcion_legacy), ''),
                    NULLIF(TRIM(descripcion_stock), ''),
                    articulo_numero,
                    articulo
                ) AS descripcion
            FROM public.v_presupuestos_detalles_resueltos
            WHERE id_presupuesto = $1
            ORDER BY id ASC
        `, [presupuestoId]);
        return res.rows;
    } catch (_) {
        const fb = await db.query(`
            SELECT id, articulo, cantidad, articulo AS descripcion
            FROM public.presupuestos_detalles
            WHERE id_presupuesto = $1
            ORDER BY id ASC
        `, [presupuestoId]);
        return fb.rows;
    }
}

async function obtenerContextoRetiroDeposito(db = defaultPool, presupuestoId) {
    await asegurarEsquemaRetirosDeposito(db);

    const p = await buscarPresupuestoPorIdOExt(db, presupuestoId);
    if (!p) {
        const err = new Error(`Presupuesto #${presupuestoId} no encontrado o inactivo.`);
        err.statusCode = 404;
        throw err;
    }

    const [items, clienteUnificado, usuariosRes, eventoRes] = await Promise.all([
        obtenerItemsPresupuesto(db, p.id),
        obtenerClienteUnificado(db, p.id_cliente),
        db.query(`
            SELECT id, nombre_completo, rol_id
            FROM public.usuarios
            WHERE activo = true
            ORDER BY (CASE WHEN rol_id IN (3, 4, 5) THEN 0 ELSE 1 END) ASC, nombre_completo ASC
        `).catch(() => ({ rows: [] })),
        db.query(`
            SELECT id, receptor_nombre, receptor_vinculo, dni_receptor, firma_digital,
                   observaciones, fecha_entrega, usuario_entrega_id, usuario_entrega_nombre,
                   canal_entrega, notificacion_estado, notificacion_detalle
            FROM public.entregas_eventos
            WHERE id_presupuesto = $1
              AND (tipo_evento = 'RETIRO_DEPOSITO' OR canal_entrega = 'DEPOSITO')
            ORDER BY fecha_entrega DESC NULLS LAST, id DESC
            LIMIT 1
        `, [p.id])
    ]);

    const clienteRow = {
        nombre: p.legacy_nombre,
        apellido: p.legacy_apellido,
        otros: p.legacy_otros
    };
    const clienteNombreDisplay =
        (clienteUnificado && clienteUnificado.cliente_nombre) ||
        [p.legacy_nombre, p.legacy_apellido].filter(Boolean).join(' ').trim() ||
        `Cliente ${p.id_cliente}`;

    const { contactos_whatsapp, contactos_email } = parsearContactosBunker(clienteUnificado);
    const retiradoresFrecuentes = await obtenerRetiradoresFrecuentes(
        db,
        p.id_cliente,
        clienteRow,
        clienteUnificado,
        contactos_whatsapp
    );

    const horaActualAr = obtenerHoraActualAR();
    const mensajeDefault = whatsappMensajesService.construirMensajeRetiroDeposito({
        clienteNombre: clienteNombreDisplay,
        numeroPedido: p.id,
        horaTexto: horaActualAr
    });

    const totalUnidades = items.reduce((acc, it) => acc + (parseFloat(it.cantidad) || 0), 0);
    const eventoExistente = eventoRes.rows[0] || null;
    const yaEntregadoDeposito = String(p.estado_logistico || '').toUpperCase() === 'ENTREGADO_DEPOSITO';

    const tieneWaPreseleccionado = contactos_whatsapp.some(w => w.checked);
    const tieneEmPreseleccionado = contactos_email.some(e => e.checked);
    const canalPreferido = String(clienteUnificado?.canal_envio_preferido || 'whatsapp').toLowerCase();

    return {
        presupuesto: {
            id: p.id,
            id_presupuesto_ext: p.id_presupuesto_ext,
            id_cliente: p.id_cliente,
            fecha: p.fecha,
            estado: p.estado,
            secuencia: p.secuencia,
            estado_logistico: p.estado_logistico,
            fecha_entrega_real: p.fecha_entrega_real,
            esta_facturado: Boolean(p.esta_facturado) || String(p.estado || '').toLowerCase() === 'facturado',
            factura_activa: p.factura_activa || null,
            cant_items: items.length,
            total_unidades: Number(totalUnidades.toFixed(2)),
            nota: p.nota || '',
            ya_entregado_deposito: yaEntregadoDeposito
        },
        cliente: {
            id_cliente: p.id_cliente,
            bunker_id: clienteUnificado?.bunker_id || null,
            codigo_bunker_cliente: clienteUnificado?.codigo_bunker_cliente || null,
            nombre: clienteNombreDisplay,
            titular_limpio: resolverNombreTitularLimpio(clienteRow, clienteUnificado) || clienteNombreDisplay,
            canal_envio_preferido: canalPreferido,
            tiene_bunker_cliente: Boolean(clienteUnificado?.tiene_bunker_cliente)
        },
        items,
        contactos_whatsapp,
        contactos_email,
        canales_default: {
            whatsapp: tieneWaPreseleccionado && (canalPreferido !== 'email' || !tieneEmPreseleccionado),
            email: tieneEmPreseleccionado && (canalPreferido === 'email' || !tieneWaPreseleccionado)
        },
        retiradores_frecuentes: retiradoresFrecuentes,
        operadores: usuariosRes.rows || [],
        hora_actual_ar: horaActualAr,
        mensaje_default: mensajeDefault,
        asunto_default: `Confirmación de Retiro en Depósito - Pedido #${p.id}`,
        ultimo_evento_deposito: eventoExistente
    };
}

async function guardarContactoManualEnBunker(dbClient, bunkerId, {
    waNumero = '',
    waNombre = '',
    waCargo = '',
    emailManual = ''
} = {}) {
    if (!bunkerId) return { updated: false };
    const telNorm = normalizarTelefonoAR(waNumero);
    const emNorm = sanitizarEmailReal(emailManual);
    if (!telNorm && !emNorm) return { updated: false };

    const res = await dbClient.query(
        `SELECT whatsapp_facturas, email_facturas FROM public.bunker_clientes WHERE id = $1 FOR UPDATE`,
        [bunkerId]
    );
    if (res.rowCount === 0) return { updated: false };

    let curWps = [];
    const rawWp = String(res.rows[0].whatsapp_facturas || '').trim();
    if (rawWp.startsWith('[')) {
        try { const a = JSON.parse(rawWp); if (Array.isArray(a)) curWps = a; } catch (_) {}
    } else if (rawWp) {
        curWps = rawWp.split(',').map(n => ({ numero: n.trim(), nombre: '', cargo: '', enviar_alerta: true }));
    }

    let curEmails = [];
    const rawEm = String(res.rows[0].email_facturas || '').trim();
    if (rawEm.startsWith('[')) {
        try { const a = JSON.parse(rawEm); if (Array.isArray(a)) curEmails = a; } catch (_) {}
    } else if (rawEm) {
        curEmails = rawEm.split(',').map(e => ({ email: e.trim(), nombre: '', cargo: '', enviar_alerta: true }));
    }

    let changed = false;
    if (telNorm) {
        const tail10 = telNorm.slice(-10);
        const existing = curWps.find(c => {
            const d = normalizarTelefonoAR(c?.numero || '') || String(c?.numero || '').replace(/\D/g, '');
            return d && d.slice(-10) === tail10;
        });
        if (!existing) {
            curWps.push({
                id: `cont_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                numero: telNorm,
                nombre: String(waNombre || '').trim() || 'Contacto Retiro',
                cargo: String(waCargo || '').trim() || 'Retiro en Depósito',
                enviar_alerta: true,
                default_factura: false,
                default_resumen: false,
                silenciado_global: false
            });
            changed = true;
        } else if (existing.silenciado_global !== true && existing.enviar_alerta !== true) {
            existing.enviar_alerta = true;
            changed = true;
        }
    }

    if (emNorm) {
        const existingEm = curEmails.find(e => sanitizarEmailReal(e?.email) === emNorm);
        if (!existingEm) {
            curEmails.push({
                id: `em_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                email: emNorm,
                nombre: String(waNombre || '').trim() || 'Contacto Retiro',
                cargo: String(waCargo || '').trim() || 'Retiro en Depósito',
                enviar_alerta: true,
                default_factura: false,
                default_resumen: false,
                silenciado_global: false
            });
            changed = true;
        }
    }

    if (!changed) return { updated: false };

    await dbClient.query(
        `UPDATE public.bunker_clientes
         SET whatsapp_facturas = $2,
             email_facturas = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [bunkerId, JSON.stringify(curWps), JSON.stringify(curEmails)]
    );
    return { updated: true, waAgregado: Boolean(telNorm), emailAgregado: Boolean(emNorm) };
}

function resolverBaseFacturacionUrl() {
    if (process.env.FACTURACION_API_URL) {
        return String(process.env.FACTURACION_API_URL).replace(/\/+$/, '');
    }
    const port = process.env.FACTURACION_PORT || 3004;
    return `http://127.0.0.1:${port}`;
}

async function despacharNotificacionesRetiro({
    presupuesto,
    clienteNombre,
    items = [],
    receptorNombre = '',
    receptorDni = '',
    observaciones = '',
    fechaEntrega = new Date(),
    canales = {},
    destinatariosWa = [],
    destinatariosEmail = [],
    mensajeTexto = '',
    asuntoEmail = '',
    adjuntarFirma = false,
    constanciaPngBase64 = '',
    firmaDigital = ''
}) {
    const usarWa = Boolean(canales?.whatsapp);
    const usarEmail = Boolean(canales?.email);
    const factBase = resolverBaseFacturacionUrl();

    const waClean = Array.from(new Set(
        (Array.isArray(destinatariosWa) ? destinatariosWa : [])
            .map(n => normalizarTelefonoAR(n) || String(n || '').replace(/\D/g, ''))
            .filter(n => n.length >= 8)
    ));
    const emClean = Array.from(new Set(
        (Array.isArray(destinatariosEmail) ? destinatariosEmail : [])
            .map(sanitizarEmailReal)
            .filter(Boolean)
    ));

    const imagenAdjuntoRaw = adjuntarFirma
        ? String(constanciaPngBase64 || firmaDigital || '').trim()
        : '';
    const imagenAdjuntoClean = imagenAdjuntoRaw.replace(/^data:[^;]+;base64,/i, '').trim();
    const tieneImagenAdjunta = Boolean(adjuntarFirma && imagenAdjuntoClean);

    const textoFinal = String(mensajeTexto || '').trim() || whatsappMensajesService.construirMensajeRetiroDeposito({
        clienteNombre,
        numeroPedido: presupuesto.id,
        horaTexto: obtenerHoraActualAR(),
        receptorNombre,
        receptorDni,
        observaciones
    });
    const asuntoFinal = String(asuntoEmail || '').trim() || `Confirmación de Retiro en Depósito - Pedido #${presupuesto.id}`;

    const resultados = {
        whatsapp: null,
        email: null,
        adjunto_firma: tieneImagenAdjunta,
        enviado_at: new Date().toISOString()
    };

    if (usarWa && waClean.length > 0) {
        try {
            const endpoint = tieneImagenAdjunta
                ? `${factBase}/facturacion/whatsapp/enviar-imagen`
                : `${factBase}/facturacion/whatsapp/enviar-mensaje`;
            const body = tieneImagenAdjunta
                ? {
                    destinatarios: waClean.join(', '),
                    base64Data: imagenAdjuntoClean,
                    mimeType: 'image/png',
                    filename: `constancia_retiro_${presupuesto.id}.png`,
                    mensajeTexto: textoFinal,
                    origenEnvio: 'lamda_retiro_deposito'
                }
                : {
                    destinatarios: waClean.join(', '),
                    mensajeTexto: textoFinal,
                    origenEnvio: 'lamda_retiro_deposito'
                };

            const respWa = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const dataWa = await respWa.json().catch(() => ({}));
            const enviosArr = Array.isArray(dataWa?.data?.resultados) ? dataWa.data.resultados : [];
            const ok = respWa.ok && dataWa.success === true;
            resultados.whatsapp = {
                attempted: true,
                success: ok,
                simulated: enviosArr.some(r => r.simulated === true),
                destinatarios: waClean,
                resultados: enviosArr,
                error: ok ? null : (dataWa.error || dataWa.message || `HTTP ${respWa.status}`)
            };
        } catch (errWa) {
            resultados.whatsapp = {
                attempted: true,
                success: false,
                simulated: false,
                destinatarios: waClean,
                error: errWa.message
            };
        }
    }

    if (usarEmail && emClean.length > 0) {
        const fechaFmt = new Date(fechaEntrega).toLocaleString('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            dateStyle: 'short',
            timeStyle: 'short'
        });
        const datosDetalle = [
            { label: 'Pedido Nro', value: `#${presupuesto.id}` },
            { label: 'Modalidad', value: 'Retiro por Depósito (Presencial)' },
            { label: 'Fecha y Hora', value: fechaFmt }
        ];
        if (receptorNombre) {
            datosDetalle.push({
                label: 'Retiró',
                value: receptorDni ? `${receptorNombre} (DNI ${receptorDni})` : receptorNombre
            });
        } else if (receptorDni) {
            datosDetalle.push({ label: 'DNI de quien retiró', value: receptorDni });
        }
        if (observaciones) {
            datosDetalle.push({ label: 'Observación / Transporte', value: observaciones });
        }
        if (Array.isArray(items) && items.length > 0) {
            const listaHtml = items.slice(0, 30).map(it =>
                `• ${parseFloat(it.cantidad || 0)} u. - ${String(it.descripcion || it.articulo || '').replace(/</g, '&lt;')}`
            ).join('<br>');
            datosDetalle.push({ label: 'Detalle del Pedido', value: listaHtml });
        }

        const adjuntosEmail = tieneImagenAdjunta ? [{
            filename: `constancia_retiro_${presupuesto.id}.png`,
            mimeType: 'image/png',
            base64Data: imagenAdjuntoClean,
            cid: 'constancia-retiro'
        }] : [];

        try {
            const respEm = await fetch(`${factBase}/facturacion/email/notificacion/enviar`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    clienteNombre,
                    destinatarios: emClean,
                    asunto: asuntoFinal,
                    mensajeTexto: textoFinal,
                    datosDetalle,
                    adjuntos: adjuntosEmail,
                    notaAdjunto: tieneImagenAdjunta ? 'Adjuntamos la constancia de retiro firmada en depósito.' : ''
                })
            });
            const dataEm = await respEm.json().catch(() => ({}));
            if (respEm.ok && dataEm.success) {
                resultados.email = {
                    attempted: true,
                    success: true,
                    simulated: Boolean(dataEm.simulated || dataEm?.data?.simulated),
                    destinatarios: emClean,
                    messageId: dataEm?.data?.messageId || null,
                    error: null
                };
            } else {
                throw new Error(dataEm.error || dataEm.message || `HTTP ${respEm.status}`);
            }
        } catch (errEmHttp) {
            // Fallback directo al servicio SMTP local (respetando esModoLaboratorioEmail)
            try {
                const emailService = require('../../facturacion/services/emailService');
                const htmlMensajeSeguro = textoFinal
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>');
                const imagenInlineHtml = tieneImagenAdjunta
                    ? `<div style="text-align:center;margin:20px 0;"><img src="cid:constancia-retiro" alt="Constancia de Retiro" style="max-width:460px;width:100%;height:auto;border-radius:10px;border:1px solid #e2e8f0;" /></div>`
                    : '';
                const htmlBody = emailService.obtenerPlantillaHtml({
                    titulo: asuntoFinal,
                    clienteNombre: clienteNombre || 'Estimado Cliente',
                    mensajePrincipal: htmlMensajeSeguro,
                    datosDetalle,
                    imagenInlineHtml,
                    notaAdjunto: tieneImagenAdjunta ? 'Adjuntamos la constancia de retiro firmada en depósito.' : '',
                    piePagina: 'Sistema LAMDA - Gestión Comercial y Depósito',
                    mostrarTransferencia: false
                });
                const attachments = tieneImagenAdjunta ? [{
                    filename: `constancia_retiro_${presupuesto.id}.png`,
                    content: Buffer.from(imagenAdjuntoClean, 'base64'),
                    contentType: 'image/png',
                    cid: 'constancia-retiro'
                }] : [];
                const resDirecto = await emailService.enviarEmail({
                    to: emClean.join(', '),
                    subject: asuntoFinal,
                    htmlBody,
                    attachments
                });
                resultados.email = {
                    attempted: true,
                    success: true,
                    simulated: Boolean(resDirecto?.simulated),
                    destinatarios: emClean,
                    messageId: resDirecto?.messageId || null,
                    error: null
                };
            } catch (errFallback) {
                resultados.email = {
                    attempted: true,
                    success: false,
                    simulated: false,
                    destinatarios: emClean,
                    error: errFallback.message || errEmHttp.message
                };
            }
        }
    }

    const intentos = [resultados.whatsapp, resultados.email].filter(r => r && r.attempted);
    let estado = 'OMITIDA';
    if (intentos.length > 0) {
        const exitos = intentos.filter(r => r.success).length;
        if (exitos === intentos.length) estado = 'ENVIADA';
        else if (exitos > 0) estado = 'PARCIAL';
        else estado = 'ERROR';
    }

    return { estado, detalle: resultados };
}

async function sincronizarB2BEntregaDepositoEnSegundoPlano({
    presupuestoId,
    idPresupuestoExt,
    receptorNombre,
    fechaEntregaIso
}) {
    if (esModoLaboratorioOSinCredencialesB2B()) {
        return { skipped: true, reason: 'MODO_LABORATORIO_O_SIN_CREDENCIALES' };
    }
    const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
    const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;
    if (!SUPABASE_URL || !SUPABASE_KEY) return { skipped: true, reason: 'SIN_ENV_SUPABASE' };

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let supaUuid = UUID_RE.test(String(idPresupuestoExt || '').trim())
        ? String(idPresupuestoExt).trim()
        : null;

    if (!supaUuid) {
        const mapRes = await defaultPool.query(
            `SELECT supabase_pedido_id FROM public.b2b_pedidos_mapeo WHERE local_presupuesto_id = $1 LIMIT 1`,
            [presupuestoId]
        );
        if (mapRes.rowCount > 0 && mapRes.rows[0].supabase_pedido_id) {
            supaUuid = String(mapRes.rows[0].supabase_pedido_id).trim();
        }
    }

    if (!supaUuid) return { skipped: true, reason: 'NO_ES_PEDIDO_B2B' };

    const url = `${SUPABASE_URL}/rest/v1/clientes_b2b_pedidos_cabecera?id=eq.${encodeURIComponent(supaUuid)}`;
    const patchBody = {
        estado: 'Entregado',
        entregado_chofer_fecha: fechaEntregaIso || new Date().toISOString(),
        entregado_chofer_nombre: receptorNombre
            ? `Retiro en Depósito (${receptorNombre})`
            : 'Retiro en Depósito'
    };

    const resp = await fetch(url, {
        method: 'PATCH',
        headers: {
            'apikey': SUPABASE_KEY,
            'Authorization': `Bearer ${SUPABASE_KEY}`,
            'Content-Type': 'application/json',
            'Prefer': 'return=minimal'
        },
        body: JSON.stringify(patchBody)
    });
    return { synced: resp.ok, status: resp.status, supabase_pedido_id: supaUuid };
}

async function confirmarRetiroDeposito(db = defaultPool, presupuestoId, payload = {}) {
    await asegurarEsquemaRetirosDeposito(db);

    const {
        receptor_nombre,
        receptor_dni,
        receptor_vinculo,
        observaciones,
        firma_digital,
        constancia_png_base64,
        usuario_entrega_id,
        usuario_entrega_nombre,
        notificar = true,
        canales = {},
        destinatarios_whatsapp = [],
        destinatarios_email = [],
        mensaje_texto = '',
        asunto_email = '',
        adjuntar_firma = false,
        guardar_contacto_manual = false,
        wa_manual_numero = '',
        wa_manual_nombre = '',
        wa_manual_cargo = '',
        email_manual = ''
    } = payload || {};

    const recNombre = receptor_nombre ? String(receptor_nombre).trim().slice(0, 150) : null;
    const recDni = receptor_dni ? String(receptor_dni).trim().slice(0, 40) : null;
    const recVinculo = receptor_vinculo ? String(receptor_vinculo).trim().slice(0, 80) : 'Retiro en Depósito';
    const obsClean = observaciones ? String(observaciones).trim().slice(0, 500) : null;
    const firmaClean = firma_digital && String(firma_digital).startsWith('data:image/')
        ? String(firma_digital).trim()
        : null;
    const userIdInt = usuario_entrega_id && /^\d+$/.test(String(usuario_entrega_id))
        ? parseInt(usuario_entrega_id, 10)
        : null;
    const userNombre = usuario_entrega_nombre ? String(usuario_entrega_nombre).trim().slice(0, 120) : null;
    const debeNotificar = notificar !== false;

    const client = await db.connect();
    let presupuestoFinal = null;
    let eventoId = null;
    let fechaEntregaReal = null;
    let clienteUnificado = null;
    let itemsPresup = [];
    let bunkerContactoGuardado = { updated: false };

    try {
        await client.query('BEGIN');

        const p = await buscarPresupuestoPorIdOExt(client, presupuestoId, { forUpdate: true });
        if (!p) {
            await client.query('ROLLBACK');
            const err = new Error(`Presupuesto #${presupuestoId} no encontrado o inactivo.`);
            err.statusCode = 404;
            throw err;
        }

        const prevEv = await client.query(`
            SELECT id, receptor_nombre, receptor_vinculo, dni_receptor, fecha_entrega,
                   usuario_entrega_nombre, notificacion_estado, notificacion_detalle
            FROM public.entregas_eventos
            WHERE id_presupuesto = $1
              AND (tipo_evento = 'RETIRO_DEPOSITO' OR canal_entrega = 'DEPOSITO')
            ORDER BY id DESC
            LIMIT 1
        `, [p.id]);

        if (String(p.estado_logistico || '').toUpperCase() === 'ENTREGADO_DEPOSITO' && prevEv.rowCount > 0) {
            await client.query('ROLLBACK');
            const err = new Error(`El pedido #${p.id} ya fue registrado como entregado en depósito.`);
            err.statusCode = 409;
            err.code = 'YA_ENTREGADO_DEPOSITO';
            err.eventoExistente = prevEv.rows[0];
            throw err;
        }

        const estadoAnterior = p.estado || 'Presupuesto/Orden';
        const secuenciaAnterior = p.secuencia || 'Retira_Deposito';
        const esTercero = /tercero|transporte|comisionista/i.test(recVinculo || '');
        const estadosFiscalesPreservar = ['Facturado', 'Administrativa NC', 'Enviado a Facturación'];
        const yaFacturado = Boolean(p.esta_facturado) || estadosFiscalesPreservar.includes(estadoAnterior);

        let estadoComercialFinal = 'Entregado';
        if (estadosFiscalesPreservar.includes(estadoAnterior)) {
            estadoComercialFinal = estadoAnterior;
        } else if (yaFacturado) {
            estadoComercialFinal = 'Facturado';
        }

        const updRes = await client.query(`
            UPDATE public.presupuestos
            SET estado = $2,
                secuencia = 'Entregado',
                estado_logistico = 'ENTREGADO_DEPOSITO',
                fecha_entrega_real = COALESCE(fecha_entrega_real, NOW()),
                id_ruta = NULL,
                orden_entrega = NULL,
                fecha_asignacion_ruta = NULL,
                motivo_no_entrega = NULL,
                fecha_actualizacion = NOW()
            WHERE id = $1
            RETURNING *
        `, [p.id, estadoComercialFinal]);
        presupuestoFinal = updRes.rows[0];
        fechaEntregaReal = presupuestoFinal.fecha_entrega_real || new Date();

        const notiInicial = debeNotificar ? 'PENDIENTE' : 'OMITIDA';
        const evIns = await client.query(`
            INSERT INTO public.entregas_eventos (
                id_presupuesto,
                receptor_nombre,
                receptor_vinculo,
                dni_receptor,
                firma_digital,
                fecha_entrega,
                observaciones,
                tipo_evento,
                entregado_a_tercero,
                usuario_entrega_id,
                usuario_entrega_nombre,
                canal_entrega,
                notificacion_estado,
                notificacion_detalle
            )
            VALUES ($1, $2, $3, $4, $5, NOW(), $6, 'RETIRO_DEPOSITO', $7, $8, $9, 'DEPOSITO', $10, $11::jsonb)
            RETURNING id, fecha_entrega
        `, [
            p.id,
            recNombre,
            recVinculo,
            recDni,
            firmaClean,
            obsClean,
            esTercero,
            userIdInt,
            userNombre,
            notiInicial,
            JSON.stringify({ omitida: !debeNotificar, creada_en: new Date().toISOString() })
        ]);
        eventoId = evIns.rows[0].id;
        fechaEntregaReal = evIns.rows[0].fecha_entrega || fechaEntregaReal;

        const histMeta = {
            canal: 'DEPOSITO',
            secuencia_anterior: secuenciaAnterior,
            secuencia_nueva: 'Entregado',
            estado_comercial_anterior: estadoAnterior,
            estado_comercial_final: estadoComercialFinal,
            usuario_entrega_nombre: userNombre,
            receptor_nombre: recNombre,
            dni_receptor: recDni,
            tiene_firma: Boolean(firmaClean),
            notificar: debeNotificar
        };

        await client.query(`
            INSERT INTO public.presupuestos_estados_historial (
                id_presupuesto,
                estado_anterior,
                estado_nuevo,
                metadata,
                usuario_id,
                fecha_cambio
            )
            VALUES ($1, $2, 'ENTREGADO_DEPOSITO', $3::jsonb, $4, NOW())
        `, [p.id, estadoAnterior, JSON.stringify(histMeta), userIdInt]);

        clienteUnificado = await obtenerClienteUnificado(client, p.id_cliente);
        if (guardar_contacto_manual && clienteUnificado?.bunker_id) {
            bunkerContactoGuardado = await guardarContactoManualEnBunker(client, clienteUnificado.bunker_id, {
                waNumero: wa_manual_numero,
                waNombre: wa_manual_nombre,
                waCargo: wa_manual_cargo,
                emailManual: email_manual
            });
        }

        itemsPresup = await obtenerItemsPresupuesto(client, p.id);

        await client.query('COMMIT');
    } catch (errTx) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        throw errTx;
    } finally {
        client.release();
    }

    const clienteNombre =
        clienteUnificado?.cliente_nombre ||
        `Cliente ${presupuestoFinal.id_cliente}`;

    let notificacionResultado = {
        estado: debeNotificar ? 'OMITIDA' : 'OMITIDA',
        detalle: { omitida: !debeNotificar }
    };

    if (debeNotificar) {
        notificacionResultado = await despacharNotificacionesRetiro({
            presupuesto: presupuestoFinal,
            clienteNombre,
            items: itemsPresup,
            receptorNombre: recNombre || '',
            receptorDni: recDni || '',
            observaciones: obsClean || '',
            fechaEntrega: fechaEntregaReal,
            canales,
            destinatariosWa: destinatarios_whatsapp,
            destinatariosEmail: destinatarios_email,
            mensajeTexto: mensaje_texto,
            asuntoEmail: asunto_email,
            adjuntarFirma: Boolean(adjuntar_firma),
            constanciaPngBase64: constancia_png_base64 || '',
            firmaDigital: firmaClean || ''
        });

        await db.query(`
            UPDATE public.entregas_eventos
            SET notificacion_estado = $2,
                notificacion_detalle = $3::jsonb
            WHERE id = $1
        `, [eventoId, notificacionResultado.estado, JSON.stringify(notificacionResultado.detalle)]).catch(e => {
            console.warn('⚠️ [RETIRO-DEPOSITO] No se pudo actualizar notificacion_estado:', e.message);
        });
    }

    // Sincronizaciones no bloqueantes en 2do plano
    sincronizarB2BEntregaDepositoEnSegundoPlano({
        presupuestoId: presupuestoFinal.id,
        idPresupuestoExt: presupuestoFinal.id_presupuesto_ext,
        receptorNombre: recNombre || '',
        fechaEntregaIso: new Date(fechaEntregaReal).toISOString()
    }).catch(e => console.warn('⚠️ [RETIRO-DEPOSITO] Sync B2B:', e.message));

    try {
        const { sincronizarCambioSecuenciaDesdeLamda } = require('./nodosBarrialesService');
        sincronizarCambioSecuenciaDesdeLamda([String(presupuestoFinal.id)], 'Entregado').catch(e => {
            console.warn('⚠️ [RETIRO-DEPOSITO] Sync Nodo Barrial:', e.message);
        });
    } catch (_) {}

    return {
        success: true,
        presupuesto: {
            id: presupuestoFinal.id,
            id_presupuesto_ext: presupuestoFinal.id_presupuesto_ext,
            estado: presupuestoFinal.estado,
            secuencia: presupuestoFinal.secuencia,
            estado_logistico: presupuestoFinal.estado_logistico,
            fecha_entrega_real: presupuestoFinal.fecha_entrega_real
        },
        evento_id: eventoId,
        bunker_contacto_guardado: bunkerContactoGuardado,
        notificacion: notificacionResultado
    };
}

async function reenviarNotificacionRetiroDeposito(db = defaultPool, presupuestoId, payload = {}) {
    await asegurarEsquemaRetirosDeposito(db);

    const p = await buscarPresupuestoPorIdOExt(db, presupuestoId);
    if (!p) {
        const err = new Error(`Presupuesto #${presupuestoId} no encontrado.`);
        err.statusCode = 404;
        throw err;
    }

    const evRes = await db.query(`
        SELECT *
        FROM public.entregas_eventos
        WHERE id_presupuesto = $1
          AND (tipo_evento = 'RETIRO_DEPOSITO' OR canal_entrega = 'DEPOSITO')
        ORDER BY fecha_entrega DESC NULLS LAST, id DESC
        LIMIT 1
    `, [p.id]);

    if (evRes.rowCount === 0) {
        const err = new Error(`El pedido #${p.id} no tiene un retiro en depósito registrado para notificar.`);
        err.statusCode = 404;
        throw err;
    }
    const ev = evRes.rows[0];
    const [clienteUnificado, itemsPresup] = await Promise.all([
        obtenerClienteUnificado(db, p.id_cliente),
        obtenerItemsPresupuesto(db, p.id)
    ]);

    if (payload.guardar_contacto_manual && clienteUnificado?.bunker_id) {
        await guardarContactoManualEnBunker(db, clienteUnificado.bunker_id, {
            waNumero: payload.wa_manual_numero,
            waNombre: payload.wa_manual_nombre,
            waCargo: payload.wa_manual_cargo,
            emailManual: payload.email_manual
        });
    }

    const clienteNombre = clienteUnificado?.cliente_nombre || `Cliente ${p.id_cliente}`;
    const notiRes = await despacharNotificacionesRetiro({
        presupuesto: p,
        clienteNombre,
        items: itemsPresup,
        receptorNombre: payload.receptor_nombre ?? ev.receptor_nombre ?? '',
        receptorDni: payload.receptor_dni ?? ev.dni_receptor ?? '',
        observaciones: payload.observaciones ?? ev.observaciones ?? '',
        fechaEntrega: ev.fecha_entrega || p.fecha_entrega_real || new Date(),
        canales: payload.canales || {},
        destinatariosWa: payload.destinatarios_whatsapp || [],
        destinatariosEmail: payload.destinatarios_email || [],
        mensajeTexto: payload.mensaje_texto || '',
        asuntoEmail: payload.asunto_email || '',
        adjuntarFirma: Boolean(payload.adjuntar_firma),
        constanciaPngBase64: payload.constancia_png_base64 || '',
        firmaDigital: ev.firma_digital || ''
    });

    const prevDet = (ev.notificacion_detalle && typeof ev.notificacion_detalle === 'object')
        ? ev.notificacion_detalle
        : {};
    const historialIntentos = Array.isArray(prevDet.intentos) ? [...prevDet.intentos] : [];
    historialIntentos.push({
        estado: notiRes.estado,
        ...notiRes.detalle
    });

    const detalleActualizado = {
        ...notiRes.detalle,
        intentos: historialIntentos
    };

    await db.query(`
        UPDATE public.entregas_eventos
        SET notificacion_estado = $2,
            notificacion_detalle = $3::jsonb
        WHERE id = $1
    `, [ev.id, notiRes.estado, JSON.stringify(detalleActualizado)]);

    return {
        success: true,
        presupuesto_id: p.id,
        evento_id: ev.id,
        notificacion: {
            estado: notiRes.estado,
            detalle: detalleActualizado
        }
    };
}

function resolverNombreSaludoAviso(contactosWa = [], clienteRow = {}, clienteUnificado = null) {
    const waActivoConNombre = (contactosWa || []).find(w => {
        if (!w || w.silenciado_global || !w.checked) return false;
        const nom = String(w.nombre || '').trim();
        return nom && !esNombreGenericoCliente(nom) && !/^contacto(\s+adicional|\s+directo|\s+retiro)?$/i.test(nom);
    });
    if (waActivoConNombre) {
        return String(waActivoConNombre.nombre).trim();
    }
    const titular = resolverNombreTitularLimpio(clienteRow, clienteUnificado);
    return titular || '';
}

async function obtenerContextoAvisoListoRetiro(db = defaultPool, presupuestoId) {
    await asegurarEsquemaRetirosDeposito(db);

    const p = await buscarPresupuestoPorIdOExt(db, presupuestoId);
    if (!p) {
        const err = new Error(`Presupuesto #${presupuestoId} no encontrado o inactivo.`);
        err.statusCode = 404;
        throw err;
    }

    const [items, clienteUnificado] = await Promise.all([
        obtenerItemsPresupuesto(db, p.id),
        obtenerClienteUnificado(db, p.id_cliente)
    ]);

    const clienteRow = {
        nombre: p.legacy_nombre,
        apellido: p.legacy_apellido,
        otros: p.legacy_otros
    };
    const clienteNombreDisplay =
        (clienteUnificado && clienteUnificado.cliente_nombre) ||
        [p.legacy_nombre, p.legacy_apellido].filter(Boolean).join(' ').trim() ||
        `Cliente ${p.id_cliente}`;

    const { contactos_whatsapp, contactos_email } = parsearContactosBunker(clienteUnificado);
    const nombreSaludo = resolverNombreSaludoAviso(contactos_whatsapp, clienteRow, clienteUnificado);
    const mensajeDefault = whatsappMensajesService.construirMensajePedidoListoRetiro({
        clienteNombre: nombreSaludo,
        numeroPedido: p.id
    });

    const totalUnidades = items.reduce((acc, it) => acc + (parseFloat(it.cantidad) || 0), 0);
    const tieneWaActivo = contactos_whatsapp.some(w => !w.silenciado_global && w.checked);
    const tieneEmActivo = contactos_email.some(e => !e.silenciado_global && e.checked);
    const yaEntregadoDeposito = ['ENTREGADO_DEPOSITO', 'ENTREGADO'].includes(String(p.estado_logistico || '').toUpperCase());
    const yaAvisado = Boolean(p.aviso_retiro_enviado_at);

    return {
        presupuesto: {
            id: p.id,
            id_presupuesto_ext: p.id_presupuesto_ext,
            id_cliente: p.id_cliente,
            fecha: p.fecha,
            estado: p.estado,
            secuencia: p.secuencia,
            estado_logistico: p.estado_logistico,
            esta_facturado: Boolean(p.esta_facturado) || String(p.estado || '').toLowerCase() === 'facturado',
            cant_items: items.length,
            total_unidades: Number(totalUnidades.toFixed(2)),
            ya_entregado_deposito: yaEntregadoDeposito,
            aviso_retiro_enviado_at: p.aviso_retiro_enviado_at || null,
            aviso_retiro_detalle: p.aviso_retiro_detalle || null,
            ya_avisado: yaAvisado
        },
        cliente: {
            id_cliente: p.id_cliente,
            bunker_id: clienteUnificado?.bunker_id || null,
            codigo_bunker_cliente: clienteUnificado?.codigo_bunker_cliente || null,
            nombre: clienteNombreDisplay,
            nombre_saludo: nombreSaludo,
            tiene_bunker_cliente: Boolean(clienteUnificado?.tiene_bunker_cliente)
        },
        contactos_whatsapp,
        contactos_email,
        canales_default: {
            whatsapp: tieneWaActivo,
            email: !tieneWaActivo && tieneEmActivo
        },
        mensaje_default: mensajeDefault,
        asunto_default: `Pedido #${p.id} listo para retirar en depósito`,
        ya_avisado: yaAvisado,
        ultimo_aviso: yaAvisado ? {
            enviado_at: p.aviso_retiro_enviado_at,
            detalle: p.aviso_retiro_detalle || null
        } : null
    };
}

async function enviarAvisoListoRetiro(db = defaultPool, presupuestoId, payload = {}) {
    await asegurarEsquemaRetirosDeposito(db);

    const {
        canales = {},
        destinatarios_whatsapp = [],
        destinatarios_email = [],
        mensaje_texto = '',
        asunto_email = '',
        confirmar_reenvio = false,
        guardar_contacto_manual = false,
        wa_manual_numero = '',
        wa_manual_nombre = '',
        wa_manual_cargo = '',
        email_manual = '',
        usuario_id = null
    } = payload || {};

    const p = await buscarPresupuestoPorIdOExt(db, presupuestoId);
    if (!p) {
        const err = new Error(`Presupuesto #${presupuestoId} no encontrado o inactivo.`);
        err.statusCode = 404;
        throw err;
    }

    const estLog = String(p.estado_logistico || '').toUpperCase();
    if (estLog === 'ENTREGADO_DEPOSITO' || estLog === 'ENTREGADO') {
        const err = new Error(`El pedido #${p.id} ya fue entregado y no admite aviso de retiro pendiente.`);
        err.statusCode = 409;
        err.code = 'YA_ENTREGADO_DEPOSITO';
        throw err;
    }

    const esReenvio = Boolean(p.aviso_retiro_enviado_at);
    if (esReenvio && !confirmar_reenvio) {
        const err = new Error(`Este pedido ya fue avisado como listo para retirar.`);
        err.statusCode = 409;
        err.code = 'AVISO_YA_ENVIADO';
        err.ultimoAviso = {
            enviado_at: p.aviso_retiro_enviado_at,
            detalle: p.aviso_retiro_detalle || null
        };
        throw err;
    }

    const usarWa = Boolean(canales?.whatsapp);
    const usarEm = Boolean(canales?.email);

    const waClean = Array.from(new Set(
        (Array.isArray(destinatarios_whatsapp) ? destinatarios_whatsapp : [])
            .map(n => normalizarTelefonoAR(n) || String(n || '').replace(/\D/g, ''))
            .filter(n => n.length >= 8)
    ));
    const emClean = Array.from(new Set(
        (Array.isArray(destinatarios_email) ? destinatarios_email : [])
            .map(sanitizarEmailReal)
            .filter(Boolean)
    ));

    if (!usarWa && !usarEm) {
        const err = new Error('Seleccioná al menos un canal de envío (WhatsApp o Email).');
        err.statusCode = 400;
        throw err;
    }
    if (usarWa && waClean.length === 0 && (!usarEm || emClean.length === 0)) {
        const err = new Error('Ingresá o seleccioná al menos un teléfono válido de WhatsApp.');
        err.statusCode = 400;
        throw err;
    }
    if (usarEm && emClean.length === 0 && (!usarWa || waClean.length === 0)) {
        const err = new Error('Ingresá o seleccioná al menos un correo electrónico válido.');
        err.statusCode = 400;
        throw err;
    }

    const clienteUnificado = await obtenerClienteUnificado(db, p.id_cliente);
    const clienteRow = {
        nombre: p.legacy_nombre,
        apellido: p.legacy_apellido,
        otros: p.legacy_otros
    };
    const { contactos_whatsapp } = parsearContactosBunker(clienteUnificado);
    const clienteNombre =
        (clienteUnificado && clienteUnificado.cliente_nombre) ||
        [p.legacy_nombre, p.legacy_apellido].filter(Boolean).join(' ').trim() ||
        `Cliente ${p.id_cliente}`;
    const nombreSaludo = resolverNombreSaludoAviso(contactos_whatsapp, clienteRow, clienteUnificado);

    if (guardar_contacto_manual && clienteUnificado?.bunker_id && (wa_manual_numero || email_manual)) {
        await guardarContactoManualEnBunker(db, clienteUnificado.bunker_id, {
            waNumero: wa_manual_numero,
            waNombre: wa_manual_nombre,
            waCargo: wa_manual_cargo || 'Retiro en Depósito',
            emailManual: email_manual
        }).catch(e => console.warn('⚠️ [AVISO-LISTO] No se pudo guardar contacto manual:', e.message));
    }

    const textoFinal = String(mensaje_texto || '').trim() || whatsappMensajesService.construirMensajePedidoListoRetiro({
        clienteNombre: nombreSaludo,
        numeroPedido: p.id
    });
    const asuntoFinal = String(asunto_email || '').trim() || `Pedido #${p.id} listo para retirar en depósito`;
    const factBase = resolverBaseFacturacionUrl();

    const resultados = {
        whatsapp: null,
        email: null,
        mensaje_texto: textoFinal,
        asunto_email: asuntoFinal,
        reenvio: esReenvio,
        enviado_at: new Date().toISOString()
    };

    if (usarWa && waClean.length > 0) {
        try {
            const respWa = await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: waClean.join(', '),
                    mensajeTexto: textoFinal,
                    origenEnvio: 'lamda_aviso_listo_retiro'
                })
            });
            const dataWa = await respWa.json().catch(() => ({}));
            const enviosArr = Array.isArray(dataWa?.data?.resultados) ? dataWa.data.resultados : [];
            const ok = respWa.ok && dataWa.success === true;
            resultados.whatsapp = {
                attempted: true,
                success: ok,
                simulated: enviosArr.some(r => r.simulated === true),
                destinatarios: waClean,
                resultados: enviosArr,
                error: ok ? null : (dataWa.error || dataWa.message || `HTTP ${respWa.status}`)
            };
        } catch (errWa) {
            resultados.whatsapp = {
                attempted: true,
                success: false,
                simulated: false,
                destinatarios: waClean,
                error: errWa.message
            };
        }
    }

    if (usarEm && emClean.length > 0) {
        const datosDetalle = [
            { label: 'Pedido Nro', value: `#${p.id}` },
            { label: 'Estado', value: 'Listo para retirar en depósito' }
        ];
        try {
            const respEm = await fetch(`${factBase}/facturacion/email/notificacion/enviar`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    clienteNombre,
                    destinatarios: emClean,
                    asunto: asuntoFinal,
                    mensajeTexto: textoFinal,
                    datosDetalle,
                    adjuntos: []
                })
            });
            const dataEm = await respEm.json().catch(() => ({}));
            if (respEm.ok && dataEm.success) {
                resultados.email = {
                    attempted: true,
                    success: true,
                    simulated: Boolean(dataEm.simulated || dataEm?.data?.simulated),
                    destinatarios: emClean,
                    messageId: dataEm?.data?.messageId || null,
                    error: null
                };
            } else {
                throw new Error(dataEm.error || dataEm.message || `HTTP ${respEm.status}`);
            }
        } catch (errEmHttp) {
            try {
                const emailService = require('../../facturacion/services/emailService');
                const htmlMensajeSeguro = textoFinal
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')
                    .replace(/\n/g, '<br>');
                const htmlBody = emailService.obtenerPlantillaHtml({
                    titulo: asuntoFinal,
                    clienteNombre: clienteNombre || 'Estimado Cliente',
                    mensajePrincipal: htmlMensajeSeguro,
                    datosDetalle,
                    piePagina: 'Sistema LAMDA - Gestión Comercial y Depósito',
                    mostrarTransferencia: false
                });
                const resDirecto = await emailService.enviarEmail({
                    to: emClean.join(', '),
                    subject: asuntoFinal,
                    htmlBody,
                    attachments: []
                });
                resultados.email = {
                    attempted: true,
                    success: true,
                    simulated: Boolean(resDirecto?.simulated),
                    destinatarios: emClean,
                    messageId: resDirecto?.messageId || null,
                    error: null
                };
            } catch (errFallback) {
                resultados.email = {
                    attempted: true,
                    success: false,
                    simulated: false,
                    destinatarios: emClean,
                    error: errFallback.message || errEmHttp.message
                };
            }
        }
    }

    const intentosCanal = [resultados.whatsapp, resultados.email].filter(r => r && r.attempted);
    const exitos = intentosCanal.filter(r => r.success).length;
    let estado = 'ERROR';
    if (exitos === intentosCanal.length && exitos > 0) estado = 'ENVIADA';
    else if (exitos > 0) estado = 'PARCIAL';

    if (estado === 'ERROR') {
        return {
            success: false,
            presupuesto_id: p.id,
            notificacion: { estado, detalle: resultados },
            error: resultados.whatsapp?.error || resultados.email?.error || 'No se pudo enviar el aviso por ningún canal.'
        };
    }

    const prevDet = (p.aviso_retiro_detalle && typeof p.aviso_retiro_detalle === 'object')
        ? p.aviso_retiro_detalle
        : {};
    const historialIntentos = Array.isArray(prevDet.intentos) ? [...prevDet.intentos] : [];
    historialIntentos.push({
        estado,
        enviado_at: resultados.enviado_at,
        whatsapp: resultados.whatsapp ? {
            success: resultados.whatsapp.success,
            simulated: resultados.whatsapp.simulated,
            destinatarios: resultados.whatsapp.destinatarios,
            error: resultados.whatsapp.error
        } : null,
        email: resultados.email ? {
            success: resultados.email.success,
            simulated: resultados.email.simulated,
            destinatarios: resultados.email.destinatarios,
            error: resultados.email.error
        } : null,
        reenvio: esReenvio
    });

    const detallePersistir = {
        ...resultados,
        estado,
        intentos: historialIntentos
    };

    const updRes = await db.query(`
        UPDATE public.presupuestos
        SET aviso_retiro_enviado_at = NOW(),
            aviso_retiro_detalle = $2::jsonb
        WHERE id = $1
        RETURNING aviso_retiro_enviado_at, aviso_retiro_detalle
    `, [p.id, JSON.stringify(detallePersistir)]);

    const userIdInt = usuario_id && /^\d+$/.test(String(usuario_id)) ? parseInt(usuario_id, 10) : null;
    await db.query(`
        INSERT INTO public.presupuestos_estados_historial (
            id_presupuesto,
            estado_anterior,
            estado_nuevo,
            metadata,
            usuario_id,
            fecha_cambio
        )
        VALUES ($1, $2, 'AVISO_LISTO_RETIRO', $3::jsonb, $4, NOW())
    `, [
        p.id,
        p.estado || 'Retira por Deposito',
        JSON.stringify({
            canales: { whatsapp: usarWa, email: usarEm },
            destinatarios_whatsapp: resultados.whatsapp?.destinatarios || [],
            destinatarios_email: resultados.email?.destinatarios || [],
            mensaje_texto: textoFinal,
            resultado: estado,
            simulated: Boolean(resultados.whatsapp?.simulated || resultados.email?.simulated),
            reenvio: esReenvio
        }),
        userIdInt
    ]).catch(e => console.warn('⚠️ [AVISO-LISTO] No se pudo insertar en presupuestos_estados_historial:', e.message));

    return {
        success: true,
        presupuesto_id: p.id,
        aviso_retiro_enviado_at: updRes.rows[0]?.aviso_retiro_enviado_at || resultados.enviado_at,
        aviso_retiro_detalle: updRes.rows[0]?.aviso_retiro_detalle || detallePersistir,
        notificacion: {
            estado,
            detalle: detallePersistir
        }
    };
}

function obtenerLogoLamdaBuffer() {
    const logoPath = path.resolve(__dirname, '../../app-etiquetas/img/logo_LAMDA.png');
    if (fs.existsSync(logoPath)) {
        return fs.readFileSync(logoPath);
    }
    return null;
}

module.exports = {
    asegurarEsquemaRetirosDeposito,
    sanitizarEmailReal,
    normalizarTelefonoAR,
    parsearContactosBunker,
    obtenerContextoRetiroDeposito,
    obtenerContextoAvisoListoRetiro,
    enviarAvisoListoRetiro,
    confirmarRetiroDeposito,
    reenviarNotificacionRetiroDeposito,
    obtenerLogoLamdaBuffer
};
