'use strict';

/**
 * Helper determinista para el circuito de Sobres de Efectivo en Hoja de Ruta (Móvil + Sync B2B).
 *
 * Reglas operativas LAMDA:
 * 1. Auto-acoplamiento inteligente: cuando un sobre pasa a `estado = 'PREPARADO'` con
 *    `modalidad_entrega = 'CHOFER'`, si ese cliente (resuelto canónicamente por Búnker / Lomasoft,
 *    sin inventar `'CB-' || LPAD`) tiene una parada con operaciones aún pendientes en una Hoja de Ruta
 *    activa (`ARMANDO` o `EN_CAMINO`), se acopla automáticamente a esa ruta y parada física (`<= 120 m`).
 *    Si la parada del cliente ya fue completada al 100%, NO se inyecta silenciosamente para no bloquear
 *    el cierre de la ruta.
 * 2. Política estricta de custodia (cero sobres a ciegas): jamás se permite levantar un sobre en estado
 *    `PENDIENTE_ENSOBRADO` o sin monto/fotos de frente y dorso cargadas por el cliente.
 */

const { sincronizarParadasFisicasEnRuta, normalizarClienteIdRuta } = require('./paradasFisicasHelper');
const { getPortalB2BUrl } = require('../../shared/portalUrlHelper');

function construirUrlPublicaSobre(tokenPublico) {
    const tok = String(tokenPublico || '').trim();
    if (!tok) return null;
    const base = String(getPortalB2BUrl() || 'https://portal.lamdaser.com').replace(/\/+$/, '');
    return `${base}/#ensobrado/${tok}`;
}

/**
 * Resuelve todos los identificadores canónicos de un cliente (código Búnker + cliente_id numérico sin ceros)
 * a partir de cualquier identificador (`'15'`, `'0015'`, `15`, `'CB-0070'`).
 */
async function resolverIdentidadClienteSobre(dbClient, rawClienteId) {
    const raw = String(rawClienteId ?? '').trim();
    if (!raw) return { cidNumStr: '', codigosBunker: [], lomasIds: [] };

    const normSinCeros = normalizarClienteIdRuta(raw);
    const res = await dbClient.query(
        `SELECT
            bc.id AS bunker_id,
            bc.codigo_bunker_cliente,
            bc.lomas_soft_id,
            bc.cliente_nombre,
            bc.razon_social,
            c.id AS cli_pk,
            c.cliente_id AS cli_numero
         FROM public.bunker_clientes bc
         FULL OUTER JOIN public.clientes c
           ON (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = c.cliente_id::text)
         WHERE UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) = UPPER($1)
            OR ($2 <> '' AND ltrim(TRIM(COALESCE(bc.lomas_soft_id, '')), '0') = $2)
            OR ($2 <> '' AND c.cliente_id::text = $2)
         LIMIT 5`,
        [raw, /^\d+$/.test(normSinCeros) ? normSinCeros : '']
    );

    const codigosBunker = new Set();
    const lomasIds = new Set();
    let cidNumStr = /^\d+$/.test(normSinCeros) ? normSinCeros : '';
    let clienteNombre = null;

    if (raw.toUpperCase().startsWith('CB-')) {
        codigosBunker.add(raw.toUpperCase());
    }
    if (cidNumStr) {
        lomasIds.add(cidNumStr);
    }

    for (const row of res.rows) {
        if (row.codigo_bunker_cliente) {
            codigosBunker.add(String(row.codigo_bunker_cliente).trim().toUpperCase());
        }
        if (row.lomas_soft_id) {
            const lm = normalizarClienteIdRuta(row.lomas_soft_id);
            if (lm) {
                lomasIds.add(lm);
                if (!cidNumStr && /^\d+$/.test(lm)) cidNumStr = lm;
            }
        }
        if (row.cli_numero !== null && row.cli_numero !== undefined) {
            const cn = normalizarClienteIdRuta(row.cli_numero);
            if (cn) {
                lomasIds.add(cn);
                if (!cidNumStr) cidNumStr = cn;
            }
        }
        if (!clienteNombre) {
            clienteNombre = row.cliente_nombre || row.razon_social || null;
        }
    }

    return {
        cidNumStr,
        clienteNombre,
        codigosBunker: Array.from(codigosBunker),
        lomasIds: Array.from(lomasIds)
    };
}

