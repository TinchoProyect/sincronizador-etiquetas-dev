/**
 * Servicio de Conversión: Presupuesto → Factura BORRADOR
 * Mapea datos de presupuestos a facturas listas para AFIP
 */

const { pool } = require('../config/database');
const { fechaActual } = require('../config/timezone');
const { porcentajeToCodigoAfip, calcularIva } = require('../utils/iva-helper');
const { PTO_VTA, TOPE_CF_SIN_IDENTIFICAR } = require('../config/afip');
const { calcularCostoIntegradoArticulo } = require('./costoIntegradoService');
const {
    sanitizarSinLamda,
    construirSnapshotsNodoB2C,
    descomponerPrecioFinalConIva
} = require('./nodoB2cFacturaHelper');

console.log('🔍 [PRESUPUESTO-FACTURA] Cargando servicio de conversión...');
console.log(`🔍 [PRESUPUESTO-FACTURA] Punto de Venta configurado: ${PTO_VTA}`);

/**
 * Normalización tolerante de Condición IVA (case/acento-insensible)
 * Fuente única de verdad para determinar tipo de comprobante y CondicionIVAReceptorId ARCA.
 */
function normalizarCondicionIva(condicionIva) {
    const raw = String(condicionIva || '').trim();
    const norm = raw
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ');

    if (norm.includes('inscripto')) {
        return { tipo_cbte: 1, condicion_iva_id: 1, label: 'Responsable Inscripto' };
    }
    if (norm.includes('monotributo') || norm.includes('monotributista')) {
        return { tipo_cbte: 6, condicion_iva_id: 6, label: 'Monotributo' };
    }
    if (norm.includes('exento')) {
        return { tipo_cbte: 6, condicion_iva_id: 4, label: 'Exento' };
    }
    if (norm.includes('no responsable')) {
        return { tipo_cbte: 6, condicion_iva_id: 3, label: 'No Responsable' };
    }
    if (norm.includes('liberado')) {
        return { tipo_cbte: 6, condicion_iva_id: 10, label: 'IVA Liberado' };
    }
    return { tipo_cbte: 6, condicion_iva_id: 5, label: 'Consumidor Final' };
}

const LABELS_TIPO_CBTE = {
    1: 'Factura A',
    6: 'Factura B',
    11: 'Factura C',
    3: 'Nota de Crédito A',
    8: 'Nota de Crédito B',
    13: 'Nota de Crédito C'
};

const LABELS_DOC_TIPO = {
    80: 'CUIT',
    86: 'CUIL',
    96: 'DNI',
    99: 'Sin identificar'
};

function formatearDocumentoFiscal(docTipo, docNro) {
    const digits = String(docNro || '').replace(/\D/g, '');
    if ((docTipo === 80 || docTipo === 86) && digits.length === 11) {
        return `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}`;
    }
    if (docTipo === 96 && digits.length >= 7) {
        return digits;
    }
    return '';
}

/**
 * Mapeo de Condición IVA a Tipo de Comprobante (mantenido por compatibilidad)
 */
const MAPEO_TIPO_CBTE = {
    'Responsable Inscripto': 1,      // Factura A
    'Monotributo': 6,                 // Factura B
    'Consumidor Final': 6,            // Factura B
    'Exento': 6,                      // Factura B
    'No Responsable': 6,              // Factura B
    'IVA Liberado': 6                 // Factura B
};

/**
 * Mapeo de Condición IVA a Código AFIP (mantenido por compatibilidad)
 */
const MAPEO_CONDICION_IVA = {
    'Responsable Inscripto': 1,
    'Monotributo': 6,
    'Consumidor Final': 5,
    'Exento': 4,
    'No Responsable': 3,
    'IVA Liberado': 10
};

/**
 * Mapeo de Condición IVA a Tipo de Documento (mantenido por compatibilidad)
 */
const MAPEO_DOC_TIPO = {
    'Responsable Inscripto': 80,     // CUIT
    'Monotributo': 80,                // CUIT
    'Consumidor Final': 99,           // Sin identificar
    'Exento': 80,                     // CUIT
    'No Responsable': 96,             // DNI
    'IVA Liberado': 80                // CUIT
};


/**
 * Obtener datos completos del presupuesto
 */
async function obtenerDatosPresupuesto(presupuestoId) {
    console.log(`🔍 [PRESUPUESTO-FACTURA] Obteniendo datos del presupuesto ${presupuestoId}...`);

    try {
        // Obtener presupuesto
        const presupuestoQuery = `
            SELECT * FROM presupuestos
            WHERE id = $1
        `;
        const presupuestoResult = await pool.query(presupuestoQuery, [presupuestoId]);

        if (presupuestoResult.rows.length === 0) {
            throw new Error(`Presupuesto ${presupuestoId} no encontrado`);
        }

        const presupuesto = presupuestoResult.rows[0];
        console.log(`✅ [PRESUPUESTO-FACTURA] Presupuesto encontrado: ${presupuesto.id_presupuesto_ext}`);

        // Obtener cliente resolviendo unificadamente public.clientes + public.bunker_clientes
        // (priorizando datos fiscales de bunker_clientes y tolerando altas directas en Búnker)
        const clienteQuery = `
            WITH clientes_unificados AS (
                SELECT
                    c.id,
                    COALESCE(
                        c.cliente_id,
                        CASE WHEN bc.lomas_soft_id ~ '^[0-9]+$' AND LENGTH(bc.lomas_soft_id) < 10 THEN bc.lomas_soft_id::integer ELSE NULL END
                    ) AS cliente_id,
                    bc.id AS bunker_cliente_id,
                    bc.codigo_bunker_cliente,
                    bc.lomas_soft_id,
                    c.lista_precios,
                    c.zona,
                    c.vendedor,
                    c.telefono,
                    c.telefono_2,
                    c.celular,
                    c.email,
                    c.limite_cta,
                    c.nacimiento,
                    c.pais,
                    COALESCE(NULLIF(TRIM(bc.dni), ''), NULLIF(NULLIF(TRIM(c.dni), '0'), '')) AS dni,
                    c.created_at,
                    c.updated_at,
                    c.modalidad_default,
                    c.dia_preferido_reparto,
                    CASE
                        WHEN bc.id IS NOT NULL THEN NULL
                        ELSE c.nombre
                    END AS nombre,
                    COALESCE(NULLIF(TRIM(bc.razon_social), ''), NULLIF(TRIM(bc.cliente_nombre), ''), c.apellido) AS apellido,
                    COALESCE(NULLIF(TRIM(bc.cuit_cuil), ''), NULLIF(TRIM(c.cuit), '')) AS cuit,
                    COALESCE(NULLIF(TRIM(bc.condicion_iva), ''), NULLIF(TRIM(c.condicion_iva), ''), 'Consumidor Final') AS condicion_iva,
                    COALESCE(NULLIF(TRIM(bc.domicilio_fiscal), ''), NULLIF(TRIM(c.domicilio), '')) AS domicilio,
                    COALESCE(NULLIF(TRIM(bc.provincia), ''), NULLIF(TRIM(c.provincia), '')) AS provincia,
                    bc.preferencia_facturacion AS preferencia_facturacion_bunker,
                    c.preferencia_facturacion AS preferencia_facturacion_legacy,
                    CASE
                        WHEN UPPER(TRIM(COALESCE(bc.preferencia_facturacion, ''))) IN ('ARCA', 'INTERNO') THEN UPPER(TRIM(bc.preferencia_facturacion))
                        WHEN UPPER(TRIM(COALESCE(c.preferencia_facturacion, ''))) IN ('ARCA', 'INTERNO') THEN UPPER(TRIM(c.preferencia_facturacion))
                        ELSE COALESCE(NULLIF(UPPER(TRIM(bc.preferencia_facturacion)), ''), NULLIF(UPPER(TRIM(c.preferencia_facturacion)), ''), 'PREGUNTAR')
                    END AS preferencia_facturacion
                FROM public.clientes c
                FULL OUTER JOIN public.bunker_clientes bc ON (
                    CASE
                        WHEN bc.lomas_soft_id ~ '^[0-9]+$' AND LENGTH(bc.lomas_soft_id) < 10 THEN bc.lomas_soft_id::integer
                        ELSE NULL
                    END
                ) = c.cliente_id
            )
            SELECT *
            FROM clientes_unificados
            WHERE cliente_id = (
                      CASE WHEN TRIM($1::text) ~ '^[0-9]+$' AND LENGTH(TRIM($1::text)) < 10
                           THEN TRIM($1::text)::integer
                           ELSE NULL END
                  )
               OR codigo_bunker_cliente = TRIM($1::text)
               OR lomas_soft_id = TRIM($1::text)
               OR (TRIM($1::text) ~ '^[0-9]+$' AND LENGTH(TRIM($1::text)) <= 4 AND lomas_soft_id = LPAD(TRIM($1::text), 4, '0'))
            ORDER BY
                CASE
                    WHEN cliente_id = (CASE WHEN TRIM($1::text) ~ '^[0-9]+$' AND LENGTH(TRIM($1::text)) < 10 THEN TRIM($1::text)::integer ELSE NULL END) THEN 0
                    WHEN codigo_bunker_cliente = TRIM($1::text) THEN 1
                    ELSE 2
                END ASC
            LIMIT 1
        `;
        const clienteResult = await pool.query(clienteQuery, [String(presupuesto.id_cliente ?? '').trim()]);

        if (clienteResult.rows.length === 0) {
            throw new Error(`Cliente ${presupuesto.id_cliente} no encontrado`);
        }

        const cliente = clienteResult.rows[0];
        console.log(`✅ [PRESUPUESTO-FACTURA] Cliente encontrado: ${cliente.apellido || cliente.nombre || 'Sin nombre'}`);

        // Obtener detalles con nombre del artículo (incluyendo ingredientes de kit y costo base)
        const detallesQuery = `
            SELECT 
                pd.*,
                COALESCE(
                    NULLIF(TRIM(ba.descripcion_generada), ''),
                    NULLIF(TRIM(ba.descripcion), ''),
                    NULLIF(TRIM(a.nombre), ''),
                    NULLIF(TRIM(ing.nombre), ''),
                    pd.articulo
                ) as descripcion_articulo,
                CASE WHEN ing.id IS NOT NULL THEN true ELSE false END as es_ingrediente,
                COALESCE(ba.costo_base, ing.costo_patron, 0) as costo_unitario_base
            FROM presupuestos_detalles pd
            LEFT JOIN public.ingredientes ing ON (ing.id::text = pd.articulo OR ing.codigo::text = pd.articulo)
            LEFT JOIN public.articulos a ON (a.numero = pd.articulo OR a.codigo_barras = pd.articulo)
            LEFT JOIN public.bunker_articulos ba ON (ba.articulo_id = pd.articulo OR ba.articulo_id = a.numero)
            WHERE pd.id_presupuesto = $1
            ORDER BY pd.id
        `;
        const detallesResult = await pool.query(detallesQuery, [presupuestoId]);

        const detalles = detallesResult.rows;
        console.log(`✅ [PRESUPUESTO-FACTURA] ${detalles.length} items encontrados`);

        // Detectar si el presupuesto corresponde a un pedido de Nodo B2C (nodos_pedidos_vecinos)
        const nodoPedidoQuery = `
            SELECT
                npv.*,
                nm.slug AS nodo_slug,
                nm.codigo_nodo AS nodo_codigo,
                nm.nombre_marca AS nodo_nombre_marca,
                nm.subtitulo_marca AS nodo_subtitulo_marca,
                nm.gestor_nombre AS nodo_gestor_nombre,
                nm.gestor_telefono AS nodo_gestor_telefono,
                nm.gestor_email AS nodo_gestor_email,
                nm.barrio_zona AS nodo_barrio_zona,
                nm.alias_bancario_display AS nodo_alias_bancario,
                nm.cbu_display AS nodo_cbu_display,
                nm.titular_display AS nodo_titular_display,
                nm.banco_display AS nodo_banco_display,
                nm.color_primario AS nodo_color_primario,
                nm.bajada_marca AS nodo_bajada_marca,
                nm.direccion_retiro AS nodo_direccion_retiro,
                nm.tema_visual AS nodo_tema_visual,
                nm.logo_original_base64 AS nodo_logo_original_base64,
                nm.config_perfil_publico AS nodo_config_perfil_publico,
                nm.lista_precio_bunker_id AS nodo_lista_precio_bunker_id,
                ep.destinatario_dni AS ep_destinatario_dni,
                ep.calle AS ep_calle,
                ep.altura AS ep_altura,
                ep.piso_depto AS ep_piso_depto,
                ep.localidad_nombre AS ep_localidad_nombre,
                ep.provincia_nombre AS ep_provincia_nombre,
                ep.cp_destino AS ep_cp_destino,
                ep.costo_envio_cliente AS ep_costo_envio_cliente,
                ep.email_contacto AS ep_email_contacto
            FROM public.nodos_pedidos_vecinos npv
            JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
            LEFT JOIN LATERAL (
                SELECT *
                FROM public.nodos_pedidos_envios_postales ep
                WHERE ep.pedido_id = npv.id
                ORDER BY ep.id DESC
                LIMIT 1
            ) ep ON true
            WHERE npv.presupuesto_id_local = $1
               OR ($2::text <> '' AND npv.codigo_pedido = $2::text)
            ORDER BY (npv.presupuesto_id_local = $1) DESC, npv.id DESC
            LIMIT 1
        `;
        const nodoPedidoRes = await pool.query(nodoPedidoQuery, [
            presupuestoId,
            String(presupuesto.id_presupuesto_ext || '').trim()
        ]);
        const pedidoNodo = nodoPedidoRes.rows[0] || null;
        if (pedidoNodo && Boolean(pedidoNodo.es_simulacion)) {
            throw new Error(`Bloqueo Sandbox: el pedido #${pedidoNodo.codigo_pedido} pertenece a un Nodo en MODO_PRUEBA (es_simulacion = true) y no puede generar borradores ni comprobantes fiscales ARCA.`);
        }
        let itemsNodo = [];
        let snapshotsB2C = null;

        if (pedidoNodo) {
            const itemsNodoRes = await pool.query(
                `SELECT
                    npi.*,
                    ba.porcentaje_iva,
                    ba.alicuota_iva_compra_real,
                    ba.compra_tiene_credito_fiscal,
                    COALESCE(ba.costo_base, 0) AS costo_unitario_base
                 FROM public.nodos_pedidos_items npi
                 LEFT JOIN public.bunker_articulos ba ON ba.articulo_id = npi.sku_nodo
                 WHERE npi.pedido_id = $1
                 ORDER BY npi.id ASC`,
                [pedidoNodo.id]
            );
            itemsNodo = itemsNodoRes.rows;
            snapshotsB2C = construirSnapshotsNodoB2C(pedidoNodo);
            console.log(`🛍️ [PRESUPUESTO-FACTURA] Pedido de Nodo B2C detectado: ${pedidoNodo.codigo_pedido} (${pedidoNodo.nodo_nombre_marca}) | Receptor: ${snapshotsB2C.receptor_snapshot_json.nombre} | Total: $${pedidoNodo.total_vecino}`);
        }

        if (detalles.length === 0 && itemsNodo.length === 0) {
            throw new Error('El presupuesto no tiene items');
        }

        return {
            presupuesto,
            cliente,
            detalles,
            pedidoNodo,
            itemsNodo,
            snapshotsB2C
        };

    } catch (error) {
        console.error(`❌ [PRESUPUESTO-FACTURA] Error obteniendo datos:`, error.message);
        throw error;
    }
}

