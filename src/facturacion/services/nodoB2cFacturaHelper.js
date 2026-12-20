/**
 * Helper de Facturación B2C Marca Blanca para Pedidos de Nodos (NL-*)
 * Centraliza la resolución de receptor final, datos de emisor del Nodo sin mención a LAMDA,
 * descomposición de IVA hacia atrás desde precio final al consumidor y logos PNG.
 */

const fs = require('fs');
const path = require('path');

const PRODUCCION_BASE = path.join(__dirname, '..', '..', 'produccion');
const NODOS_IMG_BASE = path.join(PRODUCCION_BASE, 'img', 'nodos');

function sanitizarSinLamda(valor, fallback = '') {
    if (valor === null || valor === undefined) return fallback;
    const str = String(valor).trim();
    if (!str) return fallback;
    if (/lamda/i.test(str)) {
        const cleaned = str.replace(/lamda(\.ser\.martin)?/gi, '').replace(/\s{2,}/g, ' ').trim();
        return cleaned || fallback;
    }
    return str;
}

function sanitizarAliasBancario(alias) {
    if (!alias) return null;
    const str = String(alias).trim();
    if (!str || /lamda/i.test(str)) return null;
    return str;
}

function limpiarHexColorNodo(valor, fallback = '#4f46e5') {
    const s = String(valor || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s;
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
        return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
    }
    return fallback;
}

function _mimePorExtension(filePath) {
    const ext = path.extname(String(filePath || '')).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    return 'image/png';
}

function resolverLogoNodoParaFactura(slug, opciones = {}) {
    const opts = (opciones && typeof opciones === 'object') ? opciones : {};
    const tv = (opts.tema_visual && typeof opts.tema_visual === 'object') ? opts.tema_visual : {};
    const incluyeTexto = Boolean(tv.logo_incluye_texto || opts.logo_incluye_texto);
    const logos = (tv.logos && typeof tv.logos === 'object') ? tv.logos : {};

    // 1. Buscar primero en tema_visual.logos (solo formatos raster PNG/JPG compatibles con PDFKit)
    const candidatosTv = [
        logos.horizontal_png,
        logos.horizontal,
        logos.principal_png,
        logos.principal,
        logos.vertical_png,
        logos.vertical,
        logos.isotipo_png,
        logos.isotipo
    ].filter(Boolean);

    const baseProdResolved = path.resolve(PRODUCCION_BASE);
    for (const rel of candidatosTv) {
        const cleanRel = String(rel).split('?')[0].replace(/^\/+/, '');
        const ext = path.extname(cleanRel).toLowerCase();
        if (!['.png', '.jpg', '.jpeg'].includes(ext)) continue;
        const absPath = path.resolve(PRODUCCION_BASE, cleanRel);
        if (!absPath.startsWith(baseProdResolved)) continue;
        if (fs.existsSync(absPath)) {
            try {
                const buf = fs.readFileSync(absPath);
                return {
                    path: absPath,
                    buffer: buf,
                    dataUrl: `data:${_mimePorExtension(absPath)};base64,${buf.toString('base64')}`,
                    incluyeTexto
                };
            } catch (_) {
                // Continuar al siguiente candidato
            }
        }
    }

    // 2. Fallback por directorio convencional img/nodos/<slug>/
    if (slug) {
        const cleanSlug = String(slug).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
        if (cleanSlug) {
            const dir = path.join(NODOS_IMG_BASE, cleanSlug);
            if (fs.existsSync(dir)) {
                const candidates = [
                    'logo-horizontal.png',
                    `${cleanSlug}-horizontal.png`,
                    'logo-principal.png',
                    `${cleanSlug}-vertical.png`,
                    'isotipo.png',
                    `${cleanSlug}-isotipo.png`
                ];

                for (const fileName of candidates) {
                    const fullPath = path.join(dir, fileName);
                    if (fs.existsSync(fullPath)) {
                        try {
                            const buf = fs.readFileSync(fullPath);
                            return {
                                path: fullPath,
                                buffer: buf,
                                dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
                                incluyeTexto
                            };
                        } catch (_) {
                            // Continuar al siguiente candidato
                        }
                    }
                }
            }
        }
    }

    // 3. Fallback a logo_original_base64 almacenado en nodos_maestro
    const b64Raw = opts.logo_original_base64 ? String(opts.logo_original_base64).trim() : '';
    if (b64Raw && b64Raw.startsWith('data:image/')) {
        const m = b64Raw.match(/^data:(image\/(?:png|jpeg|jpg));base64,(.+)$/i);
        if (m) {
            try {
                const buf = Buffer.from(m[2], 'base64');
                const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
                return {
                    path: null,
                    buffer: buf,
                    dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
                    incluyeTexto
                };
            } catch (_) {
                // Sin imagen utilizable
            }
        }
    }

    return { path: null, buffer: null, dataUrl: null, incluyeTexto: false };
}

