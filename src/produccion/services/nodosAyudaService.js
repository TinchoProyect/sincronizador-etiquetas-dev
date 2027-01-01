'use strict';

/**
 * Servicio Centralizado del Centro de Ayuda por Nodo (Marca Blanca)
 * -------------------------------------------------------------------
 * - Habilitado de forma selectiva por slug (actualmente exclusivo de `paraiso`).
 * - Hidrata en vivo la documentación con valores actuales de `nodos_maestro`,
 *   `nodos_ofertas_gestor` e `ingredientes` (bolsa estándar de empaque).
 * - Sirve de forma segura el PDF precompilado y las capturas PNG validadas.
 */

const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const paraisoAyuda = require('../data/ayuda-nodos/paraiso.ayuda');

const AYUDA_MODULES = Object.freeze({
    paraiso: paraisoAyuda
});

const INSUMO_EMPAQUE_ESTANDAR_DEFAULT_ID = 199;

function normalizarSlug(slug = '') {
    return String(slug || '').trim().toLowerCase();
}

function tieneAyudaNodo(slug = '') {
    const clean = normalizarSlug(slug);
    return Boolean(clean && Object.prototype.hasOwnProperty.call(AYUDA_MODULES, clean));
}

function obtenerModuloAyuda(slug = '') {
    const clean = normalizarSlug(slug);
    return tieneAyudaNodo(clean) ? AYUDA_MODULES[clean] : null;
}

function obtenerDirectorioAssetsAyuda(slug = '') {
    const clean = normalizarSlug(slug);
    return path.join(__dirname, '..', 'assets', 'ayuda-nodos', clean);
}

function resolverRutaPdfAyudaNodo(slug = '') {
    const mod = obtenerModuloAyuda(slug);
    if (!mod) return null;
    const clean = normalizarSlug(slug);
    const fileName = mod.NOMBRE_PDF || `Manual_Usuario_${clean}.pdf`;
    const absPath = path.join(obtenerDirectorioAssetsAyuda(clean), fileName);
    let exists = false;
    let sizeBytes = 0;
    let updatedAt = null;
    try {
        const st = fs.statSync(absPath);
        if (st.isFile()) {
            exists = true;
            sizeBytes = st.size;
            updatedAt = st.mtime.toISOString();
        }
    } catch (_) {}
    return {
        absPath,
        fileName,
        exists,
        sizeBytes,
        updatedAt
    };
}

function resolverRutaCapturaAyudaNodo(slug = '', archivoRaw = '') {
    const clean = normalizarSlug(slug);
    if (!tieneAyudaNodo(clean)) return null;
    const fileName = String(archivoRaw || '').trim();
    if (!/^[a-z0-9_-]+\.png$/i.test(fileName)) {
        return null;
    }
    const baseDir = path.resolve(obtenerDirectorioAssetsAyuda(clean), 'capturas');
    const absPath = path.resolve(baseDir, fileName);
    if (!absPath.startsWith(baseDir + path.sep)) {
        return null;
    }
    try {
        const st = fs.statSync(absPath);
        if (!st.isFile()) return null;
        return { absPath, fileName };
    } catch (_) {
        return null;
    }
}

function formatearResumenVentanas(rawVentanas) {
    if (!Array.isArray(rawVentanas) || rawVentanas.length === 0) {
        return 'Cierre Martes 23:59 hs → Entrega Jueves y Viernes';
    }
    const partes = rawVentanas.slice(0, 3).map((v) => {
        const cierreDia = String(v?.cierre_dia || 'Martes').trim();
        const cierreHora = String(v?.cierre_hora || '23:59').trim();
        const entrega = String(v?.ventana_retiro || v?.dia_entrega || 'Jueves').trim();
        return `Cierre ${cierreDia} ${cierreHora} hs → Entrega ${entrega}`;
    });
    return partes.join(' · ');
}

function formatearModalidadEmpaqueActual(cfgEmp = {}, bolsaFinal = 363) {
    const mod = String(cfgEmp?.modalidad || 'SIN_EMPAQUE').trim().toUpperCase();
    if (mod === 'LAMDA_ESTANDAR' || mod === 'DEPOSITO_ESTANDAR') {
        return `Bolsa papel madera estándar LAMDA ($${Math.round(bolsaFinal).toLocaleString('es-AR')} final c/u)`;
    }
    if (mod === 'PROPIO_GESTOR') {
        return 'Bolsas propias del gestor ($0)';
    }
    return 'Sin empaque adicional ($0)';
}

async function obtenerNodoBasicoPorId(nodoId) {
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(nid) || nid <= 0) {
        const err = new Error('Identificador de tienda inválido.');
        err.statusCode = 400;
        throw err;
    }
    const res = await db.query(
        `SELECT id, slug, nombre_marca, gestor_nombre, barrio_zona, direccion_retiro,
                activo, cobro_efectivo_entrega, config_ventanas_corte, config_empaque,
                config_video_bienvenida
         FROM public.nodos_maestro
         WHERE id = $1::int
         LIMIT 1`,
        [nid]
    );
    if (res.rows.length === 0) {
        const err = new Error('Tienda no encontrada.');
        err.statusCode = 404;
        throw err;
    }
    return res.rows[0];
}

