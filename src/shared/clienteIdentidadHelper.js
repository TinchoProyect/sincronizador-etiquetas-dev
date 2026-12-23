'use strict';

/**
 * Helper Canónico SSOT de Identidad de Clientes (Presupuestos ↔ Legacy ↔ Búnker)
 *
 * REGLA INVARIANTE:
 *   `public.clientes.cliente_id` / `public.presupuestos.id_cliente` / `public.bunker_clientes.lomas_soft_id`
 *   pertenecen al dominio de códigos comerciales legacy (Lomasoft).
 *   `public.bunker_clientes.id` es una PK autoincremental interna completamente independiente.
 *
 *   QUEDA TERMINANTEMENTE PROHIBIDO cruzar `bunker_clientes.id` contra
 *   `presupuestos.id_cliente` o `clientes.cliente_id`.
 */

function limpiarDigitosCuit(valor) {
    return String(valor || '').replace(/\D/g, '');
}

/**
 * Normaliza un identificador comercial de cliente (ej: '15', '015', '0015', 'CB-0070', 'prospecto').
 * Nunca interpreta un número escalar como PK `bunker_clientes.id`.
 */
function normalizarIdentificadorComercialCliente(rawId) {
    const raw = String(rawId ?? '').trim();
    const lower = raw.toLowerCase();
    const upper = raw.toUpperCase();
    const esProspecto = lower === 'prospecto' || lower === 'libre';
    const esCodigoBunker = /^CB-/i.test(raw);
    const esNumerico = !esProspecto && !esCodigoBunker && /^[0-9]+$/.test(raw) && raw.length < 10;
    const parsed = esNumerico ? parseInt(raw, 10) : NaN;
    const numeroEntero = (Number.isInteger(parsed) && parsed > 0) ? parsed : null;
    const lomasPadded4 = numeroEntero !== null ? String(numeroEntero).padStart(4, '0') : null;

    return {
        raw,
        upper,
        esProspecto,
        esCodigoBunker,
        esNumerico,
        numeroEntero,
        lomasPadded4
    };
}

/**
 * Fragmento SQL canónico para unir `public.presupuestos` con `public.clientes` (legacy).
 */
function sqlJoinClientesDesdePresupuesto(aliasPresu = 'p', aliasClientes = 'c') {
    return `
        LEFT JOIN public.clientes ${aliasClientes} ON (
            CASE WHEN TRIM(COALESCE(${aliasPresu}.id_cliente, '')) ~ '^[0-9]+$'
                      AND LENGTH(TRIM(COALESCE(${aliasPresu}.id_cliente, ''))) < 10
                 THEN ${aliasClientes}.cliente_id = CAST(TRIM(${aliasPresu}.id_cliente) AS integer)
                 ELSE false END
        )
    `;
}

/**
 * Fragmento SQL canónico para unir `public.presupuestos` con `public.bunker_clientes`
 * en modo `LEFT JOIN LATERAL (...) <aliasBunker> ON true` determinista y libre de colisiones.
 *
 * Prioridad:
 *   1) Match exacto por `codigo_bunker_cliente` (insensible a mayúsculas/espacios)
 *   2) Match numérico exacto por `lomas_soft_id::integer` vs `clientes.cliente_id` / `presupuestos.id_cliente`
 *   NUNCA compara `bc_inner.id = cliente_id`.
 */