/**
 * Determinar tipo de comprobante según condición IVA (normalizado case/acento-insensible)
 */
function determinarTipoComprobante(condicionIva) {
    const norm = normalizarCondicionIva(condicionIva);
    const tipo = norm.tipo_cbte;
    console.log(`📋 [PRESUPUESTO-FACTURA] Condición IVA "${condicionIva}" → Tipo Cbte: ${tipo} (${LABELS_TIPO_CBTE[tipo] || 'Factura'})`);
    return tipo;
}

/**
 * Determinar código de condición IVA para AFIP (normalizado case/acento-insensible)
 */
function determinarCondicionIvaAfip(condicionIva) {
    const norm = normalizarCondicionIva(condicionIva);
    const codigo = norm.condicion_iva_id;
    console.log(`📋 [PRESUPUESTO-FACTURA] Condición IVA "${condicionIva}" → Código AFIP: ${codigo} (${norm.label})`);
    return codigo;
}

/**
 * Determinar tipo y número de documento
 * Regla de prioridad para Consumidor Final (CondicionIVAReceptorId = 5):
 *   1) Si posee DNI válido (7–8 dígitos), priorizar DocTipo = 96 (incluso si también tiene CUIL/CUIT guardado).
 *   2) Si solo posee CUIT/CUIL de 11 dígitos válido, usar DocTipo = 86 (CUIL) sin pisarlo ni borrarlo.
 *   3) Si no posee documento, usar DocTipo = 99 / DocNro = '0' (permitido por ARCA RG 5700/2025 debajo de $10.000.000).
 * Para RI / Monotributo / Exento / otros: prioridad CUIT (80) > CUIL (86) > DNI (96) > 99.
 */
function determinarDocumento(cliente) {
    console.log(`🔍 [PRESUPUESTO-FACTURA] Determinando documento para cliente:`, {
        cliente_id: cliente.cliente_id,
        nombre: cliente.nombre,
        condicion_iva: cliente.condicion_iva,
        cuit: cliente.cuit,
        dni: cliente.dni
    });

    const condStr = String(cliente.condicion_iva || 'Consumidor Final').toLowerCase();
    const esConsumidorFinal = condStr.includes('consumidor') || condStr.includes('final');

    const cuitLimpio = String(cliente.cuit || '').replace(/\D/g, '');
    const cuilLimpio = String(cliente.cuil || '').replace(/\D/g, '');
    const dniLimpio = String(cliente.dni || '').replace(/\D/g, '');
    const dniValido = /^\d{7,8}$/.test(dniLimpio) && !/^0+$/.test(dniLimpio) ? dniLimpio : '';

    let docTipo = 99;
    let docNro = '0';
    let motivo = 'Cliente sin documento válido';

    if (esConsumidorFinal) {
        // 1. Priorizar DNI (96) cuando exista
        if (dniValido) {
            docTipo = 96;
            docNro = dniValido;
            motivo = 'Consumidor Final: DNI válido priorizado (DocTipo 96)';
        } else if (/^\d{11}$/.test(cuilLimpio)) {
            docTipo = 86;
            docNro = cuilLimpio;
            motivo = 'Consumidor Final: CUIL válido encontrado (DocTipo 86)';
        } else if (/^\d{11}$/.test(cuitLimpio)) {
            docTipo = 86;
            docNro = cuitLimpio;
            motivo = 'Consumidor Final: CUIL/CUIT de 11 dígitos preservado como CUIL (DocTipo 86)';
        } else if (/^\d{7,8}$/.test(cuitLimpio) && !/^0+$/.test(cuitLimpio)) {
            docTipo = 96;
            docNro = cuitLimpio;
            motivo = 'Consumidor Final: DNI en campo cuit (DocTipo 96)';
        } else {
            docTipo = 99;
            docNro = '0';
            motivo = 'Consumidor Final sin documento (DocTipo 99 / DocNro 0)';
        }
    } else {
        // Responsable Inscripto, Monotributo, Exento, etc.: CUIT (80) > CUIL (86) > DNI (96) > 99
        if (/^\d{11}$/.test(cuitLimpio)) {
            docTipo = 80;
            docNro = cuitLimpio;
            motivo = 'CUIT válido encontrado (DocTipo 80)';
        } else if (/^\d{11}$/.test(cuilLimpio)) {
            docTipo = 86;
            docNro = cuilLimpio;
            motivo = 'CUIL válido encontrado (DocTipo 86)';
        } else if (dniValido) {
            docTipo = 96;
            docNro = dniValido;
            motivo = 'DNI válido encontrado (DocTipo 96)';
        } else {
            motivo = 'Cliente sin CUIT/CUIL/DNI válido';
        }
    }

    console.log(`📋 [PRESUPUESTO-FACTURA] Documento determinado: Tipo ${docTipo}, Nro "${docNro}", Motivo: ${motivo}`);

    return { docTipo, docNro };
}

/**
 * Mapear alícuota de IVA usando helper centralizado
 */
function mapearAlicuotaIva(ivaPresupuesto) {
    // Convertir a número
    const ivaNum = parseFloat(ivaPresupuesto) || 0;

    // Usar helper centralizado para obtener código AFIP correcto
    const alicuotaId = porcentajeToCodigoAfip(ivaNum);

    console.log(`📋 [PRESUPUESTO-FACTURA] IVA ${ivaNum}% → Código AFIP: ${alicuotaId}`);

    return alicuotaId;
}

/**
 * Mapear cabecera de factura con todos los campos obligatorios para AFIP
 */