/**
 * Busca sobres pendientes (`PREPARADO` y opcionalmente `PENDIENTE_ENSOBRADO`) de un cliente específico
 * cruzando canónicamente `bunker_clientes` y `clientes` (nunca inventando `'CB-' || LPAD`).
 */
async function obtenerSobresPendientesCliente(dbClient, rawClienteId, { incluirPendienteEnsobrado = false } = {}) {
    const ident = await resolverIdentidadClienteSobre(dbClient, rawClienteId);
    if (ident.codigosBunker.length === 0 && ident.lomasIds.length === 0) {
        return [];
    }

    const estados = incluirPendienteEnsobrado
        ? ['PREPARADO', 'PENDIENTE_ENSOBRADO']
        : ['PREPARADO'];

    const res = await dbClient.query(
        `SELECT
            s.id,
            s.codigo_sobre,
            s.cliente_id,
            s.monto_declarado,
            s.monto_sugerido_inicial,
            s.estado,
            s.modalidad_entrega,
            s.foto_frente_url,
            s.foto_dorso_url,
            s.id_ruta,
            s.orden_entrega,
            s.id_domicilio_entrega,
            s.token_publico,
            s.colaborador_nombre,
            s.fecha_creacion
         FROM public.factura_pagos_efectivo s
         LEFT JOIN public.bunker_clientes bc
           ON UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(s.cliente_id))
           OR (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(s.cliente_id), '0'))
         WHERE COALESCE(s.modalidad_entrega, 'CHOFER') = 'CHOFER'
           AND s.estado = ANY($1::text[])
           AND (
               (CARDINALITY($2::text[]) > 0 AND (
                   UPPER(TRIM(s.cliente_id)) = ANY($2::text[])
                   OR UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) = ANY($2::text[])
               ))
               OR (CARDINALITY($3::text[]) > 0 AND (
                   ltrim(TRIM(s.cliente_id), '0') = ANY($3::text[])
                   OR ltrim(TRIM(COALESCE(bc.lomas_soft_id, '')), '0') = ANY($3::text[])
               ))
           )
         ORDER BY (s.estado = 'PREPARADO') DESC, s.id ASC`,
        [estados, ident.codigosBunker, ident.lomasIds]
    );

    return res.rows.map(s => ({
        id: s.id,
        codigo_sobre: s.codigo_sobre,
        cliente_id: s.cliente_id,
        monto_declarado: s.monto_declarado !== null ? parseFloat(s.monto_declarado) : null,
        monto_sugerido_inicial: s.monto_sugerido_inicial !== null ? parseFloat(s.monto_sugerido_inicial) : null,
        estado: s.estado,
        modalidad_entrega: s.modalidad_entrega || 'CHOFER',
        foto_frente_url: s.foto_frente_url || null,
        foto_dorso_url: s.foto_dorso_url || null,
        tiene_fotos_completas: Boolean(s.foto_frente_url && s.foto_dorso_url),
        id_ruta: s.id_ruta || null,
        orden_entrega: s.orden_entrega,
        id_domicilio_entrega: s.id_domicilio_entrega || null,
        colaborador_nombre: s.colaborador_nombre || null,
        url_ensobrado: s.estado === 'PENDIENTE_ENSOBRADO' ? construirUrlPublicaSobre(s.token_publico) : null,
        fecha_creacion: s.fecha_creacion
    }));
}

/**
 * Auto-acopla sobres `PREPARADO` (`modalidad_entrega = 'CHOFER'`, `id_ruta IS NULL`) a Hojas de Ruta
 * activas (`ARMANDO` o `EN_CAMINO`) donde el mismo cliente tenga al menos una operación aún pendiente.
 */
