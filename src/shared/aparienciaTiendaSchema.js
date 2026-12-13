(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.AparienciaTiendaSchema = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const SCHEMA_VERSION = 1;

    const CATALOGO_LAYOUTS = ['TARJETAS_LATERALES', 'GRILLA', 'LISTA_COMPACTA'];
    const CATALOGO_AGRUPACIONES = ['POR_SUBRAMAS', 'PLANO_POR_FAMILIA', 'SEPARADORES_SUTILES'];
    const TARJETA_PROPORCIONES = ['4_3', '1_1', '4_5'];
    const TARJETA_DENSIDADES = ['ESTANDAR', 'AMPLIA', 'COMPACTA'];
    const ICONOGRAFIAS = ['EMOJIS', 'MINIMALISTA_SVG', 'SOLO_TEXTO'];
    const FRANJA_SUPERIOR_MODOS = ['VISIBLE', 'EN_MENU'];
    const FALLBACK_SIN_FOTO_MODOS = ['SVG_CATEGORIA', 'ISOTIPO_MARCA', 'OCULTAR'];

    const OVERRIDES_AVANZADOS_ALLOWLIST = {
        logo_header_escala: ['COMPACTA', 'ESTANDAR', 'AMPLIA']
    };

    const PRESETS_APARIENCIA = {
        CLASICO_LAMDA: {
            codigo: 'CLASICO_LAMDA',
            nombre: 'Clásico LAMDA',
            subtitulo: 'Foto lateral o subramas con iconos cálidos',
            ejes: {
                catalogo_layout: 'TARJETAS_LATERALES',
                catalogo_agrupacion: 'POR_SUBRAMAS',
                tarjeta_proporcion: '4_3',
                tarjeta_densidad: 'ESTANDAR',
                iconografia: 'EMOJIS',
                fallback_sin_foto: 'SVG_CATEGORIA'
            }
        },
        EDITORIAL_MINIMALISTA: {
            codigo: 'EDITORIAL_MINIMALISTA',
            nombre: 'Editorial Minimalista',
            subtitulo: 'Grilla cuadrada 1:1 pareja y sin emojis (SVG finos)',
            ejes: {
                catalogo_layout: 'GRILLA',
                catalogo_agrupacion: 'PLANO_POR_FAMILIA',
                tarjeta_proporcion: '1_1',
                tarjeta_densidad: 'ESTANDAR',
                iconografia: 'MINIMALISTA_SVG',
                fallback_sin_foto: 'SVG_CATEGORIA'
            }
        },
        VIDRIERA_VISUAL: {
            codigo: 'VIDRIERA_VISUAL',
            nombre: 'Vidriera Visual',
            subtitulo: 'Grilla cuadrada 1:1 pareja conservando emojis',
            ejes: {
                catalogo_layout: 'GRILLA',
                catalogo_agrupacion: 'PLANO_POR_FAMILIA',
                tarjeta_proporcion: '1_1',
                tarjeta_densidad: 'ESTANDAR',
                iconografia: 'EMOJIS',
                fallback_sin_foto: 'SVG_CATEGORIA'
            }
        },
        CATALOGO_AGIL: {
            codigo: 'CATALOGO_AGIL',
            nombre: 'Catálogo Ágil',
            subtitulo: 'Lista compacta sin miniaturas para compra rápida',
            ejes: {
                catalogo_layout: 'LISTA_COMPACTA',
                catalogo_agrupacion: 'POR_SUBRAMAS',
                tarjeta_proporcion: '4_3',
                tarjeta_densidad: 'COMPACTA',
                iconografia: 'EMOJIS',
                fallback_sin_foto: 'OCULTAR'
            }
        }
    };

    const PRESETS_APARIENCIA_LISTA = [
        PRESETS_APARIENCIA.CLASICO_LAMDA,
        PRESETS_APARIENCIA.EDITORIAL_MINIMALISTA,
        PRESETS_APARIENCIA.VIDRIERA_VISUAL,
        PRESETS_APARIENCIA.CATALOGO_AGIL
    ];

    const CAMPOS_EDITABLES_GESTOR = [
        'preset_base',
        'catalogo_layout',
        'catalogo_agrupacion',
        'tarjeta_proporcion',
        'tarjeta_densidad',
        'iconografia'
    ];

    function crearErrorHttp(mensaje, statusCode) {
        const err = new Error(mensaje);
        err.statusCode = statusCode;
        return err;
    }

    function elegirEnum(raw, permitidos, fallback) {
        const val = String(raw || '').trim().toUpperCase();
        return permitidos.includes(val) ? val : fallback;
    }

    function mapearLayoutAModoVidrieraLegacy(layout) {
        const l = elegirEnum(layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES');
        if (l === 'GRILLA') return 'CUADRICULA';
        if (l === 'LISTA_COMPACTA') return 'LISTA_COMPACTA';
        return 'PORTADAS';
    }

    function mapearModoVidrieraLegacyALayout(modoRaw) {
        const m = String(modoRaw || '').trim().toUpperCase();
        if (m === 'CUADRICULA') return 'GRILLA';
        if (m === 'LISTA_COMPACTA') return 'LISTA_COMPACTA';
        return 'TARJETAS_LATERALES';
    }

    function normalizarOverridesAvanzados(raw) {
        const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
        const out = {};
        for (const [key, permitidos] of Object.entries(OVERRIDES_AVANZADOS_ALLOWLIST)) {
            if (src[key] === undefined || src[key] === null || src[key] === '') continue;
            const val = String(src[key]).trim().toUpperCase();
            if (permitidos.includes(val)) {
                out[key] = val;
            }
        }
        return out;
    }

    function detectarPresetCoincidente(ejes = {}) {
        const layout = elegirEnum(ejes.catalogo_layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES');
        const agrup = elegirEnum(ejes.catalogo_agrupacion, CATALOGO_AGRUPACIONES, 'POR_SUBRAMAS');
        const prop = elegirEnum(ejes.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3');
        const dens = elegirEnum(ejes.tarjeta_densidad, TARJETA_DENSIDADES, 'ESTANDAR');
        const ico = elegirEnum(ejes.iconografia, ICONOGRAFIAS, 'EMOJIS');

        for (const preset of PRESETS_APARIENCIA_LISTA) {
            const p = preset.ejes;
            if (
                p.catalogo_layout === layout &&
                p.catalogo_agrupacion === agrup &&
                p.tarjeta_proporcion === prop &&
                p.tarjeta_densidad === dens &&
                p.iconografia === ico
            ) {
                return preset.codigo;
            }
        }
        return 'PERSONALIZADO';
    }

    function extraerSnapshotReversible(ap = {}, actor = '') {
        return {
            preset_base: String(ap.preset_base || detectarPresetCoincidente(ap) || 'CLASICO_LAMDA'),
            catalogo_layout: elegirEnum(ap.catalogo_layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES'),
            catalogo_agrupacion: elegirEnum(ap.catalogo_agrupacion, CATALOGO_AGRUPACIONES, 'POR_SUBRAMAS'),
            tarjeta_proporcion: elegirEnum(ap.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3'),
            tarjeta_densidad: elegirEnum(ap.tarjeta_densidad, TARJETA_DENSIDADES, 'ESTANDAR'),
            iconografia: elegirEnum(ap.iconografia, ICONOGRAFIAS, 'EMOJIS'),
            franja_superior: elegirEnum(ap.franja_superior, FRANJA_SUPERIOR_MODOS, 'VISIBLE'),
            fallback_sin_foto: elegirEnum(ap.fallback_sin_foto, FALLBACK_SIN_FOTO_MODOS, 'SVG_CATEGORIA'),
            saved_at: new Date().toISOString(),
            ...(actor ? { actor: String(actor).slice(0, 40) } : {})
        };
    }

    function normalizarHistorialAnterior(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !raw.catalogo_layout) {
            return null;
        }
        return {
            preset_base: String(raw.preset_base || detectarPresetCoincidente(raw) || 'CLASICO_LAMDA'),
            catalogo_layout: elegirEnum(raw.catalogo_layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES'),
            catalogo_agrupacion: elegirEnum(raw.catalogo_agrupacion, CATALOGO_AGRUPACIONES, 'POR_SUBRAMAS'),
            tarjeta_proporcion: elegirEnum(raw.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3'),
            tarjeta_densidad: elegirEnum(raw.tarjeta_densidad, TARJETA_DENSIDADES, 'ESTANDAR'),
            iconografia: elegirEnum(raw.iconografia, ICONOGRAFIAS, 'EMOJIS'),
            franja_superior: elegirEnum(raw.franja_superior, FRANJA_SUPERIOR_MODOS, 'VISIBLE'),
            fallback_sin_foto: elegirEnum(raw.fallback_sin_foto, FALLBACK_SIN_FOTO_MODOS, 'SVG_CATEGORIA'),
            saved_at: raw.saved_at || null,
            ...(raw.actor ? { actor: String(raw.actor).slice(0, 40) } : {})
        };
    }

    function formatearBadgeResumenApariencia(ap = {}) {
        const presetDet = detectarPresetCoincidente(ap);
        if (presetDet === 'EDITORIAL_MINIMALISTA') return 'Editorial 1:1 · SVG';
        if (presetDet === 'VIDRIERA_VISUAL') return 'Vidriera 1:1';
        if (presetDet === 'CATALOGO_AGIL') return 'Catálogo Ágil';
        if (presetDet === 'CLASICO_LAMDA') return 'Clásico';

        const partes = [];
        const layout = elegirEnum(ap.catalogo_layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES');
        if (layout === 'GRILLA') {
            const prop = elegirEnum(ap.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3');
            const propLbl = prop === '1_1' ? '1:1' : (prop === '4_5' ? '4:5' : '4:3');
            partes.push(`Grilla ${propLbl}`);
        } else if (layout === 'LISTA_COMPACTA') {
            partes.push('Lista');
        } else {
            partes.push('Lateral');
        }
        if (ap.tarjeta_densidad === 'AMPLIA') partes.push('Amplia');
        else if (ap.tarjeta_densidad === 'COMPACTA' && layout !== 'LISTA_COMPACTA') partes.push('Compacta');

        if (ap.iconografia === 'MINIMALISTA_SVG') partes.push('SVG');
        else if (ap.iconografia === 'SOLO_TEXTO') partes.push('Sin iconos');

        return partes.join(' · ') || 'Personalizado';
    }

    function resolverAparienciaTiendaNodo(nodoLike = {}) {
        const nodo = (nodoLike && typeof nodoLike === 'object') ? nodoLike : {};
        const tv = (nodo.tema_visual && typeof nodo.tema_visual === 'object' && !Array.isArray(nodo.tema_visual))
            ? nodo.tema_visual
            : {};
        const apRaw = (tv.apariencia && typeof tv.apariencia === 'object' && !Array.isArray(tv.apariencia))
            ? tv.apariencia
            : null;
        const mod = (nodo.modulos_activos && typeof nodo.modulos_activos === 'object' && !Array.isArray(nodo.modulos_activos))
            ? nodo.modulos_activos
            : {};
        const vid = (nodo.config_video_bienvenida && typeof nodo.config_video_bienvenida === 'object' && !Array.isArray(nodo.config_video_bienvenida))
            ? nodo.config_video_bienvenida
            : {};

        const layoutLegacy = mapearModoVidrieraLegacyALayout(nodo.modo_vidriera_tienda);
        const franjaLegacy = mod.ocultar_franja_info_superior === true ? 'EN_MENU' : 'VISIBLE';

        const layout = apRaw && apRaw.catalogo_layout
            ? elegirEnum(apRaw.catalogo_layout, CATALOGO_LAYOUTS, layoutLegacy)
            : layoutLegacy;
        const agrupacion = apRaw && apRaw.catalogo_agrupacion
            ? elegirEnum(apRaw.catalogo_agrupacion, CATALOGO_AGRUPACIONES, 'POR_SUBRAMAS')
            : 'POR_SUBRAMAS';
        const proporcion = apRaw && apRaw.tarjeta_proporcion
            ? elegirEnum(apRaw.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3')
            : '4_3';
        const densidad = apRaw && apRaw.tarjeta_densidad
            ? elegirEnum(apRaw.tarjeta_densidad, TARJETA_DENSIDADES, layout === 'LISTA_COMPACTA' ? 'COMPACTA' : 'ESTANDAR')
            : (layout === 'LISTA_COMPACTA' ? 'COMPACTA' : 'ESTANDAR');
        const iconografia = apRaw && apRaw.iconografia
            ? elegirEnum(apRaw.iconografia, ICONOGRAFIAS, 'EMOJIS')
            : 'EMOJIS';
        const franja = apRaw && apRaw.franja_superior
            ? elegirEnum(apRaw.franja_superior, FRANJA_SUPERIOR_MODOS, franjaLegacy)
            : franjaLegacy;
        const fallbackSinFoto = apRaw && apRaw.fallback_sin_foto
            ? elegirEnum(apRaw.fallback_sin_foto, FALLBACK_SIN_FOTO_MODOS, layout === 'LISTA_COMPACTA' ? 'OCULTAR' : 'SVG_CATEGORIA')
            : (layout === 'LISTA_COMPACTA' ? 'OCULTAR' : 'SVG_CATEGORIA');

        const bloquearEdicionGestor = Boolean(apRaw?.bloquear_edicion_gestor);
        const overridesAvanzados = normalizarOverridesAvanzados(apRaw?.overrides_avanzados);
        const historialAnterior = normalizarHistorialAnterior(apRaw?.historial_anterior);

        const ejes = {
            catalogo_layout: layout,
            catalogo_agrupacion: agrupacion,
            tarjeta_proporcion: proporcion,
            tarjeta_densidad: densidad,
            iconografia,
            franja_superior: franja,
            fallback_sin_foto: fallbackSinFoto
        };
        const presetDetectado = detectarPresetCoincidente(ejes);
        const presetBase = (apRaw?.preset_base && PRESETS_APARIENCIA[String(apRaw.preset_base).trim().toUpperCase()])
            ? String(apRaw.preset_base).trim().toUpperCase()
            : presetDetectado;

        const tieneVideoDisponible = Boolean(vid.tiene_video && vid.activo !== false);
        const mostrarVideoBienvenida = Boolean(tieneVideoDisponible && vid.mostrar_en_tienda === true);

        return {
            schema_version: SCHEMA_VERSION,
            preset_base: presetBase,
            preset_detectado: presetDetectado,
            es_personalizado: presetDetectado === 'PERSONALIZADO',
            ...ejes,
            bloquear_edicion_gestor: bloquearEdicionGestor,
            overrides_avanzados: overridesAvanzados,
            tiene_historial_anterior: Boolean(historialAnterior),
            historial_anterior: historialAnterior,
            mostrar_video_bienvenida: mostrarVideoBienvenida,
            tiene_video_disponible: tieneVideoDisponible,
            resumen_badge: formatearBadgeResumenApariencia(ejes),
            updated_at: apRaw?.updated_at || null
        };
    }

    function construirObjetoPersistible(datos = {}, historialAnterior = null) {
        const ejes = {
            catalogo_layout: elegirEnum(datos.catalogo_layout, CATALOGO_LAYOUTS, 'TARJETAS_LATERALES'),
            catalogo_agrupacion: elegirEnum(datos.catalogo_agrupacion, CATALOGO_AGRUPACIONES, 'POR_SUBRAMAS'),
            tarjeta_proporcion: elegirEnum(datos.tarjeta_proporcion, TARJETA_PROPORCIONES, '4_3'),
            tarjeta_densidad: elegirEnum(datos.tarjeta_densidad, TARJETA_DENSIDADES, 'ESTANDAR'),
            iconografia: elegirEnum(datos.iconografia, ICONOGRAFIAS, 'EMOJIS'),
            franja_superior: elegirEnum(datos.franja_superior, FRANJA_SUPERIOR_MODOS, 'VISIBLE'),
            fallback_sin_foto: elegirEnum(datos.fallback_sin_foto, FALLBACK_SIN_FOTO_MODOS, 'SVG_CATEGORIA')
        };
        const presetDet = detectarPresetCoincidente(ejes);
        return {
            schema_version: SCHEMA_VERSION,
            preset_base: presetDet !== 'PERSONALIZADO' ? presetDet : 'PERSONALIZADO',
            ...ejes,
            bloquear_edicion_gestor: Boolean(datos.bloquear_edicion_gestor),
            overrides_avanzados: normalizarOverridesAvanzados(datos.overrides_avanzados),
            historial_anterior: normalizarHistorialAnterior(historialAnterior),
            updated_at: new Date().toISOString()
        };
    }

    function huboCambioApariencia(a = {}, b = {}) {
        const campos = [
            'catalogo_layout',
            'catalogo_agrupacion',
            'tarjeta_proporcion',
            'tarjeta_densidad',
            'iconografia',
            'franja_superior',
            'fallback_sin_foto',
            'bloquear_edicion_gestor'
        ];
        for (const c of campos) {
            if (a[c] !== b[c]) return true;
        }
        return JSON.stringify(a.overrides_avanzados || {}) !== JSON.stringify(b.overrides_avanzados || {});
    }

    function aplicarPatchApariencia(nodoActual = {}, patch = {}, opciones = {}) {
        const esAdmin = Boolean(opciones?.esAdmin);
        const actor = String(opciones?.actor || (esAdmin ? 'ADMIN' : 'GESTOR')).trim();
        const actual = resolverAparienciaTiendaNodo(nodoActual);

        if (!esAdmin && actual.bloquear_edicion_gestor) {
            throw crearErrorHttp('La apariencia de esta tienda está bloqueada por Administración LAMDA.', 403);
        }

        const src = (patch && typeof patch === 'object' && !Array.isArray(patch)) ? patch : {};
        const siguiente = {
            catalogo_layout: actual.catalogo_layout,
            catalogo_agrupacion: actual.catalogo_agrupacion,
            tarjeta_proporcion: actual.tarjeta_proporcion,
            tarjeta_densidad: actual.tarjeta_densidad,
            iconografia: actual.iconografia,
            franja_superior: actual.franja_superior,
            fallback_sin_foto: actual.fallback_sin_foto,
            bloquear_edicion_gestor: actual.bloquear_edicion_gestor,
            overrides_avanzados: { ...(actual.overrides_avanzados || {}) }
        };

        const presetCode = String(src.preset_base || '').trim().toUpperCase();
        if (presetCode && PRESETS_APARIENCIA[presetCode]) {
            const ejesPreset = PRESETS_APARIENCIA[presetCode].ejes;
            siguiente.catalogo_layout = ejesPreset.catalogo_layout;
            siguiente.catalogo_agrupacion = ejesPreset.catalogo_agrupacion;
            siguiente.tarjeta_proporcion = ejesPreset.tarjeta_proporcion;
            siguiente.tarjeta_densidad = ejesPreset.tarjeta_densidad;
            siguiente.iconografia = ejesPreset.iconografia;
            if (esAdmin && ejesPreset.fallback_sin_foto) {
                siguiente.fallback_sin_foto = ejesPreset.fallback_sin_foto;
            } else if (!esAdmin && src.fallback_sin_foto === undefined && presetCode === 'CATALOGO_AGIL') {
                siguiente.fallback_sin_foto = 'OCULTAR';
            } else if (!esAdmin && actual.fallback_sin_foto === 'OCULTAR' && ejesPreset.catalogo_layout !== 'LISTA_COMPACTA') {
                siguiente.fallback_sin_foto = 'SVG_CATEGORIA';
            }
        }

        if (src.catalogo_layout !== undefined) {
            siguiente.catalogo_layout = elegirEnum(src.catalogo_layout, CATALOGO_LAYOUTS, siguiente.catalogo_layout);
        }
        if (src.catalogo_agrupacion !== undefined) {
            siguiente.catalogo_agrupacion = elegirEnum(src.catalogo_agrupacion, CATALOGO_AGRUPACIONES, siguiente.catalogo_agrupacion);
        }
        if (src.tarjeta_proporcion !== undefined) {
            siguiente.tarjeta_proporcion = elegirEnum(src.tarjeta_proporcion, TARJETA_PROPORCIONES, siguiente.tarjeta_proporcion);
        }
        if (src.tarjeta_densidad !== undefined) {
            siguiente.tarjeta_densidad = elegirEnum(src.tarjeta_densidad, TARJETA_DENSIDADES, siguiente.tarjeta_densidad);
        }
        if (src.iconografia !== undefined) {
            siguiente.iconografia = elegirEnum(src.iconografia, ICONOGRAFIAS, siguiente.iconografia);
        }

        let ocultarFranjaSync = null;
        if (esAdmin) {
            if (src.franja_superior !== undefined) {
                siguiente.franja_superior = elegirEnum(src.franja_superior, FRANJA_SUPERIOR_MODOS, siguiente.franja_superior);
                ocultarFranjaSync = siguiente.franja_superior === 'EN_MENU';
            }
            if (src.fallback_sin_foto !== undefined) {
                siguiente.fallback_sin_foto = elegirEnum(src.fallback_sin_foto, FALLBACK_SIN_FOTO_MODOS, siguiente.fallback_sin_foto);
            }
            if (src.bloquear_edicion_gestor !== undefined) {
                siguiente.bloquear_edicion_gestor = Boolean(src.bloquear_edicion_gestor);
            }
            if (src.overrides_avanzados !== undefined) {
                siguiente.overrides_avanzados = normalizarOverridesAvanzados(src.overrides_avanzados);
            }
        }

        const cambio = huboCambioApariencia(actual, siguiente);
        const historialGuardar = cambio
            ? extraerSnapshotReversible(actual, actor)
            : actual.historial_anterior;

        const aparienciaGuardar = construirObjetoPersistible(siguiente, historialGuardar);
        const aparienciaResuelta = resolverAparienciaTiendaNodo({
            ...nodoActual,
            modo_vidriera_tienda: mapearLayoutAModoVidrieraLegacy(aparienciaGuardar.catalogo_layout),
            modulos_activos: {
                ...((nodoActual && nodoActual.modulos_activos) || {}),
                ...(ocultarFranjaSync !== null ? { ocultar_franja_info_superior: ocultarFranjaSync } : {})
            },
            tema_visual: {
                ...((nodoActual && nodoActual.tema_visual) || {}),
                apariencia: aparienciaGuardar
            }
        });

        return {
            cambio,
            apariencia_guardar: aparienciaGuardar,
            apariencia_resuelta: aparienciaResuelta,
            modo_vidriera_legacy: mapearLayoutAModoVidrieraLegacy(aparienciaGuardar.catalogo_layout),
            ocultar_franja_superior_sync: ocultarFranjaSync
        };
    }

    function revertirAparienciaDesdeHistorial(nodoActual = {}, opciones = {}) {
        const esAdmin = Boolean(opciones?.esAdmin);
        const actor = String(opciones?.actor || (esAdmin ? 'ADMIN_REVERT' : 'GESTOR_REVERT')).trim();
        const actual = resolverAparienciaTiendaNodo(nodoActual);

        if (!esAdmin && actual.bloquear_edicion_gestor) {
            throw crearErrorHttp('La apariencia de esta tienda está bloqueada por Administración LAMDA.', 403);
        }
        if (!actual.tiene_historial_anterior || !actual.historial_anterior) {
            throw crearErrorHttp('No hay un estado de apariencia anterior para restaurar.', 400);
        }

        const hist = actual.historial_anterior;
        const siguiente = {
            catalogo_layout: hist.catalogo_layout,
            catalogo_agrupacion: hist.catalogo_agrupacion,
            tarjeta_proporcion: hist.tarjeta_proporcion,
            tarjeta_densidad: hist.tarjeta_densidad,
            iconografia: hist.iconografia,
            franja_superior: esAdmin ? (hist.franja_superior || actual.franja_superior) : actual.franja_superior,
            fallback_sin_foto: esAdmin
                ? (hist.fallback_sin_foto || actual.fallback_sin_foto)
                : (hist.catalogo_layout === 'LISTA_COMPACTA' ? 'OCULTAR' : (actual.fallback_sin_foto === 'OCULTAR' ? 'SVG_CATEGORIA' : actual.fallback_sin_foto)),
            bloquear_edicion_gestor: actual.bloquear_edicion_gestor,
            overrides_avanzados: actual.overrides_avanzados
        };

        const ocultarFranjaSync = (esAdmin && hist.franja_superior)
            ? (hist.franja_superior === 'EN_MENU')
            : null;

        const aparienciaGuardar = construirObjetoPersistible(siguiente, extraerSnapshotReversible(actual, actor));
        const aparienciaResuelta = resolverAparienciaTiendaNodo({
            ...nodoActual,
            modo_vidriera_tienda: mapearLayoutAModoVidrieraLegacy(aparienciaGuardar.catalogo_layout),
            modulos_activos: {
                ...((nodoActual && nodoActual.modulos_activos) || {}),
                ...(ocultarFranjaSync !== null ? { ocultar_franja_info_superior: ocultarFranjaSync } : {})
            },
            tema_visual: {
                ...((nodoActual && nodoActual.tema_visual) || {}),
                apariencia: aparienciaGuardar
            }
        });

        return {
            apariencia_guardar: aparienciaGuardar,
            apariencia_resuelta: aparienciaResuelta,
            modo_vidriera_legacy: mapearLayoutAModoVidrieraLegacy(aparienciaGuardar.catalogo_layout),
            ocultar_franja_superior_sync: ocultarFranjaSync
        };
    }

    return {
        SCHEMA_VERSION,
        CATALOGO_LAYOUTS,
        CATALOGO_AGRUPACIONES,
        TARJETA_PROPORCIONES,
        TARJETA_DENSIDADES,
        ICONOGRAFIAS,
        FRANJA_SUPERIOR_MODOS,
        FALLBACK_SIN_FOTO_MODOS,
        OVERRIDES_AVANZADOS_ALLOWLIST,
        PRESETS_APARIENCIA,
        PRESETS_APARIENCIA_LISTA,
        CAMPOS_EDITABLES_GESTOR,
        mapearLayoutAModoVidrieraLegacy,
        mapearModoVidrieraLegacyALayout,
        normalizarOverridesAvanzados,
        detectarPresetCoincidente,
        extraerSnapshotReversible,
        formatearBadgeResumenApariencia,
        resolverAparienciaTiendaNodo,
        aplicarPatchApariencia,
        revertirAparienciaDesdeHistorial
    };
}));