function mapearCabecera(presupuesto, cliente, requiereAfip = true, impTotalEstimado = null) {
    console.log(`📋 [PRESUPUESTO-FACTURA] Mapeando cabecera...`);

    const condicionIva = cliente.condicion_iva || 'Consumidor Final';
    let tipoCbte = determinarTipoComprobante(condicionIva);

    // Si el presupuesto es una Orden de Retiro, mapeamos a Nota de Crédito
    const esRetiro = presupuesto && (presupuesto.tipo_comprobante === 'Orden de Retiro' || presupuesto.estado === 'Orden de Retiro' || presupuesto.estado === 'Administrativa NC');
    if (esRetiro) {
        if (tipoCbte === 1) tipoCbte = 3;      // Factura A -> NC A
        else if (tipoCbte === 6) tipoCbte = 8; // Factura B -> NC B
        else if (tipoCbte === 11) tipoCbte = 13; // Factura C -> NC C
        console.log(`📋 [PRESUPUESTO-FACTURA] Presupuesto es Orden de Retiro. Convertido a Nota de Crédito tipo: ${tipoCbte}`);
    }

    const condicionIvaId = determinarCondicionIvaAfip(condicionIva);
    let { docTipo, docNro } = determinarDocumento(cliente);

    // Si no requiere AFIP, flexibilizar o dar fallbacks seguros
    if (!requiereAfip) {
        if (!docTipo || !docNro || docNro === '0') {
            docTipo = 99; // Consumidor Final
            docNro = '0';
        }
    } else {
        if (!condicionIvaId) {
            throw new Error(`Condición IVA inválida para el cliente`);
        }

        const esConsumidorFinal = condicionIvaId === 5;
        const esComprobanteB = [6, 8, 11, 13].includes(tipoCbte);
        const sinDocumento = !docTipo || docTipo === 99 || !docNro || docNro === '0';

        if (sinDocumento) {
            if (esConsumidorFinal && esComprobanteB) {
                // ARCA RG 5700/2025: Consumidor Final sin identificar (DocTipo = 99, DocNro = '0')
                // permitido mientras el importe total sea menor a TOPE_CF_SIN_IDENTIFICAR ($10.000.000)
                docTipo = 99;
                docNro = '0';
                if (impTotalEstimado !== null && Number(impTotalEstimado) >= TOPE_CF_SIN_IDENTIFICAR) {
                    throw new Error(
                        `Para emitir Factura B a Consumidor Final por un importe igual o superior a $${TOPE_CF_SIN_IDENTIFICAR.toLocaleString('es-AR')} (RG 5700/2025 ARCA), el cliente debe tener DNI o CUIL registrado.`
                    );
                }
            } else {
                throw new Error(`El cliente (${condicionIva}) requiere CUIT/CUIL válido para emitir comprobante oficial ARCA.`);
            }
        }
    }

    // Construir razón social desde nombre y apellido
    let razonSocial = '';
    if (cliente.nombre && cliente.apellido) {
        razonSocial = `${cliente.nombre} ${cliente.apellido}`.trim();
    } else if (cliente.apellido) {
        razonSocial = cliente.apellido.trim();
    } else if (cliente.nombre) {
        razonSocial = cliente.nombre.trim();
    } else if (cliente.otros) {
        razonSocial = cliente.otros.trim();
    } else {
        razonSocial = 'Cliente';
    }

    console.log(`📋 [PRESUPUESTO-FACTURA] Razón social construida: "${razonSocial}"`);

    // Concepto: 1=Productos (default para presupuestos)
    const concepto = 1;

    // Fecha de emisión válida (formato YYYY-MM-DD)
    let fechaEmision = fechaActual();
    if (presupuesto && (presupuesto.tipo_comprobante === 'Orden de Retiro' || presupuesto.estado === 'Orden de Retiro' || presupuesto.estado === 'Administrativa NC') && presupuesto.fecha) {
        const dateObj = new Date(presupuesto.fecha);
        if (!isNaN(dateObj.getTime())) {
            const year = dateObj.getFullYear();
            const month = String(dateObj.getMonth() + 1).padStart(2, '0');
            const day = String(dateObj.getDate()).padStart(2, '0');
            fechaEmision = `${year}-${month}-${day}`;
        }
    }

    // Fechas de servicio: solo si concepto es 2 o 3
    let fchServDesde = null;
    let fchServHasta = null;
    let fchVtoPago = null;

    if (concepto === 2 || concepto === 3) {
        // Si es servicio, calcular fechas válidas
        const hoy = new Date();
        fchServDesde = fechaActual(); // Inicio del mes actual
        fchServHasta = fechaActual(); // Fin del mes actual
        fchVtoPago = fechaActual(); // Mismo día de emisión por defecto

        console.log(`📅 [PRESUPUESTO-FACTURA] Fechas de servicio: ${fchServDesde} al ${fchServHasta}, Vto pago: ${fchVtoPago}`);
    }

    const cabecera = {
        tipo_cbte: tipoCbte,
        pto_vta: PTO_VTA,
        concepto: concepto,
        fecha_emision: fechaEmision,
        cliente_id: parseInt(cliente.cliente_id) || null,
        doc_tipo: docTipo,
        doc_nro: docNro,
        condicion_iva_id: condicionIvaId,
        moneda: 'PES',
        mon_cotiz: 1.0000, // Siempre 1 para pesos
        requiere_afip: requiereAfip,
        presupuesto_id: presupuesto.id,
        estado: 'BORRADOR',
        fch_serv_desde: fchServDesde,
        fch_serv_hasta: fchServHasta,
        fch_vto_pago: fchVtoPago
    };

    console.log(`✅ [PRESUPUESTO-FACTURA] Cabecera mapeada`);
    console.log(`   - Tipo Cbte: ${tipoCbte}, PV: ${PTO_VTA}, Concepto: ${concepto}`);
    console.log(`   - Doc: Tipo ${docTipo}, Nro "${docNro}"`);
    console.log(`   - Moneda: ${cabecera.moneda}, Cotiz: ${cabecera.mon_cotiz}`);

    return cabecera;
}

/**
 * Mapear items de factura con descuento aplicado y cálculo de costo integrado Búnker
 * @param {object} db - Cliente o Pool de PostgreSQL
 * @param {Array} detalles - Detalles del presupuesto
 * @param {number} descuentoFraccional - Descuento como fracción (ej. 0.05 = 5%)
 * @param {number} clienteListaId - Lista de precios del cliente (default 1)
 */
async function mapearItems(db, detalles, descuentoFraccional = 0, clienteListaId = 1) {
    console.log(`📋 [PRESUPUESTO-FACTURA] Mapeando ${detalles.length} items (Lista Precios: ${clienteListaId})...`);
    console.log(`   Descuento a aplicar: ${(descuentoFraccional * 100).toFixed(2)}%`);

    const items = [];
    for (let index = 0; index < detalles.length; index++) {
        const detalle = detalles[index];
        const qty = parseFloat(detalle.cantidad) || 0;
        const pUnit = parseFloat(detalle.valor1) || 0; // valor1 = precio sin IVA
        const ivaFactor = parseFloat(detalle.camp2) || 0; // camp2 = factor IVA (0.210, 0.105, 0.000)

        // Convertir factor a porcentaje para mapeo (0.210 → 21.00)
        const ivaPorcentaje = ivaFactor * 100;
        const alicIvaId = mapearAlicuotaIva(ivaPorcentaje);

        // Calcular base sin descuento
        const baseImponibleSinDescuento = qty * pUnit;

        // Descuento adicional por línea (aditivo al descuento general)
        const descExtra = parseFloat(detalle.descuento_adicional) || 0;
        const descTotalFraccional = Math.min(1, ((descuentoFraccional * 100) + descExtra) / 100);

        // Aplicar descuento total aditivo sobre la base imponible (ANTES del IVA)
        const impNeto = Math.round(baseImponibleSinDescuento * (1 - descTotalFraccional) * 100) / 100;

        // Calcular IVA sobre el neto ya con descuento
        const impIva = calcularIva(impNeto, alicIvaId);

        let descLimpia = detalle.descripcion_articulo || detalle.articulo || 'Sin descripción';
        if (detalle.es_ingrediente) {
            descLimpia = `↳ (Stock Cliente) ${descLimpia}`;
        }
        if (descExtra > 0) {
            descLimpia = `${descLimpia} (Desc. esp. ${descExtra}%)`;
        }

        // Calcular costo integrado unitario real del Búnker
        // Calcular costo integrado unitario real del Búnker con desglose completo
        let costoUnit = 0;
        let cMercaderiaUnit = 0;
        let cManoObraUnit = 0;
        let cInsumosUnit = 0;
        let artIdResuelto = detalle.articulo ? String(detalle.articulo).trim() : null;
        let ivaCompraRealPct = ivaPorcentaje;
        let compraTieneCreditoFiscal = true;

        try {
            const resCosto = await calcularCostoIntegradoArticulo(db, detalle.articulo, clienteListaId);
            costoUnit = resCosto.costo_unitario;
            cMercaderiaUnit = resCosto.c_presentacion;
            cManoObraUnit = resCosto.c_tiempo;
            cInsumosUnit = resCosto.c_insumos;
            if (resCosto.articulo_id) {
                artIdResuelto = String(resCosto.articulo_id).trim();
            }
        } catch (errCosto) {
            console.error(`⚠️ [PRESUPUESTO-FACTURA] Error calculando costo integrado para item ${detalle.articulo}:`, errCosto.message);
            costoUnit = parseFloat(detalle.costo_unitario_base) || 0;
            cMercaderiaUnit = costoUnit;
        }

        if (artIdResuelto) {
            try {
                const resFisc = await db.query(
                    `SELECT porcentaje_iva, alicuota_iva_compra_real, compra_tiene_credito_fiscal
                     FROM public.bunker_articulos
                     WHERE UPPER(TRIM(articulo_id)) = UPPER(TRIM($1))
                     LIMIT 1`,
                    [artIdResuelto]
                );
                if (resFisc.rows[0]) {
                    const rf = resFisc.rows[0];
                    compraTieneCreditoFiscal = rf.compra_tiene_credito_fiscal !== false;
                    ivaCompraRealPct = compraTieneCreditoFiscal
                        ? (rf.alicuota_iva_compra_real !== null && rf.alicuota_iva_compra_real !== undefined
                            ? parseFloat(rf.alicuota_iva_compra_real)
                            : (rf.porcentaje_iva !== null && rf.porcentaje_iva !== undefined ? parseFloat(rf.porcentaje_iva) : ivaPorcentaje))
                        : 0;
                    // Alerta preventiva de descalce entre alícuota histórica del presupuesto y maestro Búnker
                    const ivaMaestro = rf.porcentaje_iva !== null && rf.porcentaje_iva !== undefined ? parseFloat(rf.porcentaje_iva) : null;
                    if (ivaMaestro !== null && Math.abs(ivaMaestro - ivaPorcentaje) >= 0.1) {
                        console.warn(`⚠️ [ALERTA-IVA-MAESTRO] Presupuesto ítem [${artIdResuelto}] trae IVA ${ivaPorcentaje}% distinto al maestro Búnker (${ivaMaestro}%).`);
                    }
                }
            } catch (_) {
                // Tolerante si aún no existen columnas nuevas en alguna BD de transición
            }
        }

        const costoTot = Math.round(qty * costoUnit * 100) / 100;
        const cMercaderiaTot = Math.round(qty * cMercaderiaUnit * 100) / 100;
        const cManoObraTot = Math.round(qty * cManoObraUnit * 100) / 100;
        const cInsumosTot = Math.round(qty * cInsumosUnit * 100) / 100;

        console.log(`   Item ${index + 1}: Base=${baseImponibleSinDescuento.toFixed(2)}, Neto=${impNeto.toFixed(2)}, CostoUnit=$${costoUnit.toFixed(2)} (Merc=$${cMercaderiaUnit.toFixed(2)}, MO=$${cManoObraUnit.toFixed(2)}, Ins=$${cInsumosUnit.toFixed(2)})`);

        items.push({
            descripcion: descLimpia,
            articulo_id: artIdResuelto,
            qty: qty,
            p_unit: pUnit, // Guardamos el precio unitario SIN descuento (el descuento se aplica al total)
            alic_iva_id: alicIvaId,
            imp_neto: impNeto,
            imp_iva: impIva,
            costo_unitario: costoUnit,
            costo_total: costoTot,
            costo_mercaderia_unitario: cMercaderiaUnit,
            costo_mano_obra_unitario: cManoObraUnit,
            costo_insumos_unitario: cInsumosUnit,
            costo_mercaderia_total: cMercaderiaTot,
            costo_mano_obra_total: cManoObraTot,
            costo_insumos_total: cInsumosTot,
            iva_compra_real_pct: ivaCompraRealPct,
            compra_tiene_credito_fiscal: compraTieneCreditoFiscal,
            es_saldo_ingrediente: detalle.es_saldo_ingrediente === true,
            ingrediente_id_saldo: detalle.ingrediente_id_saldo || null,
            kilos_saldo: detalle.kilos_saldo || null,
            orden: index + 1
        });
    }

    console.log(`✅ [PRESUPUESTO-FACTURA] ${items.length} items mapeados con foto de costo integrado y descuento aplicado`);

    return items;
}