function formatearTelefonoPublicoNodo(pedidoNodo) {
    const cfg = (pedidoNodo && typeof pedidoNodo.nodo_config_perfil_publico === 'object' && pedidoNodo.nodo_config_perfil_publico)
        ? pedidoNodo.nodo_config_perfil_publico
        : {};

    if (cfg.mostrar_whatsapp_tienda === false && !pedidoNodo.nodo_gestor_telefono) {
        return '';
    }

    const raw = (
        (cfg.whatsapp_tienda_display && String(cfg.whatsapp_tienda_display).trim()) ||
        (cfg.whatsapp_activo_numero && String(cfg.whatsapp_activo_numero).trim()) ||
        (cfg.whatsapp_tienda && String(cfg.whatsapp_tienda).trim()) ||
        (pedidoNodo.nodo_gestor_telefono && String(pedidoNodo.nodo_gestor_telefono).trim()) ||
        ''
    );
    if (!raw) return '';

    const digits = raw.replace(/\D/g, '');
    if (!raw.includes(' ') && !raw.includes('-') && digits.startsWith('549') && digits.length >= 12) {
        const local = digits.slice(3);
        if (local.length === 10) {
            return `+54 9 ${local.slice(0, 3)} ${local.slice(3, 6)}-${local.slice(6)}`;
        }
    }
    return sanitizarSinLamda(raw, '');
}

function construirDireccionReceptorNodo(pedidoNodo) {
    if (pedidoNodo.modalidad_entrega === 'RETIRO_NODO') {
        return 'Retiro en punto de entrega';
    }
    const baseDir = pedidoNodo.direccion_entrega && String(pedidoNodo.direccion_entrega).trim();
    const calleAltura = [pedidoNodo.domicilio_calle || pedidoNodo.ep_calle, pedidoNodo.domicilio_altura || pedidoNodo.ep_altura]
        .filter(Boolean)
        .join(' ')
        .trim();
    const pisoDepto = (pedidoNodo.domicilio_piso_depto || pedidoNodo.ep_piso_depto || '').trim();
    const localidad = (pedidoNodo.ep_localidad_nombre || '').trim();
    const provincia = (pedidoNodo.ep_provincia_nombre || '').trim();

    let dir = baseDir || calleAltura || 'Domicilio de entrega';
    if (pisoDepto && !dir.toLowerCase().includes(pisoDepto.toLowerCase())) {
        dir = `${dir} (${pisoDepto})`;
    }
    if (localidad && !dir.toLowerCase().includes(localidad.toLowerCase())) {
        dir = `${dir} · ${localidad}`;
    }
    if (provincia && !dir.toLowerCase().includes(provincia.toLowerCase())) {
        dir = `${dir}, ${provincia}`;
    }
    return sanitizarSinLamda(dir, 'Domicilio de entrega');
}

function determinarDocumentoReceptorB2C(dniRaw) {
    const digits = String(dniRaw || '').replace(/\D/g, '');
    if (digits.length === 11) {
        return { doc_tipo: 80, doc_nro: digits };
    }
    if (digits.length >= 7 && digits.length <= 8) {
        return { doc_tipo: 96, doc_nro: digits };
    }
    return { doc_tipo: 99, doc_nro: '0' };
}