async function acoplarSobresPreparadosARutasActivas(dbClient, { idRuta = null, codigoSobre = null } = {}) {
    if (!dbClient) return { acoplados: 0, detalles: [] };

    const rid = idRuta ? parseInt(idRuta, 10) : null;
    const cod = codigoSobre ? String(codigoSobre).trim().toUpperCase() : null;

    // Buscar sobres candidatos sin ruta asignada, listos para retirar por chofer y con fotos/monto válidos
    const sobresRes = await dbClient.query(
        `SELECT
            s.id,
            s.codigo_sobre,
            s.cliente_id,
            COALESCE(
                c.cliente_id::text,
                NULLIF(ltrim(TRIM(COALESCE(bc.lomas_soft_id, '')), '0'), ''),
                NULLIF(ltrim(TRIM(s.cliente_id), '0'), '')
            ) AS cid_canon,
            UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, CASE WHEN UPPER(s.cliente_id) LIKE 'CB-%' THEN s.cliente_id ELSE '' END))) AS codigo_bunker
         FROM public.factura_pagos_efectivo s
         LEFT JOIN public.bunker_clientes bc
           ON UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(s.cliente_id))
           OR (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(s.cliente_id), '0'))
         LEFT JOIN public.clientes c
           ON (bc.lomas_soft_id IS NOT NULL AND c.cliente_id::text = ltrim(TRIM(bc.lomas_soft_id), '0'))
           OR (bc.id IS NULL AND c.cliente_id::text = ltrim(TRIM(s.cliente_id), '0'))
         WHERE s.id_ruta IS NULL
           AND s.estado = 'PREPARADO'
           AND COALESCE(s.modalidad_entrega, 'CHOFER') = 'CHOFER'
           AND COALESCE(s.monto_declarado, 0) > 0
           AND NULLIF(TRIM(COALESCE(s.foto_frente_url, '')), '') IS NOT NULL
           AND NULLIF(TRIM(COALESCE(s.foto_dorso_url, '')), '') IS NOT NULL
           AND ($1::text IS NULL OR UPPER(TRIM(s.codigo_sobre)) = $1)
         ORDER BY s.id ASC`,
        [cod]
    );

    if (sobresRes.rowCount === 0) {
        return { acoplados: 0, detalles: [] };
    }

    // Relevar paradas aún PENDIENTES en rutas activas (ARMANDO o EN_CAMINO)
    const rutasPendRes = await dbClient.query(
        `WITH ops_pendientes AS (
            SELECT
                p.id_ruta,
                ltrim(TRIM(p.id_cliente::text), '0') AS cid_num,
                UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) AS cod_bunker,
                p.id_domicilio_entrega AS dom_id,
                COALESCE(p.orden_entrega, 999) AS ord
            FROM public.presupuestos p
            INNER JOIN public.rutas r ON r.id = p.id_ruta
            LEFT JOIN public.bunker_clientes bc
              ON (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(p.id_cliente::text), '0'))
              OR UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(p.id_cliente::text))
            WHERE r.estado IN ('ARMANDO', 'EN_CAMINO')
              AND ($1::int IS NULL OR r.id = $1)
              AND p.activo = true
              AND COALESCE(p.estado, '') NOT IN ('Anulado', 'Anulado por el Cliente', 'ANULADO')
              AND (
                  r.estado = 'ARMANDO'
                  OR COALESCE(p.estado_logistico, '') NOT IN ('ENTREGADO', 'RETIRADO', 'RECHAZADO', 'REPROGRAMADO', 'INGRESADO_LOCAL')
              )

            UNION ALL

            SELECT
                o.id_ruta,
                ltrim(TRIM(o.id_cliente::text), '0') AS cid_num,
                UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) AS cod_bunker,
                o.id_domicilio_entrega AS dom_id,
                COALESCE(o.orden_entrega, 999) AS ord
            FROM public.ordenes_tratamiento o
            INNER JOIN public.rutas r ON r.id = o.id_ruta
            LEFT JOIN public.bunker_clientes bc
              ON (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(o.id_cliente::text), '0'))
            WHERE r.estado IN ('ARMANDO', 'EN_CAMINO')
              AND ($1::int IS NULL OR r.id = $1)
              AND (
                  r.estado = 'ARMANDO'
                  OR o.estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION', 'PENDIENTE_DEVOLUCION_CLIENTE')
              )

            UNION ALL

            SELECT
                s2.id_ruta,
                COALESCE(
                    NULLIF(ltrim(TRIM(COALESCE(bc.lomas_soft_id, '')), '0'), ''),
                    NULLIF(ltrim(TRIM(s2.cliente_id), '0'), '')
                ) AS cid_num,
                UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, CASE WHEN UPPER(s2.cliente_id) LIKE 'CB-%' THEN s2.cliente_id ELSE '' END))) AS cod_bunker,
                s2.id_domicilio_entrega AS dom_id,
                COALESCE(s2.orden_entrega, 999) AS ord
            FROM public.factura_pagos_efectivo s2
            INNER JOIN public.rutas r ON r.id = s2.id_ruta
            LEFT JOIN public.bunker_clientes bc
              ON UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(s2.cliente_id))
              OR (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(s2.cliente_id), '0'))
            WHERE r.estado IN ('ARMANDO', 'EN_CAMINO')
              AND ($1::int IS NULL OR r.id = $1)
              AND s2.estado = 'PREPARADO'
        )
        SELECT
            op.id_ruta,
            r.estado AS ruta_estado,
            op.cid_num,
            op.cod_bunker,
            op.dom_id,
            op.ord
        FROM ops_pendientes op
        INNER JOIN public.rutas r ON r.id = op.id_ruta
        ORDER BY (r.estado = 'EN_CAMINO') DESC, r.id DESC, op.ord ASC`,
        [rid]
    );

    if (rutasPendRes.rowCount === 0) {
        return { acoplados: 0, detalles: [] };
    }

    const rutasTocar = new Set();
    const detalles = [];

    for (const sob of sobresRes.rows) {
        const cidSob = String(sob.cid_canon || '').trim();
        const cbSob = String(sob.codigo_bunker || '').trim().toUpperCase();

        const matchRuta = rutasPendRes.rows.find(op => {
            if (cbSob && op.cod_bunker && cbSob === op.cod_bunker) return true;
            if (cidSob && op.cid_num && cidSob === op.cid_num) return true;
            return false;
        });

        if (!matchRuta) continue;

        const upd = await dbClient.query(
            `UPDATE public.factura_pagos_efectivo
             SET id_ruta = $1,
                 id_domicilio_entrega = COALESCE(id_domicilio_entrega, $2),
                 orden_entrega = COALESCE(NULLIF(orden_entrega, 999), $3),
                 fecha_actualizacion = NOW()
             WHERE id = $4
               AND id_ruta IS NULL
               AND estado = 'PREPARADO'
             RETURNING id, codigo_sobre, id_ruta`,
            [matchRuta.id_ruta, matchRuta.dom_id || null, matchRuta.ord || 999, sob.id]
        );

        if (upd.rowCount > 0) {
            rutasTocar.add(matchRuta.id_ruta);
            detalles.push({
                id: sob.id,
                codigo_sobre: sob.codigo_sobre,
                id_ruta: matchRuta.id_ruta
            });
            console.log(`💵 [SOBRES-AUTO-ACOPLE] Sobre ${sob.codigo_sobre} acoplado automáticamente a Ruta #${matchRuta.id_ruta} (${matchRuta.ruta_estado})`);
        }
    }

    for (const rIdSync of rutasTocar) {
        await sincronizarParadasFisicasEnRuta(dbClient, rIdSync);
    }

    return {
        acoplados: detalles.length,
        detalles
    };
}