/**
 * Mapear items B2C desde nodos_pedidos_items usando el precio final pagado por el comprador
 * y descomponiendo el IVA hacia atrás según bunker_articulos.porcentaje_iva (default 21%).
 */
async function mapearItemsNodoB2C(db, pedidoNodo, itemsNodo = []) {
    console.log(`🛍️ [PRESUPUESTO-FACTURA] Mapeando ${itemsNodo.length} items B2C para pedido ${pedidoNodo.codigo_pedido}...`);
    const listaId = pedidoNodo.nodo_lista_precio_bunker_id ? parseInt(pedidoNodo.nodo_lista_precio_bunker_id, 10) : 1;
    const items = [];
    let sumaFinalItems = 0;

    for (let index = 0; index < itemsNodo.length; index++) {
        const it = itemsNodo[index];
        const qty = parseFloat(it.cantidad) || 0;
        const pFinalUnit = parseFloat(it.precio_unitario_vecino) || 0;
        const subtotalFinal = (it.subtotal_vecino !== null && it.subtotal_vecino !== undefined)
            ? Math.round(parseFloat(it.subtotal_vecino) * 100) / 100
            : Math.round((qty * pFinalUnit) * 100) / 100;

        const porcIva = (it.porcentaje_iva !== null && it.porcentaje_iva !== undefined && !Number.isNaN(Number(it.porcentaje_iva)))
            ? parseFloat(it.porcentaje_iva)
            : 21;
        const alicIvaId = mapearAlicuotaIva(porcIva);
        const { imp_neto, imp_iva, imp_final, p_unit } = descomponerPrecioFinalConIva(subtotalFinal, qty, porcIva);
        sumaFinalItems = Math.round((sumaFinalItems + imp_final) * 100) / 100;

        const descBase = sanitizarSinLamda(it.nombre_vidriera_vecino || it.nombre_publico || it.sku_nodo, 'Producto');

        let costoUnit = 0;
        let cMercaderiaUnit = 0;
        let cManoObraUnit = 0;
        let cInsumosUnit = 0;
        const artIdResuelto = it.sku_nodo ? String(it.sku_nodo).trim() : null;

        if (artIdResuelto) {
            try {
                const resCosto = await calcularCostoIntegradoArticulo(db, artIdResuelto, listaId);
                costoUnit = resCosto.costo_unitario || 0;
                cMercaderiaUnit = resCosto.c_presentacion || 0;
                cManoObraUnit = resCosto.c_tiempo || 0;
                cInsumosUnit = resCosto.c_insumos || 0;
            } catch (_) {
                costoUnit = parseFloat(it.costo_unitario_base) || 0;
                cMercaderiaUnit = costoUnit;
            }
        }

        const costoTot = Math.round(qty * costoUnit * 100) / 100;
        const cMercaderiaTot = Math.round(qty * cMercaderiaUnit * 100) / 100;
        const cManoObraTot = Math.round(qty * cManoObraUnit * 100) / 100;
        const cInsumosTot = Math.round(qty * cInsumosUnit * 100) / 100;

        const compraTieneCreditoFiscal = it.compra_tiene_credito_fiscal !== false;
        const ivaCompraRealPct = compraTieneCreditoFiscal
            ? (it.alicuota_iva_compra_real !== null && it.alicuota_iva_compra_real !== undefined && !Number.isNaN(Number(it.alicuota_iva_compra_real))
                ? parseFloat(it.alicuota_iva_compra_real)
                : porcIva)
            : 0;

        items.push({
            descripcion: descBase,
            articulo_id: artIdResuelto,
            qty,
            p_unit,
            alic_iva_id: alicIvaId,
            imp_neto,
            imp_iva,
            costo_unitario: costoUnit,
            costo_total: costoTot,
            costo_mercaderia_unitario: cMercaderiaUnit,
            costo_mano_obra_unitario: cManoObraUnit,
            costo_insumos_unitario: cInsumosUnit,
            costo_mercaderia_total: cMercaderiaTot,
            costo_mano_obra_total: cManoObraTot,
            costo_insumos_total: cInsumosTot,
            iva_compra_real_pct: ivaCompraRealPct,
            compra_tiene_credito_fiscal: compraTieneCreditoFiscal,
            es_saldo_ingrediente: false,
            ingrediente_id_saldo: null,
            kilos_saldo: null,
            orden: items.length + 1
        });
    }

    // Agregar envío a domicilio si el comprador pagó cargo de envío
    const cargoEnvio = Math.max(
        parseFloat(pedidoNodo.cargo_envio_barrial) || 0,
        parseFloat(pedidoNodo.ep_costo_envio_cliente) || 0
    );
    if (cargoEnvio > 0) {
        const envioSplit = descomponerPrecioFinalConIva(cargoEnvio, 1, 21);
        sumaFinalItems = Math.round((sumaFinalItems + envioSplit.imp_final) * 100) / 100;
        items.push({
            descripcion: 'Envío a domicilio',
            articulo_id: null,
            qty: 1,
            p_unit: envioSplit.p_unit,
            alic_iva_id: mapearAlicuotaIva(21),
            imp_neto: envioSplit.imp_neto,
            imp_iva: envioSplit.imp_iva,
            costo_unitario: parseFloat(pedidoNodo.costo_flete_lamda) || 0,
            costo_total: parseFloat(pedidoNodo.costo_flete_lamda) || 0,
            costo_mercaderia_unitario: 0,
            costo_mano_obra_unitario: 0,
            costo_insumos_unitario: parseFloat(pedidoNodo.costo_flete_lamda) || 0,
            costo_mercaderia_total: 0,
            costo_mano_obra_total: 0,
            costo_insumos_total: parseFloat(pedidoNodo.costo_flete_lamda) || 0,
            es_saldo_ingrediente: false,
            ingrediente_id_saldo: null,
            kilos_saldo: null,
            orden: items.length + 1
        });
    }

    // Cuadre exacto al centavo con total_vecino si existiera diferencia de redondeo/promoción
    const totalVecino = Math.round((parseFloat(pedidoNodo.total_vecino) || 0) * 100) / 100;
    const diff = Math.round((totalVecino - sumaFinalItems) * 100) / 100;
    if (totalVecino > 0 && Math.abs(diff) >= 0.01) {
        const adjSplit = descomponerPrecioFinalConIva(diff, 1, 21);
        items.push({
            descripcion: diff < 0 ? 'Descuento promocional' : 'Ajuste comercial',
            articulo_id: null,
            qty: 1,
            p_unit: adjSplit.p_unit,
            alic_iva_id: mapearAlicuotaIva(21),
            imp_neto: adjSplit.imp_neto,
            imp_iva: adjSplit.imp_iva,
            costo_unitario: 0,
            costo_total: 0,
            costo_mercaderia_unitario: 0,
            costo_mano_obra_unitario: 0,
            costo_insumos_unitario: 0,
            costo_mercaderia_total: 0,
            costo_mano_obra_total: 0,
            costo_insumos_total: 0,
            es_saldo_ingrediente: false,
            ingrediente_id_saldo: null,
            kilos_saldo: null,
            orden: items.length + 1
        });
    }

    return items;
}

/**
 * Calcular totales de la factura congelando la foto contable (unificada con Presupuestos y Artículos Búnker)
 */
function calcularTotales(items, alicuotaIibb = 4.00) {
    console.log(`🧮 [PRESUPUESTO-FACTURA] Calculando totales y foto contable...`);

    const impNeto = items.reduce((sum, item) => sum + item.imp_neto, 0);
    const impIva = items.reduce((sum, item) => sum + item.imp_iva, 0);
    const costoEstimadoTotal = items.reduce((sum, item) => sum + (item.costo_total || 0), 0);
    const costoMercaderiaTotal = items.reduce((sum, item) => sum + (item.costo_mercaderia_total || 0), 0);
    const costoManoObraTotal = items.reduce((sum, item) => sum + (item.costo_mano_obra_total || 0), 0);
    const costoInsumosTotal = items.reduce((sum, item) => sum + (item.costo_insumos_total || 0), 0);
    const impTrib = 0; // Por ahora sin otros tributos
    const impTotal = impNeto + impIva + impTrib;

    const alicIibb = parseFloat(alicuotaIibb) || 4.00;
    const impIibb = Math.round(impTotal * (alicIibb / 100) * 100) / 100;

    // Diferencia de IVA línea por línea: Máx(0, IVA Venta - IVA Compra real según CF y alícuota efectiva)
    const impDifIvaRaw = items.reduce((sum, item) => {
        const ivaVentaItem = parseFloat(item.imp_iva) || 0;
        const costoBultoItem = (parseFloat(item.costo_mercaderia_total) || 0) + (parseFloat(item.costo_insumos_total) || 0);
        const tieneCfItem = item.compra_tiene_credito_fiscal !== false;
        const alicCompraItem = tieneCfItem
            ? (item.iva_compra_real_pct !== undefined && item.iva_compra_real_pct !== null && !Number.isNaN(Number(item.iva_compra_real_pct))
                ? Math.max(0, Number(item.iva_compra_real_pct))
                : 21)
            : 0;
        const ivaCompraItem = costoBultoItem * (alicCompraItem / 100);
        return sum + Math.max(0, ivaVentaItem - ivaCompraItem);
    }, 0);
    const impDifIva = Math.round(impDifIvaRaw * 100) / 100;

    // Ganancia s/IIBB (Neto - Costo Operativo - IIBB)
    const gananciaSinIibbTotal = Math.round((impNeto - costoEstimadoTotal - impIibb) * 100) / 100;
    // Ganancia Real unificada con Presupuestos, Pizarra y Artículos Búnker (descontando Diferencia de IVA)
    const gananciaRealTotal = Math.round((gananciaSinIibbTotal - impDifIva) * 100) / 100;

    console.log(`✅ [PRESUPUESTO-FACTURA] Foto Contable: Neto=${impNeto.toFixed(2)}, IVA=${impIva.toFixed(2)}, Total=${impTotal.toFixed(2)} | Merc=${costoMercaderiaTotal.toFixed(2)}, MO=${costoManoObraTotal.toFixed(2)}, Ins=${costoInsumosTotal.toFixed(2)}, IIBB(${alicIibb}%)=${impIibb.toFixed(2)}, DifIVA=${impDifIva.toFixed(2)}, Ganancia s/IIBB=${gananciaSinIibbTotal.toFixed(2)}, Ganancia Real=${gananciaRealTotal.toFixed(2)}`);

    return {
        imp_neto: impNeto,
        imp_iva: impIva,
        imp_trib: impTrib,
        imp_total: impTotal,
        costo_estimado_total: costoEstimadoTotal,
        costo_mercaderia_total: costoMercaderiaTotal,
        costo_mano_obra_total: costoManoObraTotal,
        costo_insumos_total: costoInsumosTotal,
        alicuota_iibb: alicIibb,
        imp_iibb: impIibb,
        imp_dif_iva: impDifIva,
        ganancia_sin_iibb_total: gananciaSinIibbTotal,
        ganancia_real_total: gananciaRealTotal,
        es_cortesia: false,
        liquidacion_nodo_monto: 0,
        costo_empaque_real: 0
    };
}