function construirSnapshotsNodoB2C(pedidoNodo) {
    const dniRaw = pedidoNodo.destinatario_dni || pedidoNodo.ep_destinatario_dni || '';
    const { doc_tipo, doc_nro } = determinarDocumentoReceptorB2C(dniRaw);

    const nombreReceptor = sanitizarSinLamda(pedidoNodo.vecino_nombre, 'Consumidor Final');
    const direccionReceptor = construirDireccionReceptorNodo(pedidoNodo);
    const emailReceptor = sanitizarSinLamda(pedidoNodo.vecino_email || pedidoNodo.ep_email_contacto || '', '');
    const telefonoReceptor = sanitizarSinLamda(pedidoNodo.vecino_telefono || '', '');
    const franjaHoraria = sanitizarSinLamda(pedidoNodo.franja_horaria_cliente || pedidoNodo.ventana_horaria_label || '', '');
    const fechaEntregaLabel = sanitizarSinLamda(pedidoNodo.fecha_entrega_label || '', '');

    const receptor_snapshot_json = {
        nombre: nombreReceptor,
        dni: doc_nro !== '0' ? doc_nro : '',
        doc_tipo,
        doc_nro,
        condicion_iva: 'Consumidor Final',
        condicion_iva_id: 5,
        direccion: direccionReceptor,
        telefono: telefonoReceptor,
        email: emailReceptor,
        franja_horaria: franjaHoraria,
        fecha_entrega_label: fechaEntregaLabel,
        codigo_pedido: pedidoNodo.codigo_pedido || '',
        modalidad_entrega: pedidoNodo.modalidad_entrega || 'ENVIO_LOCAL_PROGRAMADO'
    };

    const cfg = (pedidoNodo && typeof pedidoNodo.nodo_config_perfil_publico === 'object' && pedidoNodo.nodo_config_perfil_publico)
        ? pedidoNodo.nodo_config_perfil_publico
        : {};
    const tv = (pedidoNodo && typeof pedidoNodo.nodo_tema_visual === 'object' && pedidoNodo.nodo_tema_visual)
        ? pedidoNodo.nodo_tema_visual
        : {};
    const pal = (tv.paleta && typeof tv.paleta === 'object') ? tv.paleta : {};
    const nombreMarca = sanitizarSinLamda(pedidoNodo.nodo_nombre_marca, 'Tienda');
    const aliasSanitizado = sanitizarAliasBancario(pedidoNodo.nodo_alias_bancario);
    const estadoPagoUpper = String(pedidoNodo.estado_pago || '').trim().toUpperCase();
    const estaPagado = Boolean(
        pedidoNodo.impactado_cta_cte_pago ||
        pedidoNodo.fecha_conciliacion_pago ||
        pedidoNodo.validacion_pago_manual_json ||
        [
            'PAGADO',
            'APROBADO',
            'ACREDITADO',
            'CONFIRMADO',
            'CONCILIADO',
            'CONCILIADO_BANCO_LAMDA',
            'COBRADO_EFECTIVO_GESTOR',
            'CORTESIA_BONIFICADA'
        ].includes(estadoPagoUpper)
    );
    const colorPrimario = limpiarHexColorNodo(pal.primario || pedidoNodo.nodo_color_primario, '#4f46e5');
    const paleta = {
        primario: colorPrimario,
        fondo: limpiarHexColorNodo(pal.fondo, '#FBF8F3'),
        texto: limpiarHexColorNodo(pal.texto, '#1E293B'),
        acento: limpiarHexColorNodo(pal.terracota || pal.acento || pal.secundario || pedidoNodo.nodo_color_primario, colorPrimario)
    };

    const emisor_nodo_snapshot_json = {
        nodo_id: Number(pedidoNodo.nodo_id),
        slug: pedidoNodo.nodo_slug || '',
        codigo_nodo: pedidoNodo.nodo_codigo || '',
        nombre_marca: nombreMarca,
        subtitulo_marca: sanitizarSinLamda(pedidoNodo.nodo_subtitulo_marca || '', ''),
        bajada_marca: sanitizarSinLamda(pedidoNodo.nodo_bajada_marca || pedidoNodo.nodo_subtitulo_marca || '', ''),
        color_primario: colorPrimario,
        logo_incluye_texto: Boolean(tv.logo_incluye_texto),
        paleta,
        instagram_usuario: (cfg.mostrar_instagram_tienda !== false && cfg.instagram_usuario)
            ? sanitizarSinLamda(String(cfg.instagram_usuario).replace(/^@+/, ''), '')
            : '',
        direccion_retiro: sanitizarSinLamda(pedidoNodo.nodo_direccion_retiro || '', ''),
        tracking_token: pedidoNodo.tracking_token || null,
        gestor_nombre: sanitizarSinLamda(cfg.nombre_contacto_tienda || pedidoNodo.nodo_gestor_nombre || nombreMarca, nombreMarca),
        gestor_telefono: formatearTelefonoPublicoNodo(pedidoNodo),
        gestor_email: (cfg.mostrar_email_tienda && cfg.email_tienda) ? sanitizarSinLamda(cfg.email_tienda, '') : '',
        alias_bancario: aliasSanitizado,
        cbu: aliasSanitizado && pedidoNodo.nodo_cbu_display ? String(pedidoNodo.nodo_cbu_display).trim() : null,
        titular_cuenta: aliasSanitizado && pedidoNodo.nodo_titular_display ? sanitizarSinLamda(pedidoNodo.nodo_titular_display, null) : null,
        banco: aliasSanitizado && pedidoNodo.nodo_banco_display ? sanitizarSinLamda(pedidoNodo.nodo_banco_display, null) : null,
        esta_pagado: estaPagado,
        estado_pago: pedidoNodo.estado_pago || 'PENDIENTE',
        medio_pago: pedidoNodo.medio_pago || 'TRANSFERENCIA',
        codigo_pedido: pedidoNodo.codigo_pedido || ''
    };

    return {
        receptor_snapshot_json,
        emisor_nodo_snapshot_json
    };
}