function sqlLateralBunkerDesdePresupuesto(aliasPresu = 'p', aliasClientes = 'c', aliasBunker = 'bc') {
    const idClienteTrim = `TRIM(COALESCE(${aliasPresu}.id_cliente, ''))`;
    const idClienteIntExpr = `CASE WHEN ${idClienteTrim} ~ '^[0-9]+$' AND LENGTH(${idClienteTrim}) < 10 THEN CAST(${idClienteTrim} AS integer) ELSE NULL END`;
    const targetLegacyIntExpr = aliasClientes
        ? `COALESCE(${aliasClientes}.cliente_id, ${idClienteIntExpr})`
        : idClienteIntExpr;

    return `
        LEFT JOIN LATERAL (
            SELECT bc_inner.*
            FROM public.bunker_clientes bc_inner
            WHERE UPPER(TRIM(COALESCE(bc_inner.codigo_bunker_cliente, ''))) = UPPER(${idClienteTrim})
               OR (
                   ${targetLegacyIntExpr} IS NOT NULL
                   AND TRIM(COALESCE(bc_inner.lomas_soft_id, '')) ~ '^[0-9]+$'
                   AND LENGTH(TRIM(COALESCE(bc_inner.lomas_soft_id, ''))) < 10
                   AND CAST(TRIM(bc_inner.lomas_soft_id) AS integer) = ${targetLegacyIntExpr}
               )
            ORDER BY
                (UPPER(TRIM(COALESCE(bc_inner.codigo_bunker_cliente, ''))) = UPPER(${idClienteTrim})) DESC,
                bc_inner.id ASC
            LIMIT 1
        ) ${aliasBunker} ON true
    `;
}

/**
 * Resuelve una ficha de `public.bunker_clientes` de forma determinista y sin ambigüedad entre dominios.
 *
 * Modos soportados:
 *  - Objeto tipado:
 *      { bunkerClienteId, codigoBunkerCliente, clienteIdLegacy, clienteId }
 *      • Si viene `codigoBunkerCliente` no vacío -> busca ESTRICTAMENTE por `codigo_bunker_cliente`.
 *      • Else si viene `bunkerClienteId` entero > 0 -> busca ESTRICTAMENTE por `bc.id`.
 *      • Else usa `clienteIdLegacy ?? clienteId` como identificador comercial escalar.
 *  - Escalar (string | number, ej. '15', '015', '0015', 'CB-0070'):
 *      • Busca EXCLUSIVAMENTE por `codigo_bunker_cliente` o `lomas_soft_id::integer`.
 *      • NUNCA compara contra `bc.id`.
 */