/**
 * Calcula la foto contable real de LAMDA para una venta B2C de Nodo:
 * - Factura al comprador (imp_neto/imp_iva/imp_total) conserva siempre el PVP B2C intacto.
 * - Rentabilidad de LAMDA se mide exclusivamente sobre su porción mayorista/fulfillment (Base LAMDA + Empaque LAMDA + Flete LAMDA),
 *   descontando el costo real del empaque ($300 neto) cuando el nodo usa empaque LAMDA.
 * - Si el pedido es cortesía (es_cortesia / CORTESIA_BONIFICADA), el ingreso real para LAMDA es $0 y absorbe -costoEstimadoTotal.
 */
function calcularTotalesNodoB2C(items, pedidoNodo = {}, alicuotaIibb = 4.00) {
    const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    const baseTotales = calcularTotales(items, alicuotaIibb);

    const modEmpaque = String(pedidoNodo.empaque_modalidad || '').toUpperCase();
    let costoEmpaqueReal = 0;
    if (modEmpaque !== 'PROPIO_GESTOR' && modEmpaque !== 'SIN_EMPAQUE') {
        if (Number(pedidoNodo.costo_empaque_neto || 0) > 0) {
            costoEmpaqueReal = r2(pedidoNodo.costo_empaque_neto);
        } else if (Number(pedidoNodo.costo_empaque_lamda || 0) > 0) {
            const ivaEmp = Number(pedidoNodo.iva_empaque || 0);
            costoEmpaqueReal = ivaEmp > 0
                ? r2(Number(pedidoNodo.costo_empaque_lamda) - ivaEmp)
                : r2(Number(pedidoNodo.costo_empaque_lamda) / 1.21);
        }
    }

    const costoMercaderiaTotal = r2(baseTotales.costo_mercaderia_total);
    const costoManoObraTotal = r2(baseTotales.costo_mano_obra_total);
    const costoInsumosTotal = r2(baseTotales.costo_insumos_total + costoEmpaqueReal);
    const costoEstimadoTotal = r2(costoMercaderiaTotal + costoManoObraTotal + costoInsumosTotal);

    const esCortesia = Boolean(pedidoNodo.es_cortesia) ||
        String(pedidoNodo.estado_pago || '').toUpperCase() === 'CORTESIA_BONIFICADA';

    if (esCortesia) {
        return {
            ...baseTotales,
            costo_mercaderia_total: costoMercaderiaTotal,
            costo_mano_obra_total: costoManoObraTotal,
            costo_insumos_total: costoInsumosTotal,
            costo_estimado_total: costoEstimadoTotal,
            imp_iibb: 0,
            imp_dif_iva: 0,
            ganancia_sin_iibb_total: r2(-costoEstimadoTotal),
            ganancia_real_total: r2(-costoEstimadoTotal),
            es_cortesia: true,
            liquidacion_nodo_monto: 0,
            costo_empaque_real: costoEmpaqueReal
        };
    }

    const baseLamda = Number(pedidoNodo.total_base_lamda || 0);
    const empaqueLamda = Number(pedidoNodo.costo_empaque_lamda || (costoEmpaqueReal > 0 ? r2(costoEmpaqueReal * 1.21) : 0));
    const fleteLamda = Number(pedidoNodo.costo_flete_lamda || 0);
    const porcionBrutaLamda = r2(baseLamda + empaqueLamda + fleteLamda);

    // Si por algún dato histórico incompleto total_base_lamda estuviera en 0, fallback al comportamiento estándar
    if (porcionBrutaLamda <= 0) {
        return {
            ...baseTotales,
            costo_insumos_total: costoInsumosTotal,
            costo_estimado_total: costoEstimadoTotal,
            es_cortesia: false,
            liquidacion_nodo_monto: 0,
            costo_empaque_real: costoEmpaqueReal
        };
    }

    const alicIibb = parseFloat(alicuotaIibb) || 4.00;
    const netoLamda = r2(porcionBrutaLamda / 1.21);
    const ivaLamda = r2(porcionBrutaLamda - netoLamda);
    const impIibbLamda = r2(porcionBrutaLamda * (alicIibb / 100));
    const ivaCompraLamda = items.reduce((sum, item) => {
        const costoBultoItem = (parseFloat(item.costo_mercaderia_total) || 0) + (parseFloat(item.costo_insumos_total) || 0);
        const tieneCfItem = item.compra_tiene_credito_fiscal !== false;
        const alicCompraItem = tieneCfItem
            ? (item.iva_compra_real_pct !== undefined && item.iva_compra_real_pct !== null && !Number.isNaN(Number(item.iva_compra_real_pct))
                ? Math.max(0, Number(item.iva_compra_real_pct))
                : 21)
            : 0;
        return sum + (costoBultoItem * (alicCompraItem / 100));
    }, 0) + (costoEmpaqueReal * 0.21);
    const impDifIvaLamda = r2(Math.max(0, ivaLamda - ivaCompraLamda));
    const gananciaSinIibbLamda = r2(netoLamda - costoEstimadoTotal - impIibbLamda);
    const gananciaRealLamda = r2(gananciaSinIibbLamda - impDifIvaLamda);

    const retFiscalPersistida = Number(pedidoNodo.retencion_fiscal_margen || 0);
    const liquidacionNodoMonto = r2(Math.max(0, baseTotales.imp_total - porcionBrutaLamda - retFiscalPersistida));

    console.log(`🛍️ [PRESUPUESTO-FACTURA] Rentabilidad LAMDA Nodo B2C: BrutoLAMDA=${porcionBrutaLamda.toFixed(2)}, Neto=${netoLamda.toFixed(2)}, Costo=${costoEstimadoTotal.toFixed(2)} (Empaque=${costoEmpaqueReal.toFixed(2)}), IIBB=${impIibbLamda.toFixed(2)}, DifIVA=${impDifIvaLamda.toFixed(2)}, GananciaReal=${gananciaRealLamda.toFixed(2)}, LiqNodo=${liquidacionNodoMonto.toFixed(2)}`);

    return {
        ...baseTotales,
        costo_mercaderia_total: costoMercaderiaTotal,
        costo_mano_obra_total: costoManoObraTotal,
        costo_insumos_total: costoInsumosTotal,
        costo_estimado_total: costoEstimadoTotal,
        alicuota_iibb: alicIibb,
        imp_iibb: impIibbLamda,
        imp_dif_iva: impDifIvaLamda,
        ganancia_sin_iibb_total: gananciaSinIibbLamda,
        ganancia_real_total: gananciaRealLamda,
        es_cortesia: false,
        liquidacion_nodo_monto: liquidacionNodoMonto,
        costo_empaque_real: costoEmpaqueReal
    };
}

/**
 * Facturar presupuesto (crear factura lista para CAE o local)
 */