/**
 * Construye el texto y nombre de archivo Marca Blanca para despachar comprobantes B2C (Ticket 80 mm).
 */
function construirTextoDespachoMarcaBlanca(factura = {}, opciones = {}) {
    const emisor = (factura.emisor_nodo_snapshot_json && typeof factura.emisor_nodo_snapshot_json === 'object')
        ? factura.emisor_nodo_snapshot_json
        : {};
    const receptor = (factura.receptor_snapshot_json && typeof factura.receptor_snapshot_json === 'object')
        ? factura.receptor_snapshot_json
        : {};
    const marca = sanitizarSinLamda(emisor.nombre_marca || factura.nodo_nombre_marca || 'Tienda', 'Tienda');
    const cliente = sanitizarSinLamda(receptor.nombre || factura.razon_social || 'Cliente', 'Cliente');
    const codPedido = sanitizarSinLamda(receptor.codigo_pedido || emisor.codigo_pedido || '', '');
    const ptoVtaPad = String(factura.pto_vta || '0').padStart(4, '0');
    const cbtePad = String(factura.cbte_nro || factura.nro_interno || factura.id || '0').padStart(8, '0');
    const nroComp = opciones.nroComp || `${ptoVtaPad}-${cbtePad}`;
    const esInterno = Number(factura.pto_vta) === 90 || factura.requiere_afip === false;
    const esNC = [3, 8, 13].includes(parseInt(factura.tipo_cbte || 0, 10));
    const tipoLabel = opciones.tipoComp || (esInterno
        ? (esNC ? 'Nota de Crédito' : 'Comprobante de Compra')
        : (esNC ? 'Nota de Crédito B' : 'Factura B'));
    const refPedido = codPedido ? ` de tu pedido #${codPedido}` : '';
    const mensaje = `Hola ${cliente}, te enviamos el ${tipoLabel} Nº ${nroComp}${refPedido} en ${marca}.\n¡Muchas gracias por tu compra!`;
    const marcaSafe = marca
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'Tienda';
    const refSafe = (codPedido || nroComp).replace(/[^a-zA-Z0-9_-]+/g, '-');
    const filename = `Ticket_${marcaSafe}_${refSafe}.pdf`;
    return {
        marca,
        cliente,
        codPedido,
        nroComp,
        tipoLabel,
        esInterno,
        mensaje: sanitizarSinLamda(mensaje, 'Adjuntamos tu comprobante de compra.'),
        filename: sanitizarSinLamda(filename, `Ticket_${refSafe}.pdf`)
    };
}

/**
 * Descompone un subtotal final al consumidor (con IVA incluido) en neto + IVA exacto al centavo.
 */
function descomponerPrecioFinalConIva(subtotalFinal, qty, porcentajeIva = 21) {
    const finalRedondeado = Math.round((parseFloat(subtotalFinal) || 0) * 100) / 100;
    const cantidad = parseFloat(qty) || 1;
    const alic = porcentajeIva !== null && porcentajeIva !== undefined && !Number.isNaN(Number(porcentajeIva))
        ? Number(porcentajeIva)
        : 21;
    const divisor = 1 + (alic / 100);
    const impNeto = Math.round((finalRedondeado / divisor) * 100) / 100;
    const impIva = Math.round((finalRedondeado - impNeto) * 100) / 100;
    const pUnitNeto = cantidad > 0 ? Math.round((impNeto / cantidad) * 10000) / 10000 : impNeto;
    return {
        porcentaje_iva: alic,
        imp_neto: impNeto,
        imp_iva: impIva,
        imp_final: finalRedondeado,
        p_unit: pUnitNeto
    };
}

module.exports = {
    sanitizarSinLamda,
    sanitizarAliasBancario,
    limpiarHexColorNodo,
    resolverLogoNodoParaFactura,
    formatearTelefonoPublicoNodo,
    construirDireccionReceptorNodo,
    construirSnapshotsNodoB2C,
    construirTextoDespachoMarcaBlanca,
    descomponerPrecioFinalConIva
};