/**
 * Lista los sobres candidatos para la acción móvil "💵 Levantar Sobre" dentro de una Hoja de Ruta activa,
 * junto con los clientes presentes en la ruta (para generar un link/QR nuevo si aún no existe sobre).
 */
async function listarSobresDisponiblesParaLevantarEnRuta(dbClient, { idRuta, q = '' } = {}) {
    const rid = parseInt(idRuta, 10);
    const search = String(q || '').trim().toLowerCase();

    // 1. Clientes presentes en la ruta activa
    const clientesRuta = [];
    const cidsRutaSet = new Set();
    const codigosBunkerRutaSet = new Set();

    if (Number.isInteger(rid) && rid > 0) {
        const cliRutaRes = await dbClient.query(
            `WITH ops_ruta AS (
                SELECT
                    ltrim(TRIM(p.id_cliente::text), '0') AS cid_num,
                    p.id_domicilio_entrega AS dom_id,
                    COALESCE(p.orden_entrega, 999) AS ord
                FROM public.presupuestos p
                WHERE p.id_ruta = $1 AND p.activo = true
                  AND COALESCE(p.estado, '') NOT IN ('Anulado', 'Anulado por el Cliente', 'ANULADO')
                UNION ALL
                SELECT
                    ltrim(TRIM(o.id_cliente::text), '0') AS cid_num,
                    o.id_domicilio_entrega AS dom_id,
                    COALESCE(o.orden_entrega, 999) AS ord
                FROM public.ordenes_tratamiento o
                WHERE o.id_ruta = $1
                UNION ALL
                SELECT
                    COALESCE(NULLIF(ltrim(TRIM(COALESCE(bc_s.lomas_soft_id, '')), '0'), ''), ltrim(TRIM(s.cliente_id), '0')) AS cid_num,
                    s.id_domicilio_entrega AS dom_id,
                    COALESCE(s.orden_entrega, 999) AS ord
                FROM public.factura_pagos_efectivo s
                LEFT JOIN public.bunker_clientes bc_s
                  ON UPPER(TRIM(bc_s.codigo_bunker_cliente)) = UPPER(TRIM(s.cliente_id))
                  OR (bc_s.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc_s.lomas_soft_id), '0') = ltrim(TRIM(s.cliente_id), '0'))
                WHERE s.id_ruta = $1
            )
            SELECT DISTINCT ON (COALESCE(bc.codigo_bunker_cliente, op.cid_num))
                op.cid_num,
                op.dom_id,
                op.ord,
                bc.id AS bunker_id,
                bc.codigo_bunker_cliente,
                COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), bc.razon_social, op.cid_num) AS cliente_nombre,
                cd.direccion AS domicilio_direccion
            FROM ops_ruta op
            LEFT JOIN public.clientes c ON c.cliente_id::text = op.cid_num
            LEFT JOIN public.bunker_clientes bc
              ON (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = op.cid_num)
              OR UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(op.cid_num)
            LEFT JOIN public.clientes_domicilios cd ON cd.id = op.dom_id
            WHERE op.cid_num <> ''
            ORDER BY COALESCE(bc.codigo_bunker_cliente, op.cid_num), op.ord ASC`,
            [rid]
        );

        const sortedCli = cliRutaRes.rows.sort((a, b) => (a.ord ?? 999) - (b.ord ?? 999));
        for (const r of sortedCli) {
            if (r.cid_num) cidsRutaSet.add(String(r.cid_num));
            if (r.codigo_bunker_cliente) codigosBunkerRutaSet.add(String(r.codigo_bunker_cliente).trim().toUpperCase());
            clientesRuta.push({
                cliente_id: r.cid_num,
                codigo_bunker_cliente: r.codigo_bunker_cliente || r.cid_num,
                cliente_nombre: r.cliente_nombre,
                domicilio_id: r.dom_id || null,
                domicilio_direccion: r.domicilio_direccion || '',
                orden_entrega: r.ord
            });
        }
    }

    // 2. Buscar sobres activos (PREPARADO o PENDIENTE_ENSOBRADO) de los clientes de la ruta o que coincidan con `q`
    const sobresRes = await dbClient.query(
        `SELECT
            s.id,
            s.codigo_sobre,
            s.cliente_id,
            s.monto_declarado,
            s.monto_sugerido_inicial,
            s.estado,
            s.modalidad_entrega,
            s.foto_frente_url,
            s.foto_dorso_url,
            s.id_ruta,
            s.orden_entrega,
            s.id_domicilio_entrega,
            s.token_publico,
            s.colaborador_nombre,
            s.colaborador_telefono,
            s.fecha_creacion,
            bc.codigo_bunker_cliente,
            COALESCE(c.cliente_id::text, NULLIF(ltrim(TRIM(COALESCE(bc.lomas_soft_id, '')), '0'), ''), ltrim(TRIM(s.cliente_id), '0')) AS cid_num,
            COALESCE(NULLIF(TRIM(s.cliente_nombre_snapshot), ''), NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), bc.razon_social, s.cliente_id) AS cliente_nombre
         FROM public.factura_pagos_efectivo s
         LEFT JOIN public.bunker_clientes bc
           ON UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(s.cliente_id))
           OR (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(s.cliente_id), '0'))
         LEFT JOIN public.clientes c
           ON (bc.lomas_soft_id IS NOT NULL AND c.cliente_id::text = ltrim(TRIM(bc.lomas_soft_id), '0'))
           OR (bc.id IS NULL AND c.cliente_id::text = ltrim(TRIM(s.cliente_id), '0'))
         WHERE s.estado IN ('PREPARADO', 'PENDIENTE_ENSOBRADO')
           AND COALESCE(s.modalidad_entrega, 'CHOFER') = 'CHOFER'
           AND (s.id_ruta IS NULL OR ($1::int IS NOT NULL AND s.id_ruta = $1))
         ORDER BY (s.estado = 'PREPARADO') DESC, s.fecha_actualizacion DESC NULLS LAST, s.id DESC
         LIMIT 60`,
        [Number.isInteger(rid) && rid > 0 ? rid : null]
    );

    const terminos = search ? search.split(/\s+/).filter(Boolean) : [];

    const sobresMapeados = sobresRes.rows
        .map(s => {
            const cbNorm = String(s.codigo_bunker_cliente || s.cliente_id || '').trim().toUpperCase();
            const cidNorm = String(s.cid_num || '').trim();
            const esClienteDeLaRuta = codigosBunkerRutaSet.has(cbNorm) || (cidNorm && cidsRutaSet.has(cidNorm));
            const tieneFotos = Boolean(s.foto_frente_url && s.foto_dorso_url);
            const montoNum = s.monto_declarado !== null ? parseFloat(s.monto_declarado) : null;
            const listoParaLevantar = s.estado === 'PREPARADO' && tieneFotos && Number(montoNum) > 0;

            return {
                id: s.id,
                codigo_sobre: s.codigo_sobre,
                cliente_id: cidNorm || s.cliente_id,
                codigo_bunker_cliente: s.codigo_bunker_cliente || s.cliente_id,
                cliente_nombre: s.cliente_nombre,
                es_cliente_ruta: esClienteDeLaRuta,
                estado: s.estado,
                listo_para_levantar: listoParaLevantar,
                monto_declarado: montoNum,
                monto_sugerido_inicial: s.monto_sugerido_inicial !== null ? parseFloat(s.monto_sugerido_inicial) : null,
                foto_frente_url: s.foto_frente_url || null,
                foto_dorso_url: s.foto_dorso_url || null,
                tiene_fotos_completas: tieneFotos,
                id_ruta: s.id_ruta || null,
                orden_entrega: s.orden_entrega,
                id_domicilio_entrega: s.id_domicilio_entrega || null,
                colaborador_nombre: s.colaborador_nombre || null,
                url_ensobrado: s.estado === 'PENDIENTE_ENSOBRADO' ? construirUrlPublicaSobre(s.token_publico) : null,
                fecha_creacion: s.fecha_creacion
            };
        })
        .filter(item => {
            if (terminos.length === 0) {
                // Sin búsqueda explícita: priorizar clientes de la ruta activa + sobres PREPARADO recientes
                return item.es_cliente_ruta || item.estado === 'PREPARADO';
            }
            const bolsa = `${item.codigo_sobre} ${item.cliente_nombre} ${item.codigo_bunker_cliente} ${item.cliente_id} ${item.colaborador_nombre || ''}`.toLowerCase();
            return terminos.every(t => bolsa.includes(t));
        })
        .sort((a, b) => {
            if (a.es_cliente_ruta !== b.es_cliente_ruta) return a.es_cliente_ruta ? -1 : 1;
            if (a.listo_para_levantar !== b.listo_para_levantar) return a.listo_para_levantar ? -1 : 1;
            return b.id - a.id;
        });

    return {
        sobres: sobresMapeados,
        clientes_ruta: clientesRuta
    };
}