async function resolverClienteBunkerComercial(db, identificador, opciones = {}) {
    if (!db || identificador === null || identificador === undefined) return null;

    const incluirLista = opciones.incluirLista !== false;

    let modo = 'COMERCIAL'; // 'CODIGO_BUNKER' | 'BUNKER_PK' | 'COMERCIAL'
    let valorBusqueda = null;
    let infoComercial = null;

    if (typeof identificador === 'object') {
        const codBunker = String(identificador.codigoBunkerCliente || '').trim();
        const pkRaw = parseInt(identificador.bunkerClienteId, 10);
        const pkValid = (identificador.bunkerClienteId !== null && identificador.bunkerClienteId !== undefined && Number.isInteger(pkRaw) && pkRaw > 0)
            ? pkRaw
            : null;
        const legacyRaw = identificador.clienteIdLegacy !== undefined && identificador.clienteIdLegacy !== null && String(identificador.clienteIdLegacy).trim() !== ''
            ? identificador.clienteIdLegacy
            : identificador.clienteId;

        if (codBunker) {
            modo = 'CODIGO_BUNKER';
            valorBusqueda = codBunker;
        } else if (pkValid !== null) {
            modo = 'BUNKER_PK';
            valorBusqueda = pkValid;
        } else if (legacyRaw !== undefined && legacyRaw !== null && String(legacyRaw).trim() !== '') {
            infoComercial = normalizarIdentificadorComercialCliente(legacyRaw);
        } else {
            return null;
        }
    } else {
        infoComercial = normalizarIdentificadorComercialCliente(identificador);
    }

    if (modo === 'COMERCIAL') {
        if (!infoComercial || !infoComercial.raw || infoComercial.esProspecto) {
            return null;
        }
        if (!infoComercial.esCodigoBunker && infoComercial.numeroEntero === null) {
            // Permitir coincidencia exacta por código comercial aunque no tenga prefijo CB- (ej. alias futuro),
            // pero jamás interpretar basura como PK numérica.
        }
    }

    const selectLista = incluirLista
        ? `,
            lp.bunker_lista_precio_id AS lista_id,
            lp.lista_nombre AS lista_nombre`
        : `,
            NULL::integer AS lista_id,
            NULL::text AS lista_nombre`;

    const joinLista = incluirLista
        ? `
        LEFT JOIN LATERAL (
            SELECT bclp.bunker_lista_precio_id, blp.nombre AS lista_nombre
            FROM public.bunker_cliente_listas_precios bclp
            LEFT JOIN public.bunker_listas_precios blp ON blp.id = bclp.bunker_lista_precio_id
            WHERE bclp.bunker_cliente_id = bc.id
            ORDER BY bclp.id ASC
            LIMIT 1
        ) lp ON true`
        : '';

    const selectBase = `
        SELECT
            bc.id AS bunker_cliente_id,
            bc.codigo_bunker_cliente,
            bc.lomas_soft_id,
            bc.cliente_nombre,
            bc.razon_social,
            bc.cuit_cuil,
            bc.condicion_iva,
            bc.salvavidas_modo,
            bc.salvavidas_tasa_tem,
            bc.salvavidas_dias_estandar,
            bc.salvavidas_dias_cortesia${selectLista},
            c.cliente_id AS legacy_cliente_id,
            c.cuit AS legacy_cuit,
            c.lista_precios AS legacy_lista_precios
        FROM public.bunker_clientes bc
        LEFT JOIN public.clientes c ON (
            TRIM(COALESCE(bc.lomas_soft_id, '')) ~ '^[0-9]+$'
            AND LENGTH(TRIM(COALESCE(bc.lomas_soft_id, ''))) < 10
            AND c.cliente_id = CAST(TRIM(bc.lomas_soft_id) AS integer)
        )${joinLista}
    `;

    let query;
    let params;

    if (modo === 'CODIGO_BUNKER') {
        query = `
            ${selectBase}
            WHERE UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) = UPPER(TRIM($1))
            ORDER BY bc.id ASC
            LIMIT 1
        `;
        params = [valorBusqueda];
    } else if (modo === 'BUNKER_PK') {
        query = `
            ${selectBase}
            WHERE bc.id = $1::integer
            LIMIT 1
        `;
        params = [valorBusqueda];
    } else {
        query = `
            ${selectBase}
            WHERE UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) = UPPER(TRIM($1))
               OR (
                   $2::integer IS NOT NULL
                   AND TRIM(COALESCE(bc.lomas_soft_id, '')) ~ '^[0-9]+$'
                   AND LENGTH(TRIM(COALESCE(bc.lomas_soft_id, ''))) < 10
                   AND CAST(TRIM(bc.lomas_soft_id) AS integer) = $2::integer
               )
            ORDER BY
                (UPPER(TRIM(COALESCE(bc.codigo_bunker_cliente, ''))) = UPPER(TRIM($1))) DESC,
                bc.id ASC
            LIMIT 1
        `;
        params = [infoComercial.raw, infoComercial.numeroEntero];
    }

    const res = await db.query(query, params);
    return res.rows.length > 0 ? res.rows[0] : null;
}

/**
 * Guardrail de coherencia fiscal: alerta si un vínculo Legacy ↔ Búnker cruza dos CUIT distintos.
 */
function validarCoherenciaFiscalCliente(legacyCuit, bunkerCuit, contexto = '') {
    const legacyCuitNorm = limpiarDigitosCuit(legacyCuit);
    const bunkerCuitNorm = limpiarDigitosCuit(bunkerCuit);

    if (legacyCuitNorm.length >= 8 && bunkerCuitNorm.length >= 8 && legacyCuitNorm !== bunkerCuitNorm) {
        console.error(
            `🚨 [IDENTIDAD-CLIENTE-GUARDRAIL] Discrepancia de CUIT detectada${contexto ? ` en ${contexto}` : ''}: ` +
            `legacy="${legacyCuitNorm}" vs bunker="${bunkerCuitNorm}"`
        );
        return { ok: false, legacyCuitNorm, bunkerCuitNorm };
    }
    return { ok: true, legacyCuitNorm, bunkerCuitNorm };
}

module.exports = {
    normalizarIdentificadorComercialCliente,
    sqlJoinClientesDesdePresupuesto,
    sqlLateralBunkerDesdePresupuesto,
    resolverClienteBunkerComercial,
    validarCoherenciaFiscalCliente
};