async function facturarPresupuesto(presupuestoId, ptoVta = null, requiereAfip = null) {
    console.log(`🔄 [PRESUPUESTO-FACTURA] Iniciando facturación del presupuesto ${presupuestoId}...`);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        console.log('🔄 [PRESUPUESTO-FACTURA] Transacción iniciada');

        // 1. Obtener datos del presupuesto (y si es venta B2C de Nodo, los snapshots + items del vecino)
        const { presupuesto, cliente, detalles, pedidoNodo, itemsNodo, snapshotsB2C } = await obtenerDatosPresupuesto(presupuestoId);
        const esVentaNodoB2C = Boolean(pedidoNodo);

        // 2. Verificar si ya existe factura activa para este presupuesto (ignorando anuladas y notas de crédito)
        const existeQuery = `
            SELECT id FROM factura_facturas
            WHERE presupuesto_id = $1
              AND estado NOT IN ('ANULADA', 'RECHAZADA')
              AND tipo_cbte NOT IN (3, 8, 13)
              AND id NOT IN (
                  SELECT nc.factura_asociada_id 
                  FROM factura_facturas nc
                  JOIN factura_facturas f_orig ON nc.factura_asociada_id = f_orig.id
                  WHERE nc.factura_asociada_id IS NOT NULL 
                    AND nc.estado = 'APROBADA' 
                    AND nc.tipo_cbte IN (3, 8, 13)
                  GROUP BY nc.factura_asociada_id, f_orig.imp_total
                  HAVING SUM(nc.imp_total) >= (f_orig.imp_total - 0.05)
              )
        `;
        const existeResult = await client.query(existeQuery, [presupuestoId]);

        if (existeResult.rows.length > 0) {
            throw new Error(`Ya existe una factura activa para el presupuesto ${presupuestoId} (ID: ${existeResult.rows[0].id})`);
        }

        // 3. Obtener descuento del presupuesto (fracción decimal; 0 para ventas B2C de Nodo porque subtotal_vecino es final)
        const rawDesc = esVentaNodoB2C ? 0 : (parseFloat(presupuesto.descuento) || 0);
        const descuentoFraccional = esVentaNodoB2C ? 0 : (rawDesc > 1 ? rawDesc / 100 : rawDesc);
        console.log(`💰 [PRESUPUESTO-FACTURA] Descuento del presupuesto: ${(descuentoFraccional * 100).toFixed(2)}%`);

        // 4. Mapear items aplicando el descuento (o B2C al precio final del vecino)
        const clienteListaId = cliente.lista_precios ? parseInt(cliente.lista_precios) : 1;
        const items = esVentaNodoB2C
            ? await mapearItemsNodoB2C(client, pedidoNodo, itemsNodo)
            : await mapearItems(client, detalles, descuentoFraccional, clienteListaId);

        // 5. Calcular totales antes de validar tope normativo CF sin identificar
        const totales = esVentaNodoB2C
            ? calcularTotalesNodoB2C(items, pedidoNodo)
            : calcularTotales(items);

        // 6. Validar totales coherentes
        if (totales.imp_total <= 0) {
            throw new Error('El importe total debe ser mayor a cero');
        }

        if (Math.abs((totales.imp_neto + totales.imp_iva + totales.imp_trib) - totales.imp_total) > 0.01) {
            throw new Error('Los totales no son coherentes (neto + IVA + tributos != total)');
        }

        console.log(`💰 [PRESUPUESTO-FACTURA] Totales validados - Total: $${totales.imp_total.toFixed(2)}`);

        // 7. Mapear cabecera (para ventas B2C de Nodo se usa la identidad del comprador final, nunca la ficha fiscal del Nodo)
        const clienteParaCabecera = (esVentaNodoB2C && snapshotsB2C)
            ? {
                ...cliente,
                condicion_iva: 'Consumidor Final',
                dni: snapshotsB2C.receptor_snapshot_json.doc_tipo === 96 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
                cuit: snapshotsB2C.receptor_snapshot_json.doc_tipo === 80 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
                cuil: ''
            }
            : cliente;
        const cabecera = mapearCabecera(presupuesto, clienteParaCabecera, requiereAfip !== false, totales.imp_total);

        if (ptoVta !== null) {
            cabecera.pto_vta = ptoVta;
        }
        if (requiereAfip !== null) {
            cabecera.requiere_afip = requiereAfip;
        }

        if (esVentaNodoB2C && snapshotsB2C) {
            const rec = snapshotsB2C.receptor_snapshot_json;
            cabecera.tipo_cbte = 6; // Siempre Factura B a Consumidor Final
            cabecera.condicion_iva_id = 5; // Consumidor Final
            cabecera.doc_tipo = rec.doc_tipo;
            cabecera.doc_nro = rec.doc_nro;
            if (cabecera.requiere_afip !== false && cabecera.doc_tipo === 99 && totales.imp_total >= TOPE_CF_SIN_IDENTIFICAR) {
                throw new Error(
                    `Para emitir Factura B a Consumidor Final por un importe igual o superior a $${TOPE_CF_SIN_IDENTIFICAR.toLocaleString('es-AR')} (RG 5700/2025 ARCA), el comprador debe tener DNI registrado.`
                );
            }
        }

        // 8. Trazabilidad Dual: Buscar Factura Asociada si es una Orden de Retiro / Administrativa NC
        let facturaAsociadaId = null;
        const esRetiro = Boolean(presupuesto && (presupuesto.tipo_comprobante === 'Orden de Retiro' || presupuesto.estado === 'Orden de Retiro' || presupuesto.estado === 'Administrativa NC'));
        if (esRetiro && presupuesto.origen_numero_factura) {
            const origVal = presupuesto.origen_numero_factura.trim();
            const origPtoVta = (presupuesto.origen_punto_venta && /^\d+$/.test(String(presupuesto.origen_punto_venta).trim()))
                ? parseInt(String(presupuesto.origen_punto_venta).trim(), 10)
                : null;
            if (/^\d+$/.test(origVal)) {
                const origBudgetOrCbte = parseInt(origVal, 10);
                const origFactRes = await client.query(
                    `SELECT id FROM factura_facturas
                     WHERE estado IN ('APROBADA', 'APROBADA_LOCAL')
                       AND tipo_cbte IN (1, 6, 11)
                       AND (
                           presupuesto_id = $1
                           OR (
                               cbte_nro = $1
                               AND (($2::int IS NOT NULL AND pto_vta = $2) OR ($3::int IS NOT NULL AND cliente_id = $3))
                           )
                       )
                     ORDER BY (presupuesto_id = $1) DESC, id DESC
                     LIMIT 1`,
                    [origBudgetOrCbte, origPtoVta, cabecera.cliente_id || null]
                );
                if (origFactRes.rows.length > 0) {
                    facturaAsociadaId = origFactRes.rows[0].id;
                    console.log(`📋 [PRESUPUESTO-FACTURA] Factura asociada encontrada por ID/Nro (Dual): ${facturaAsociadaId}`);
                }
            } else if (origVal.includes('-')) {
                const parts = origVal.split('-');
                const ptoVta = parseInt(parts[0], 10);
                const cbteNro = parseInt(parts[1], 10);
                if (!isNaN(ptoVta) && !isNaN(cbteNro)) {
                    const origFactRes = await client.query(
                        `SELECT id FROM factura_facturas WHERE pto_vta = $1 AND cbte_nro = $2 AND estado IN ('APROBADA', 'APROBADA_LOCAL') AND tipo_cbte IN (1, 6, 11) ORDER BY id DESC LIMIT 1`,
                        [ptoVta, cbteNro]
                    );
                    if (origFactRes.rows.length > 0) {
                        facturaAsociadaId = origFactRes.rows[0].id;
                        console.log(`📋 [PRESUPUESTO-FACTURA] Factura asociada encontrada por PuntoVta-Numero: ${facturaAsociadaId}`);
                    }
                }
            }
        }

        // 8.5. Insertar factura lista para CAE o aprobación local (siempre BORRADOR sin número todavía)
        // Blindaje Micro-Etapa 4 + Nodos B2C: Si esRetiro o es un pedido de Nodo con stock ya descontado en fulfillment/depósito,
        // nace con stock_descontado = true para no volver a mover inventario físico.
        const stockDescontadoInicial = esRetiro || (esVentaNodoB2C && Boolean(
            pedidoNodo.stock_descontado_fulfillment ||
            pedidoNodo.stock_descontado_deposito ||
            ['Pedido_Listo', 'Asignado_Ruta', 'Entregado'].includes(presupuesto.secuencia)
        ));
        console.log(`📝 [PRESUPUESTO-FACTURA] Creando factura BORRADOR (stock_descontado: ${stockDescontadoInicial}, es_venta_nodo_b2c: ${esVentaNodoB2C})...`);

        const insertFacturaQuery = `
            INSERT INTO factura_facturas (
                tipo_cbte, pto_vta, concepto, fecha_emision,
                cliente_id, doc_tipo, doc_nro, condicion_iva_id,
                moneda, mon_cotiz, imp_neto, imp_iva, imp_trib, imp_total,
                requiere_afip, presupuesto_id, estado,
                fch_serv_desde, fch_serv_hasta, fch_vto_pago,
                descuento, factura_asociada_id, costo_estimado_total,
                alicuota_iibb, imp_iibb, imp_dif_iva, costo_mercaderia_total, costo_mano_obra_total,
                costo_insumos_total, ganancia_sin_iibb_total, ganancia_real_total, foto_capturada,
                stock_descontado,
                pedido_nodo_id, nodo_id, es_venta_nodo_b2c, receptor_snapshot_json, emisor_nodo_snapshot_json,
                es_cortesia, liquidacion_nodo_monto, costo_empaque_real,
                created_at, updated_at
            ) VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9,
                $10, $11, $12, $13, $14, $15,
                $16, $17, $18,
                $19, $20, $21,
                $22, $23,
                $24, $25, $26, $27, $28,
                $29, $30, $31, $32,
                $33,
                $34, $35, $36, $37, $38,
                $39, $40, $41,
                NOW(), NOW()
            ) RETURNING id
        `;

        const facturaResult = await client.query(insertFacturaQuery, [
            cabecera.tipo_cbte,        // $1
            cabecera.pto_vta,          // $2
            cabecera.concepto,         // $3
            cabecera.fecha_emision,    // $4
            cabecera.cliente_id,       // $5
            cabecera.doc_tipo,         // $6
            cabecera.doc_nro,          // $7
            cabecera.condicion_iva_id, // $8
            cabecera.moneda,           // $9
            cabecera.mon_cotiz,        // $10
            totales.imp_neto,          // $11
            totales.imp_iva,           // $12
            totales.imp_trib,          // $13
            totales.imp_total,         // $14
            cabecera.requiere_afip,    // $15
            cabecera.presupuesto_id,   // $16
            cabecera.estado,           // $17
            cabecera.fch_serv_desde,   // $18
            cabecera.fch_serv_hasta,   // $19
            cabecera.fch_vto_pago,     // $20
            descuentoFraccional,       // $21
            facturaAsociadaId,         // $22
            totales.costo_estimado_total, // $23
            totales.alicuota_iibb,     // $24
            totales.imp_iibb,          // $25
            totales.imp_dif_iva,       // $26
            totales.costo_mercaderia_total, // $27
            totales.costo_mano_obra_total,  // $28
            totales.costo_insumos_total,    // $29
            totales.ganancia_sin_iibb_total,// $30
            totales.ganancia_real_total,    // $31
            true,                      // $32 (foto_capturada)
            stockDescontadoInicial,    // $33 (stock_descontado)
            esVentaNodoB2C ? Number(pedidoNodo.id) : null, // $34
            esVentaNodoB2C ? Number(pedidoNodo.nodo_id) : null, // $35
            esVentaNodoB2C,            // $36
            esVentaNodoB2C && snapshotsB2C ? JSON.stringify(snapshotsB2C.receptor_snapshot_json) : null, // $37
            esVentaNodoB2C && snapshotsB2C ? JSON.stringify(snapshotsB2C.emisor_nodo_snapshot_json) : null, // $38
            Boolean(totales.es_cortesia), // $39
            Number(totales.liquidacion_nodo_monto || 0), // $40
            Number(totales.costo_empaque_real || 0) // $41
        ]);

        const facturaId = facturaResult.rows[0].id;
        console.log(`✅ [PRESUPUESTO-FACTURA] Factura BORRADOR creada con ID: ${facturaId}`);
        console.log(`   - Tipo/PV: ${cabecera.tipo_cbte}/${cabecera.pto_vta}`);
        console.log(`   - Total: $${totales.imp_total.toFixed(2)}`);

        // 9. Insertar items
        for (const item of items) {
            const insertItemQuery = `
                INSERT INTO factura_factura_items (
                    factura_id, descripcion, qty, p_unit,
                    alic_iva_id, imp_neto, imp_iva, orden,
                    costo_unitario, costo_total,
                    articulo_id, costo_mercaderia_unitario, costo_mano_obra_unitario, costo_insumos_unitario,
                    costo_mercaderia_total, costo_mano_obra_total, costo_insumos_total,
                    es_saldo_ingrediente, ingrediente_id_saldo, kilos_saldo,
                    created_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                    $11, $12, $13, $14, $15, $16, $17,
                    $18, $19, $20,
                    NOW()
                )
            `;

            await client.query(insertItemQuery, [
                facturaId,
                item.descripcion,
                item.qty,
                item.p_unit,
                item.alic_iva_id,
                item.imp_neto,
                item.imp_iva,
                item.orden,
                item.costo_unitario || 0,
                item.costo_total || 0,
                item.articulo_id || null,
                item.costo_mercaderia_unitario || 0,
                item.costo_mano_obra_unitario || 0,
                item.costo_insumos_unitario || 0,
                item.costo_mercaderia_total || 0,
                item.costo_mano_obra_total || 0,
                item.costo_insumos_total || 0,
                Boolean(item.es_saldo_ingrediente),
                item.ingrediente_id_saldo || null,
                item.kilos_saldo || null
            ]);
        }

        console.log(`✅ [PRESUPUESTO-FACTURA] ${items.length} items insertados`);

        // 10. VINCULAR BIDIRECCIONAL: Actualizar presupuesto con factura_id y estado correspondiente
        console.log(`🔗 [PRESUPUESTO-FACTURA] Actualizando presupuestos.factura_id = ${facturaId}...`);

        let updatePresupuestoQuery = '';
        let queryParams = [];

        // Para cualquier puesto (incluyendo 90), al crear el borrador solo marcamos "Enviado a Facturación"
        // El estado final de entrega del Puesto 90 se aplicará atómicamente al EMITIR la factura.
        updatePresupuestoQuery = `
            UPDATE presupuestos
            SET factura_id = $1, estado = 'Enviado a Facturación'
            WHERE id = $2
        `;
        queryParams = [facturaId, presupuestoId];

        await client.query(updatePresupuestoQuery, queryParams);

        if (esVentaNodoB2C && pedidoNodo) {
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos SET factura_id = $1 WHERE id = $2`,
                [facturaId, pedidoNodo.id]
            );
            console.log(`🛍️ [PRESUPUESTO-FACTURA] Pedido de Nodo #${pedidoNodo.id} (${pedidoNodo.codigo_pedido}) vinculado con factura_id=${facturaId}`);
        }
        console.log(`✅ [PRESUPUESTO-FACTURA] Vinculación bidireccional y actualización de estado completada`);

        await client.query('COMMIT');
        console.log('✅ [PRESUPUESTO-FACTURA] Transacción confirmada');

        return {
            facturaId,
            presupuestoId,
            ptoVta: cabecera.pto_vta,
            tipoCbte: cabecera.tipo_cbte,
            totales,
            itemsCount: items.length
        };

    } catch (error) {
        await client.query('ROLLBACK');
        console.error(`❌ [PRESUPUESTO-FACTURA] Error en facturación:`, error.message);
        console.error(`❌ [PRESUPUESTO-FACTURA] Stack:`, error.stack);
        throw error;
    } finally {
        client.release();
        console.log('🔓 [PRESUPUESTO-FACTURA] Cliente liberado');
    }
}