/**
 * Vincula un sobre a la Hoja de Ruta activa (si no estaba vinculado aún) y registra su retiro físico
 * por el chofer (`EN_TRANSITO`), cumpliendo estrictamente la política de NO recibir sobres a ciegas.
 */
async function vincularYRetirarSobreEnRuta(dbPool, {
    sobreId,
    idRuta = null,
    idDomicilioEntrega = null,
    choferNombre = 'Chofer LAMDA',
    pagosEfectivoService
}) {
    const raw = String(sobreId ?? '').trim();
    if (!raw) {
        const err = new Error('Identificador de sobre requerido.');
        err.statusCode = 400;
        throw err;
    }

    const cleanStr = raw.toUpperCase().startsWith('SOB-') && /^\d+$/.test(raw.slice(4)) ? raw : raw;
    const isNumericId = /^\d+$/.test(cleanStr);
    const codigoCandidate = isNumericId ? `SOB-${cleanStr}` : cleanStr.toUpperCase();

    const client = await dbPool.connect();
    let targetSobreId = null;
    let rutaParaSincronizar = null;

    try {
        await client.query('BEGIN');

        const resSobre = await client.query(
            `SELECT *
             FROM public.factura_pagos_efectivo
             WHERE ($1::int IS NOT NULL AND id = $1)
                OR UPPER(TRIM(codigo_sobre)) = $2
             ORDER BY ($1::int IS NOT NULL AND id = $1) DESC
             LIMIT 1
             FOR UPDATE`,
            [isNumericId ? parseInt(cleanStr, 10) : null, codigoCandidate]
        );

        if (resSobre.rowCount === 0) {
            const err = new Error(`No se encontró el sobre ${raw}.`);
            err.statusCode = 404;
            throw err;
        }

        const sobre = resSobre.rows[0];
        targetSobreId = sobre.id;

        // Política innegociable LAMDA: prohibido levantar sobres a ciegas (sin cierre de conteo y fotos del cliente)
        if (sobre.estado === 'PENDIENTE_ENSOBRADO') {
            const err = new Error(`El sobre ${sobre.codigo_sobre} aún no fue cerrado por el cliente (faltan conteo de billetes y fotos). Compartile el link o QR para que lo complete antes de retirarlo.`);
            err.statusCode = 409;
            err.code = 'SOBRE_PENDIENTE_ENSOBRADO';
            err.url_ensobrado = construirUrlPublicaSobre(sobre.token_publico);
            err.codigo_sobre = sobre.codigo_sobre;
            throw err;
        }

        if (['CANCELADO', 'ACREDITADO'].includes(sobre.estado)) {
            const err = new Error(`El sobre ${sobre.codigo_sobre} ya se encuentra en estado ${sobre.estado} y no puede retirarse.`);
            err.statusCode = 409;
            throw err;
        }

        const tieneFotos = Boolean(
            String(sobre.foto_frente_url || '').trim() &&
            String(sobre.foto_dorso_url || '').trim()
        );
        const montoValido = Number(sobre.monto_declarado || 0) > 0;
        if (sobre.estado === 'PREPARADO' && (!tieneFotos || !montoValido)) {
            const err = new Error(`El sobre ${sobre.codigo_sobre} no cuenta con el monto declarado y las 2 fotografías obligatorias del cliente.`);
            err.statusCode = 409;
            err.code = 'SOBRE_INCOMPLETO';
            throw err;
        }

        const ridNum = idRuta ? parseInt(idRuta, 10) : (sobre.id_ruta ? parseInt(sobre.id_ruta, 10) : null);
        const domNum = idDomicilioEntrega ? parseInt(idDomicilioEntrega, 10) : (sobre.id_domicilio_entrega ? parseInt(sobre.id_domicilio_entrega, 10) : null);

        if (ridNum && Number.isInteger(ridNum) && ridNum > 0) {
            await client.query(
                `UPDATE public.factura_pagos_efectivo
                 SET id_ruta = COALESCE(id_ruta, $1),
                     id_domicilio_entrega = COALESCE($2, id_domicilio_entrega),
                     modalidad_entrega = 'CHOFER',
                     fecha_actualizacion = NOW()
                 WHERE id = $3`,
                [ridNum, domNum, sobre.id]
            );
            rutaParaSincronizar = ridNum;
            await sincronizarParadasFisicasEnRuta(client, ridNum);
        }

        await client.query('COMMIT');
    } catch (errTx) {
        await client.query('ROLLBACK');
        throw errTx;
    } finally {
        client.release();
    }

    // Actualizar estado a EN_TRANSITO + chofer_nombre + fecha_retiro_chofer + sincronización en vivo con Supabase
    const sobreActualizado = await pagosEfectivoService.actualizarEstado({
        sobreId: targetSobreId,
        nuevoEstado: 'EN_TRANSITO',
        choferNombre: choferNombre || 'Chofer LAMDA',
        modalidadEntrega: 'CHOFER'
    });

    return {
        sobre: sobreActualizado,
        id_ruta: sobreActualizado.id_ruta || rutaParaSincronizar || null
    };
}

module.exports = {
    construirUrlPublicaSobre,
    resolverIdentidadClienteSobre,
    obtenerSobresPendientesCliente,
    acoplarSobresPreparadosARutasActivas,
    listarSobresDisponiblesParaLevantarEnRuta,
    vincularYRetirarSobreEnRuta
};