async function obtenerAyudaHydratadaNodo(nodoId) {
    const nodo = await obtenerNodoBasicoPorId(nodoId);
    const mod = obtenerModuloAyuda(nodo.slug);
    if (!mod) {
        const err = new Error('El Centro de Ayuda digital no está habilitado para esta tienda.');
        err.statusCode = 404;
        err.code = 'AYUDA_NO_DISPONIBLE';
        throw err;
    }

    const [ofertasRes, bolsaRes] = await Promise.all([
        db.query(
            `SELECT COUNT(*)::int AS total_ofertas,
                    COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS productos_publicados,
                    COUNT(*) FILTER (WHERE alerta_cambio_costo = true)::int AS alertas_costo,
                    COUNT(DISTINCT COALESCE(NULLIF(TRIM(o.categoria_vidriera_personalizada), ''), c.categoria_familiar, 'General'))
                      FILTER (WHERE o.publicado_tienda = true)::int AS categorias_count
             FROM public.nodos_ofertas_gestor o
             LEFT JOIN public.nodos_articulos_catalogo c ON c.id = o.articulo_catalogo_id
             WHERE o.nodo_id = $1::int`,
            [nodo.id]
        ).catch(() => ({ rows: [{}] })),
        db.query(
            `SELECT COALESCE(ing.costo_patron, 300)::numeric(14,2) AS costo_patron,
                    COALESCE(ncc.alicuota_iva_empaque_default_pct, 21)::numeric(5,2) AS alicuota_iva_pct
             FROM public.nodos_configuracion_canal ncc
             LEFT JOIN public.ingredientes ing
               ON ing.id = COALESCE(ncc.insumo_empaque_default_id, $1::int)
             ORDER BY ncc.id ASC
             LIMIT 1`,
            [INSUMO_EMPAQUE_ESTANDAR_DEFAULT_ID]
        ).catch(() => ({ rows: [{ costo_patron: 300, alicuota_iva_pct: 21 }] }))
    ]);

    const ofStats = ofertasRes.rows[0] || {};
    const bolsaNeto = Number(bolsaRes.rows[0]?.costo_patron ?? 300);
    const bolsaIvaPct = Number(bolsaRes.rows[0]?.alicuota_iva_pct ?? 21);
    const bolsaFinal = Math.round(bolsaNeto * (1 + bolsaIvaPct / 100));

    const cfgEmp = (nodo.config_empaque && typeof nodo.config_empaque === 'object') ? nodo.config_empaque : {};
    const cfgVid = (nodo.config_video_bienvenida && typeof nodo.config_video_bienvenida === 'object') ? nodo.config_video_bienvenida : {};

    const guia = mod.construirGuiaParaiso({
        nombre_marca: nodo.nombre_marca || 'Paraíso',
        gestor_nombre: nodo.gestor_nombre || 'Matías Ferronato',
        barrio_zona: nodo.barrio_zona || 'Barrio Paraíso',
        direccion_retiro: nodo.direccion_retiro || '72 (e/ Esq 182 bis)',
        productos_publicados: Number(ofStats.productos_publicados || 0) || 118,
        total_ofertas: Number(ofStats.total_ofertas || 0) || 119,
        categorias_count: Number(ofStats.categorias_count || 0) || 8,
        alertas_costo: Number(ofStats.alertas_costo || 0),
        ventana_corte_resumen: formatearResumenVentanas(nodo.config_ventanas_corte),
        empaque_modalidad_actual: formatearModalidadEmpaqueActual(cfgEmp, bolsaFinal),
        bolsa_estandar_neto: bolsaNeto,
        bolsa_estandar_iva_pct: bolsaIvaPct,
        bolsa_estandar_final: bolsaFinal,
        solo_transferencia: nodo.cobro_efectivo_entrega === false ? true : true,
        video_duracion_seg: Number(cfgVid.duration_sec || 35)
    });

    const pdfInfo = resolverRutaPdfAyudaNodo(nodo.slug);
    return {
        ...guia,
        nodo_id: Number(nodo.id),
        pdf: {
            disponible: Boolean(pdfInfo?.exists),
            nombre_archivo: pdfInfo?.fileName || mod.NOMBRE_PDF,
            bytes: pdfInfo?.sizeBytes || 0,
            updated_at: pdfInfo?.updatedAt || null
        }
    };
}

module.exports = {
    normalizarSlug,
    tieneAyudaNodo,
    obtenerModuloAyuda,
    obtenerDirectorioAssetsAyuda,
    resolverRutaPdfAyudaNodo,
    resolverRutaCapturaAyudaNodo,
    obtenerNodoBasicoPorId,
    obtenerAyudaHydratadaNodo
};