/**
 * Sincronizar un borrador existente con su presupuesto original
 */
async function sincronizarBorrador(presupuestoId) {
    console.log(`🔄 [PRESUPUESTO-FACTURA] Iniciando sincronización de borrador para presupuesto ${presupuestoId}...`);

    const client = await pool.connect();

    try {
        await client.query('BEGIN');
        console.log('🔄 [PRESUPUESTO-FACTURA] Transacción de sincronización iniciada');

        // 1. Obtener datos actuales del presupuesto (y Nodo B2C si aplica)
        const { presupuesto, cliente, detalles, pedidoNodo, itemsNodo, snapshotsB2C } = await obtenerDatosPresupuesto(presupuestoId);
        const esVentaNodoB2C = Boolean(pedidoNodo);

        // 2. Verificar si existe factura borrador activa para este presupuesto
        const existeQuery = `
            SELECT id, estado, requiere_afip, pto_vta FROM factura_facturas
            WHERE presupuesto_id = $1 AND estado = 'BORRADOR'
            LIMIT 1
        `;
        const existeResult = await client.query(existeQuery, [presupuestoId]);

        if (existeResult.rows.length === 0) {
            throw new Error(`No se encontró ninguna factura para el presupuesto ${presupuestoId}`);
        }

        const factura = existeResult.rows[0];

        if (factura.estado !== 'BORRADOR') {
            throw new Error(`La factura ${factura.id} no está en estado BORRADOR (estado actual: ${factura.estado}). No se puede sincronizar.`);
        }

        const facturaId = factura.id;
        console.log(`✅ [PRESUPUESTO-FACTURA] Factura BORRADOR encontrada: ${facturaId}`);

        // 3. Obtener descuento del presupuesto (0 para B2C de Nodo)
        const rawDesc = esVentaNodoB2C ? 0 : (parseFloat(presupuesto.descuento) || 0);
        const descuentoFraccional = esVentaNodoB2C ? 0 : (rawDesc > 1 ? rawDesc / 100 : rawDesc);
        console.log(`💰 [PRESUPUESTO-FACTURA] Descuento a aplicar en sincronización: ${(descuentoFraccional * 100).toFixed(2)}%`);

        // 4. Mapear nuevos items aplicando el descuento o los items B2C del vecino
        const clienteListaId = cliente.lista_precios ? parseInt(cliente.lista_precios) : 1;
        const items = esVentaNodoB2C
            ? await mapearItemsNodoB2C(client, pedidoNodo, itemsNodo)
            : await mapearItems(client, detalles, descuentoFraccional, clienteListaId);

        // 5. Calcular nuevos totales
        const totales = esVentaNodoB2C
            ? calcularTotalesNodoB2C(items, pedidoNodo)
            : calcularTotales(items);

        // 6. Validar totales coherentes
        if (totales.imp_total <= 0) {
            throw new Error('El importe total debe ser mayor a cero');
        }

        if (Math.abs((totales.imp_neto + totales.imp_iva + totales.imp_trib) - totales.imp_total) > 0.01) {
            throw new Error('Los totales no son coherentes (neto + IVA + tributos != total)');
        }

        console.log(`💰 [PRESUPUESTO-FACTURA] Totales recalculados validados - Total: $${totales.imp_total.toFixed(2)}`);

        // 7. Mapear nueva cabecera preservando requiere_afip y pto_vta originales del borrador
        const requiereAfipBorrador = factura.requiere_afip !== false;
        const clienteParaCabeceraSinc = (esVentaNodoB2C && snapshotsB2C)
            ? {
                ...cliente,
                condicion_iva: 'Consumidor Final',
                dni: snapshotsB2C.receptor_snapshot_json.doc_tipo === 96 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
                cuit: snapshotsB2C.receptor_snapshot_json.doc_tipo === 80 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
                cuil: ''
            }
            : cliente;
        const cabecera = mapearCabecera(presupuesto, clienteParaCabeceraSinc, requiereAfipBorrador, totales.imp_total);
        if (factura.pto_vta) {
            cabecera.pto_vta = factura.pto_vta;
        }
        cabecera.requiere_afip = requiereAfipBorrador;

        if (esVentaNodoB2C && snapshotsB2C) {
            const rec = snapshotsB2C.receptor_snapshot_json;
            cabecera.tipo_cbte = 6;
            cabecera.condicion_iva_id = 5;
            cabecera.doc_tipo = rec.doc_tipo;
            cabecera.doc_nro = rec.doc_nro;
            if (cabecera.requiere_afip !== false && cabecera.doc_tipo === 99 && totales.imp_total >= TOPE_CF_SIN_IDENTIFICAR) {
                throw new Error(
                    `Para emitir Factura B a Consumidor Final por un importe igual o superior a $${TOPE_CF_SIN_IDENTIFICAR.toLocaleString('es-AR')} (RG 5700/2025 ARCA), el comprador debe tener DNI registrado.`
                );
            }
        }

        // 8. Actualizar Factura (Cabecera)
        console.log(`📝 [PRESUPUESTO-FACTURA] Actualizando factura BORRADOR...`);

        const updateFacturaQuery = `
            UPDATE factura_facturas SET 
                tipo_cbte = $1, pto_vta = $2, concepto = $3, fecha_emision = $4,
                cliente_id = $5, doc_tipo = $6, doc_nro = $7, condicion_iva_id = $8,
                imp_neto = $9, imp_iva = $10, imp_trib = $11, imp_total = $12,
                requiere_afip = $13,
                fch_serv_desde = $14, fch_serv_hasta = $15, fch_vto_pago = $16,
                descuento = $17, costo_estimado_total = $18,
                alicuota_iibb = $19, imp_iibb = $20, imp_dif_iva = $21, costo_mercaderia_total = $22,
                costo_mano_obra_total = $23, costo_insumos_total = $24,
                ganancia_sin_iibb_total = $25, ganancia_real_total = $26, foto_capturada = $27,
                pedido_nodo_id = $28, nodo_id = $29, es_venta_nodo_b2c = $30,
                receptor_snapshot_json = $31, emisor_nodo_snapshot_json = $32,
                es_cortesia = $34, liquidacion_nodo_monto = $35, costo_empaque_real = $36,
                updated_at = NOW()
            WHERE id = $33
        `;

        await client.query(updateFacturaQuery, [
            cabecera.tipo_cbte,        // $1
            cabecera.pto_vta,          // $2
            cabecera.concepto,         // $3
            cabecera.fecha_emision,    // $4
            cabecera.cliente_id,       // $5
            cabecera.doc_tipo,         // $6
            cabecera.doc_nro,          // $7
            cabecera.condicion_iva_id, // $8
            totales.imp_neto,          // $9
            totales.imp_iva,           // $10
            totales.imp_trib,          // $11
            totales.imp_total,         // $12
            cabecera.requiere_afip,    // $13
            cabecera.fch_serv_desde,   // $14
            cabecera.fch_serv_hasta,   // $15
            cabecera.fch_vto_pago,     // $16
            descuentoFraccional,       // $17
            totales.costo_estimado_total, // $18
            totales.alicuota_iibb,     // $19
            totales.imp_iibb,          // $20
            totales.imp_dif_iva,       // $21
            totales.costo_mercaderia_total, // $22
            totales.costo_mano_obra_total,  // $23
            totales.costo_insumos_total,    // $24
            totales.ganancia_sin_iibb_total,// $25
            totales.ganancia_real_total,    // $26
            true,                      // $27
            esVentaNodoB2C ? Number(pedidoNodo.id) : null, // $28
            esVentaNodoB2C ? Number(pedidoNodo.nodo_id) : null, // $29
            esVentaNodoB2C,            // $30
            esVentaNodoB2C && snapshotsB2C ? JSON.stringify(snapshotsB2C.receptor_snapshot_json) : null, // $31
            esVentaNodoB2C && snapshotsB2C ? JSON.stringify(snapshotsB2C.emisor_nodo_snapshot_json) : null, // $32
            facturaId,                 // $33
            Boolean(totales.es_cortesia), // $34
            Number(totales.liquidacion_nodo_monto || 0), // $35
            Number(totales.costo_empaque_real || 0) // $36
        ]);

        console.log(`✅ [PRESUPUESTO-FACTURA] Cabecera de borrador actualizada.`);

        // 9. Recrear items (Borrar y volver a insertar)
        console.log(`📝 [PRESUPUESTO-FACTURA] Recreando items del borrador...`);

        await client.query(`DELETE FROM factura_factura_items WHERE factura_id = $1`, [facturaId]);

        for (const item of items) {
            const insertItemQuery = `
                INSERT INTO factura_factura_items (
                    factura_id, descripcion, qty, p_unit,
                    alic_iva_id, imp_neto, imp_iva, orden,
                    costo_unitario, costo_total,
                    articulo_id, costo_mercaderia_unitario, costo_mano_obra_unitario, costo_insumos_unitario,
                    costo_mercaderia_total, costo_mano_obra_total, costo_insumos_total,
                    es_saldo_ingrediente, ingrediente_id_saldo, kilos_saldo,
                    created_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                    $11, $12, $13, $14, $15, $16, $17,
                    $18, $19, $20,
                    NOW()
                )
            `;

            await client.query(insertItemQuery, [
                facturaId,
                item.descripcion,
                item.qty,
                item.p_unit,
                item.alic_iva_id,
                item.imp_neto,
                item.imp_iva,
                item.orden,
                item.costo_unitario || 0,
                item.costo_total || 0,
                item.articulo_id || null,
                item.costo_mercaderia_unitario || 0,
                item.costo_mano_obra_unitario || 0,
                item.costo_insumos_unitario || 0,
                item.costo_mercaderia_total || 0,
                item.costo_mano_obra_total || 0,
                item.costo_insumos_total || 0,
                Boolean(item.es_saldo_ingrediente),
                item.ingrediente_id_saldo || null,
                item.kilos_saldo || null
            ]);
        }

        console.log(`✅ [PRESUPUESTO-FACTURA] ${items.length} items reemplazados`);

        await client.query('COMMIT');
        console.log('✅ [PRESUPUESTO-FACTURA] Sincronización de borrador confirmada');

        return {
            facturaId,
            presupuestoId,
            totales,
            itemsCount: items.length
        };

    } catch (error) {
        await client.query('ROLLBACK');
        console.error(`❌ [PRESUPUESTO-FACTURA] Error en sincronización:`, error.message);
        console.error(`❌ [PRESUPUESTO-FACTURA] Stack:`, error.stack);
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Previsualización fiscal solo lectura (Única Fuente de Verdad para Pizarra, Presupuestos y Logística).
 * Reutiliza la misma resolución unificada de cliente, detección de Nodo B2C, normalización de IVA,
 * validación de documento y tope RG 5700/2025 que `facturarPresupuesto`.
 */
async function evaluarPrevisualizacionFiscalPresupuesto(presupuestoId) {
    const pid = parseInt(presupuestoId, 10);
    if (!Number.isFinite(pid) || pid <= 0) {
        const err = new Error(`ID de presupuesto inválido: ${presupuestoId}`);
        err.statusCode = 400;
        throw err;
    }

    const { presupuesto, cliente, detalles, pedidoNodo, itemsNodo, snapshotsB2C } = await obtenerDatosPresupuesto(pid);
    const esVentaNodoB2C = Boolean(pedidoNodo);

    // Total estimado sin disparar cálculos pesados de costos Búnker
    let totalEstimado = 0;
    if (esVentaNodoB2C) {
        const totalVec = parseFloat(pedidoNodo.total_vecino);
        if (Number.isFinite(totalVec) && totalVec > 0) {
            totalEstimado = Math.round(totalVec * 100) / 100;
        } else {
            const sumaItems = (itemsNodo || []).reduce((acc, it) => {
                const sub = it.subtotal_vecino !== null && it.subtotal_vecino !== undefined
                    ? parseFloat(it.subtotal_vecino)
                    : (parseFloat(it.cantidad) || 0) * (parseFloat(it.precio_unitario_vecino) || 0);
                return acc + (Number.isFinite(sub) ? sub : 0);
            }, 0);
            totalEstimado = Math.round(sumaItems * 100) / 100;
        }
    } else {
        const rawDesc = parseFloat(presupuesto.descuento) || 0;
        const descGeneralPct = rawDesc > 1 ? rawDesc : rawDesc * 100;
        const sumaDetalles = (detalles || []).reduce((acc, d) => {
            const qty = parseFloat(d.cantidad) || 0;
            const ivaFactor = parseFloat(d.camp2) || 0;
            const pFinalUnit = (d.precio1 !== null && d.precio1 !== undefined && !Number.isNaN(Number(d.precio1)))
                ? parseFloat(d.precio1)
                : (parseFloat(d.valor1) || 0) * (1 + ivaFactor);
            const descExtra = parseFloat(d.descuento_adicional) || 0;
            const descTotalFrac = Math.min(1, Math.max(0, (descGeneralPct + descExtra) / 100));
            return acc + (qty * pFinalUnit * (1 - descTotalFrac));
        }, 0);
        totalEstimado = Math.round(sumaDetalles * 100) / 100;
    }

    // Consultar borrador o factura aprobada existente para este presupuesto
    const [borrRes, aprobRes] = await Promise.all([
        pool.query(
            `SELECT id, tipo_cbte, pto_vta, requiere_afip, estado, imp_total
             FROM public.factura_facturas
             WHERE (presupuesto_id = $1 OR ($2::int IS NOT NULL AND id = $2::int))
               AND tipo_cbte NOT IN (3, 8, 13)
               AND estado IN ('BORRADOR', 'RECHAZADA', 'PENDIENTE_FACTURACION')
               AND (cae IS NULL OR cae = '')
             ORDER BY id DESC
             LIMIT 1`,
            [pid, presupuesto.factura_id ? parseInt(presupuesto.factura_id, 10) : null]
        ),
        pool.query(
            `SELECT id, tipo_cbte, pto_vta, cbte_nro, requiere_afip, estado, imp_total, emitida_en
             FROM public.factura_facturas
             WHERE (presupuesto_id = $1 OR ($2::int IS NOT NULL AND id = $2::int))
               AND tipo_cbte NOT IN (3, 8, 13)
               AND ((cae IS NOT NULL AND cae != '') OR estado IN ('APROBADA', 'APROBADA_LOCAL'))
             ORDER BY id DESC
             LIMIT 1`,
            [pid, presupuesto.factura_id ? parseInt(presupuesto.factura_id, 10) : null]
        )
    ]);

    const borrRow = borrRes.rows[0] || null;
    const aprobRow = aprobRes.rows[0] || null;

    const borradorExistente = borrRow ? {
        id: Number(borrRow.id),
        tipo_cbte: Number(borrRow.tipo_cbte),
        tipo_cbte_label: Number(borrRow.pto_vta) === 90
            ? (esVentaNodoB2C ? 'Comprobante de Compra Interno' : 'Presupuesto Aprobado Interno')
            : (LABELS_TIPO_CBTE[Number(borrRow.tipo_cbte)] || 'Factura'),
        pto_vta: Number(borrRow.pto_vta),
        requiere_afip: borrRow.requiere_afip !== false,
        estado: borrRow.estado,
        imp_total: parseFloat(borrRow.imp_total) || totalEstimado
    } : null;

    const facturaAprobadaExistente = aprobRow ? {
        id: Number(aprobRow.id),
        tipo_cbte: Number(aprobRow.tipo_cbte),
        tipo_cbte_label: Number(aprobRow.pto_vta) === 90
            ? (esVentaNodoB2C ? 'Comprobante de Compra Interno' : 'Presupuesto Aprobado Interno')
            : (LABELS_TIPO_CBTE[Number(aprobRow.tipo_cbte)] || 'Factura'),
        pto_vta: Number(aprobRow.pto_vta),
        cbte_nro: aprobRow.cbte_nro ? Number(aprobRow.cbte_nro) : null,
        requiere_afip: aprobRow.requiere_afip !== false,
        estado: aprobRow.estado,
        imp_total: parseFloat(aprobRow.imp_total) || totalEstimado,
        emitida_en: aprobRow.emitida_en
    } : null;

    const clienteParaCabecera = (esVentaNodoB2C && snapshotsB2C)
        ? {
            ...cliente,
            condicion_iva: 'Consumidor Final',
            dni: snapshotsB2C.receptor_snapshot_json.doc_tipo === 96 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
            cuit: snapshotsB2C.receptor_snapshot_json.doc_tipo === 80 ? snapshotsB2C.receptor_snapshot_json.doc_nro : '',
            cuil: ''
        }
        : cliente;

    const cabecera = mapearCabecera(presupuesto, clienteParaCabecera, false, totalEstimado);

    if (esVentaNodoB2C && snapshotsB2C) {
        const rec = snapshotsB2C.receptor_snapshot_json;
        cabecera.tipo_cbte = 6;
        cabecera.condicion_iva_id = 5;
        cabecera.doc_tipo = rec.doc_tipo;
        cabecera.doc_nro = rec.doc_nro;
    }

    const condNorm = normalizarCondicionIva(clienteParaCabecera.condicion_iva);
    const tipoCbte = Number(cabecera.tipo_cbte);
    const tipoCbteLabel = LABELS_TIPO_CBTE[tipoCbte] || 'Factura B';
    const docTipo = Number(cabecera.doc_tipo) || 99;
    const docNro = String(cabecera.doc_nro || '0');
    const docLabel = LABELS_DOC_TIPO[docTipo] || 'Documento';
    const docNroFormateado = formatearDocumentoFiscal(docTipo, docNro);

    const esConsumidorFinal = Number(cabecera.condicion_iva_id) === 5;
    const esComprobanteB = [6, 8, 11, 13].includes(tipoCbte);
    const sinDocumento = !docTipo || docTipo === 99 || !docNro || docNro === '0';

    let habilitadoArca = true;
    let motivoBloqueoArca = null;
    let puedeCfSinDoc = false;
    let superaTopeCfSinDoc = false;

    if (sinDocumento) {
        if (esConsumidorFinal && esComprobanteB) {
            if (totalEstimado >= TOPE_CF_SIN_IDENTIFICAR) {
                habilitadoArca = false;
                superaTopeCfSinDoc = true;
                motivoBloqueoArca = `Para emitir ${tipoCbteLabel} a Consumidor Final por un importe igual o superior a $${TOPE_CF_SIN_IDENTIFICAR.toLocaleString('es-AR')} (RG 5700/2025 ARCA), el cliente debe tener DNI o CUIL registrado.`;
            } else {
                habilitadoArca = true;
                puedeCfSinDoc = true;
            }
        } else {
            habilitadoArca = false;
            motivoBloqueoArca = `El cliente (${condNorm.label}) requiere CUIT/CUIL válido para emitir ${tipoCbteLabel} oficial en ARCA.`;
        }
    }

    const prefRaw = esVentaNodoB2C ? 'PREGUNTAR' : String(cliente.preferencia_facturacion || 'PREGUNTAR').trim().toUpperCase();
    const preferenciaFacturacion = ['ARCA', 'INTERNO', 'PREGUNTAR'].includes(prefRaw) ? prefRaw : 'PREGUNTAR';

    let carrilSugerido = 'oficial';
    if (!habilitadoArca) {
        carrilSugerido = 'interno';
    } else if (esVentaNodoB2C) {
        carrilSugerido = 'oficial';
    } else if (preferenciaFacturacion === 'INTERNO') {
        carrilSugerido = 'interno';
    } else {
        carrilSugerido = 'oficial';
    }

    const razonSocialReceptor = esVentaNodoB2C && snapshotsB2C
        ? (snapshotsB2C.receptor_snapshot_json.nombre || 'Consumidor Final')
        : ([cliente.nombre, cliente.apellido].filter(Boolean).join(' ').trim() || cliente.otros || 'Cliente');

    return {
        presupuesto_id: pid,
        es_venta_nodo_b2c: esVentaNodoB2C,
        tipo_cbte: tipoCbte,
        tipo_cbte_label: tipoCbteLabel,
        pto_vta_oficial: Number(PTO_VTA) || 32,
        pto_vta_interno: 90,
        condicion_iva_id: Number(cabecera.condicion_iva_id),
        doc_tipo: docTipo,
        doc_label: docLabel,
        doc_nro: docNro,
        doc_nro_formateado: docNroFormateado,
        total_estimado: totalEstimado,
        tope_cf_sin_identificar: Number(TOPE_CF_SIN_IDENTIFICAR) || 10000000,
        habilitado_arca: habilitadoArca,
        motivo_bloqueo_arca: motivoBloqueoArca,
        puede_cf_sin_doc: puedeCfSinDoc,
        supera_tope_cf_sin_doc: superaTopeCfSinDoc,
        preferencia_facturacion: preferenciaFacturacion,
        carril_sugerido: carrilSugerido,
        receptor: {
            cliente_id: cliente.cliente_id ?? null,
            bunker_cliente_id: cliente.bunker_cliente_id ?? null,
            codigo_bunker_cliente: cliente.codigo_bunker_cliente ?? null,
            razon_social: razonSocialReceptor,
            condicion_iva: condNorm.label,
            condicion_iva_raw: String(clienteParaCabecera.condicion_iva || '').trim() || condNorm.label,
            cuit: String(clienteParaCabecera.cuit || '').trim(),
            dni: String(clienteParaCabecera.dni || '').trim()
        },
        borrador_existente: borradorExistente,
        factura_aprobada_existente: facturaAprobadaExistente
    };
}

console.log('✅ [PRESUPUESTO-FACTURA] Servicio de conversión cargado');

module.exports = {
    facturarPresupuesto,
    sincronizarBorrador,
    evaluarPrevisualizacionFiscalPresupuesto,
    obtenerDatosPresupuesto,
    mapearCabecera,
    mapearItems,
    calcularTotales,
    calcularTotalesNodoB2C,
    normalizarCondicionIva,
    determinarTipoComprobante,
    determinarCondicionIvaAfip,
    determinarDocumento
};
