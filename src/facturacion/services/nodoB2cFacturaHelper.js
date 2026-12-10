/**
 * Helper de Facturación B2C Marca Blanca para Pedidos de Nodos (NL-*)
 * Centraliza la resolución de receptor final, datos de emisor del Nodo sin mención a LAMDA,
 * descomposición de IVA hacia atrás desde precio final al consumidor y logos PNG.
 */

const fs = require('fs');
const path = require('path');

const NODOS_IMG_BASE = path.join(__dirname, '..', '..', 'produccion', 'img', 'nodos');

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

function resolverLogoNodoParaFactura(slug) {
    if (!slug) return { path: null, dataUrl: null };
    const cleanSlug = String(slug).trim().toLowerCase().replace(/[^a-z0-9-_]/g, '');
    if (!cleanSlug) return { path: null, dataUrl: null };

    const dir = path.join(NODOS_IMG_BASE, cleanSlug);
    if (!fs.existsSync(dir)) return { path: null, dataUrl: null };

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
                    dataUrl: `data:image/png;base64,${buf.toString('base64')}`
                };
            } catch (_) {
                // Continuar al siguiente candidato
            }
        }
    }
    return { path: null, dataUrl: null };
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
    const nombreMarca = sanitizarSinLamda(pedidoNodo.nodo_nombre_marca, 'Tienda');
    const aliasSanitizado = sanitizarAliasBancario(pedidoNodo.nodo_alias_bancario);
    const estadoPagoUpper = String(pedidoNodo.estado_pago || '').trim().toUpperCase();
    const estaPagado = Boolean(
        pedidoNodo.fecha_conciliacion_pago ||
        pedidoNodo.validacion_pago_manual_json ||
        ['PAGADO', 'APROBADO', 'ACREDITADO', 'CONFIRMADO', 'CONCILIADO'].includes(estadoPagoUpper)
    );

    const emisor_nodo_snapshot_json = {
        nodo_id: Number(pedidoNodo.nodo_id),
        slug: pedidoNodo.nodo_slug || '',
        codigo_nodo: pedidoNodo.nodo_codigo || '',
        nombre_marca: nombreMarca,
        subtitulo_marca: sanitizarSinLamda(pedidoNodo.nodo_subtitulo_marca || '', ''),
        color_primario: pedidoNodo.nodo_color_primario || '#4f46e5',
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
    resolverLogoNodoParaFactura,
    formatearTelefonoPublicoNodo,
    construirDireccionReceptorNodo,
    construirSnapshotsNodoB2C,
    descomponerPrecioFinalConIva
};
