'use strict';

require('dotenv').config();

const db = require('../config/database');
const nodosService = require('../services/nodosBarrialesService');

const COLMENARES_TITULAR_CODIGO = 'CB-0022';

const COLMENARES_VENTANAS_CORTE = [
    {
        dia_entrega: 'Viernes',
        cierre_dia: 'Miércoles',
        cierre_hora: '22:00',
        ventana_retiro: 'Desde el Viernes en horario de atención (configurable)'
    }
];

const COLMENARES_HORARIOS_FRANJAS = [
    { dias: 'Lunes a Viernes', horario: '09:00 a 13:00 y 16:00 a 19:30 hs (editable)' },
    { dias: 'Sábados', horario: '09:00 a 13:00 hs (editable)' },
    { dias: 'Domingos', horario: 'Cerrado' }
];

const COLMENARES_CONFIG_RETIRO_LOCAL = {
    nombre_punto: 'Colmenares Magdalena',
    direccion_corta: 'Ruta 11 km 30 · B° Los Naranjos',
    direccion_completa: 'Ruta 11 km 30 · Barrio Los Naranjos, Magdalena, Bs. As.',
    dias_atencion: 'Lunes a Sábado',
    horario_atencion: '09:00 a 13:00 y 16:00 a 19:30 hs (editable)',
    horario_resumen: 'Lun a Vie 09:00 a 13:00 y 16:00 a 19:30 hs · Sáb 09:00 a 13:00 hs · Dom Cerrado (horarios editables)',
    horarios_franjas: COLMENARES_HORARIOS_FRANJAS,
    referencias_mostrador: 'Retirá sin cargo en Ruta 11 km 30, Barrio Los Naranjos, Magdalena, presentando el código o QR de tu pedido.',
    abastecimiento_dias_label: 'Viernes',
    mostrar_mapa_link: true
};

const COLMENARES_CONFIG_PRODUCTOS_LOCALES = {
    alias_anfitrion: '',
    titular_anfitrion: '',
    cbu_anfitrion: '',
    etiqueta_seccion_vidriera: 'Directo de Colmenares Magdalena',
    subtitulo_seccion_vidriera: 'Miel pura de producción propia · Reservás hoy y abonás al retirar.',
    nota_retiro_local: 'Se abona directamente a Colmenares Magdalena al retirar (efectivo o transferencia a su cuenta).'
};

const MIELES_LOCALES_SEED = [
    {
        nombre: 'Miel Pura Colmenares Magdalena',
        presentacion: '250 g',
        categoria: 'Directo del productor',
        descripcion: 'Frasco de 250 g de miel pura de colmena propia · Ruta 11 km 30, Magdalena.',
        precio_local: 3500,
        stock_local_cantidad: 25,
        orden: 10,
        foto_url: '/img/nodos/colmenares-magdalena/miel-250g.jpg'
    },
    {
        nombre: 'Miel Pura Colmenares Magdalena',
        presentacion: '500 g',
        categoria: 'Directo del productor',
        descripcion: 'Frasco de 500 g de miel pura de colmena propia · Ruta 11 km 30, Magdalena.',
        precio_local: 6200,
        stock_local_cantidad: 20,
        orden: 20,
        foto_url: '/img/nodos/colmenares-magdalena/miel-500g.jpg'
    },
    {
        nombre: 'Miel Pura Colmenares Magdalena',
        presentacion: '1 kg',
        categoria: 'Directo del productor',
        descripcion: 'Frasco de 1 kg de miel pura de colmena propia · Ruta 11 km 30, Magdalena.',
        precio_local: 11500,
        stock_local_cantidad: 15,
        orden: 30,
        foto_url: '/img/nodos/colmenares-magdalena/miel-1000g.jpg'
    }
];

async function provisionarNodoColmenaresMagdalena(opts = {}) {
    const logActivo = opts.log !== false;
    await nodosService.asegurarEsquemaNodosBarriales();

    // 1. Verificar CB-0022 (Jerónimo Picardo / "El señor de la miel") SIN mutar sus datos
    const madreRes = await db.query(
        `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social,
                cuit_cuil, email_portal, lomas_soft_id, whatsapp_facturas
         FROM public.bunker_clientes
         WHERE UPPER(TRIM(codigo_bunker_cliente)) = $1
         LIMIT 1`,
        [COLMENARES_TITULAR_CODIGO]
    );
    if (madreRes.rows.length === 0) {
        throw new Error(`No existe el Cliente Búnker titular ${COLMENARES_TITULAR_CODIGO} en la base de datos activa.`);
    }
    const madre = madreRes.rows[0];

    // 2. Buscar si NODO-007 / colmenares-magdalena ya existe
    const exRes = await db.query(
        `SELECT *
         FROM public.nodos_maestro
         WHERE LOWER(TRIM(slug)) = 'colmenares-magdalena' OR UPPER(TRIM(codigo_nodo)) = 'NODO-007'
         ORDER BY id ASC
         LIMIT 1`
    );
    const existente = exRes.rows[0] || null;
    let nodo = existente;
    let creadoEnEstaCorrida = false;

    const logoZebraBase64 = nodosService.leerLogoZebraColmenaresMagdalenaDataUrl();
    const temaVisual = nodosService.enriquecerTemaVisualConVersionAssets(nodosService.TEMA_VISUAL_COLMENARES_MAGDALENA_OFICIAL);

    const modulosIniciales = {
        ...nodosService.obtenerPresetModulosActivos('LOCALES'),
        retiro_punto: true,
        reparto_zonal: false,
        hoja_de_ruta: false,
        envio_paqueteria: false,
        canasto_consolidado: true,
        cobro_efectivo_entrega: false,
        bloquear_efectivo_gestor: true,
        mostrador_entrega_rapida: true,
        checkout_omitir_paso_entrega_si_unico: true,
        mostrar_horarios_comerciales: true,
        ocultar_franja_info_superior: false
    };

    const payloadBase = {
        nombre_marca: 'Colmenares Magdalena',
        bajada_marca: 'Miel Pura & Almacén Natural · Magdalena',
        slug: 'colmenares-magdalena',
        subtitulo_marca: 'Miel Pura & Almacén Natural · Retiro en Magdalena',
        gestor_nombre: existente?.gestor_nombre || 'Colmenares Magdalena',
        gestor_telefono: existente?.gestor_telefono || madre.whatsapp_facturas || '',
        gestor_email: existente?.gestor_email || madre.email_portal || '',
        cliente_madre_bunker_id: Number(madre.id),
        codigo_bunker_cliente_madre: madre.codigo_bunker_cliente,
        usar_cuenta_madre_unificada: false,
        usa_cuenta_compartida: true,
        barrio_zona: 'Magdalena',
        direccion_retiro: existente?.direccion_retiro || 'Ruta 11 km 30 · Barrio Los Naranjos, Magdalena, Bs. As.',
        latitud: existente?.latitud != null ? Number(existente.latitud) : -35.0835,
        longitud: existente?.longitud != null ? Number(existente.longitud) : -57.5150,
        lista_precio_bunker_id: Number(existente?.lista_precio_bunker_id || 8),
        margen_gestor_default_pct: Number(existente?.margen_gestor_default_pct || 30.00),
        alicuota_iva_margen_pct: Number(existente?.alicuota_iva_margen_pct ?? 21.00),
        alicuota_iibb_margen_pct: Number(existente?.alicuota_iibb_margen_pct ?? 4.00),
        color_primario: '#6E341F',
        perfil_operativo: 'LOCALES',
        modulos_activos: modulosIniciales,
        permitir_retiro_nodo: true,
        permitir_reparto_propio: false,
        permitir_envio_barrial: false,
        permitir_encomienda: false,
        cobro_efectivo_entrega: false,
        permitir_transferencia: true,
        mostrar_ingredientes_tienda: true,
        cargo_envio_barrial: 0,
        permite_productos_locales_retiro: true,
        config_productos_locales: existente?.config_productos_locales && Object.keys(existente.config_productos_locales).length > 0
            ? { ...COLMENARES_CONFIG_PRODUCTOS_LOCALES, ...existente.config_productos_locales }
            : COLMENARES_CONFIG_PRODUCTOS_LOCALES,
        config_ventanas_corte: (Array.isArray(existente?.config_ventanas_corte) && existente.config_ventanas_corte.length > 0)
            ? existente.config_ventanas_corte
            : COLMENARES_VENTANAS_CORTE,
        config_retiro_local: (existente?.config_retiro_local && Object.keys(existente.config_retiro_local).length > 0)
            ? existente.config_retiro_local
            : COLMENARES_CONFIG_RETIRO_LOCAL,
        config_empaque: {
            modalidad: 'SIN_EMPAQUE',
            insumo_id: null,
            insumo_propio_id: null,
            usar_precio_insumo_vivo: true,
            criterio_cobro: 'CONSUMO_REAL',
            costo_unitario_neto: 0,
            alicuota_iva_pct: 21
        },
        config_perfil_publico: {
            nombre_contacto_tienda: 'Colmenares Magdalena',
            whatsapp_lineas: [],
            whatsapp_activo_modo: 'BASE',
            whatsapp_activo_numero: '',
            whatsapp_tienda: '',
            mostrar_whatsapp_tienda: true,
            email_tienda: madre.email_portal || '',
            mostrar_email_tienda: Boolean(madre.email_portal),
            usar_email_para_lamda: true,
            instagram_usuario: 'colmenares_magdalena',
            mostrar_instagram_tienda: true,
            incluir_instagram_en_difusion: true
        },
        logo_original_base64: logoZebraBase64 || existente?.logo_original_base64 || null,
        logo_zpl_config: nodosService.LOGO_ZPL_CONFIG_COLMENARES_MAGDALENA_OFICIAL,
        tema_visual: temaVisual
    };

    if (!existente) {
        const guardado = await nodosService.guardarNodoMaestro({
            ...payloadBase,
            codigo_nodo: 'NODO-007',
            clonar_ofertas_margenes: false,
            modo_prueba: true,
            modo_prueba_activado_por: 'Alta inicial Colmenares Magdalena'
        }, null);
        nodo = guardado?.nodo || guardado;
        creadoEnEstaCorrida = true;
    } else {
        const guardado = await nodosService.guardarNodoMaestro(payloadBase, existente.id);
        nodo = guardado?.nodo || guardado;
    }

    // Asegurar subcuenta CB-NODO-007 ACTIVA
    if (nodo.codigo_bunker_cliente) {
        await db.query(
            `UPDATE public.factura_cuentas_corrientes
             SET estado = 'ACTIVA'
             WHERE UPPER(TRIM(codigo_bunker_cliente)) = UPPER(TRIM($1))
               AND estado <> 'ACTIVA'`,
            [nodo.codigo_bunker_cliente]
        );
    }

    // 3. Publicar catálogo base LAMDA activo (no-combo) al 30% si aún tiene 0 publicadas
    const conteoOfertasPre = await db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
         FROM public.nodos_ofertas_gestor
         WHERE nodo_id = $1`,
        [nodo.id]
    );
    let ofertasPublicadas = Number(conteoOfertasPre.rows[0]?.publicadas || 0);
    if (creadoEnEstaCorrida || ofertasPublicadas === 0) {
        const catRes = await db.query(
            `SELECT id, precio_base_nodo_final
             FROM public.nodos_articulos_catalogo
             WHERE activo = true
               AND COALESCE(es_combo, false) = false
               AND COALESCE(precio_base_nodo_final, 0) > 0
             ORDER BY id ASC`
        );
        const margenInicial = 30.00;
        for (const cat of catRes.rows) {
            const base = Number(cat.precio_base_nodo_final || 0);
            const calcOf = nodosService.calcularPrecioYGananciaNetaOfertaNodo({
                costoBaseLamda: base,
                margenPct: margenInicial,
                ivaPct: nodo.alicuota_iva_margen_pct ?? 21,
                iibbPct: nodo.alicuota_iibb_margen_pct ?? 4,
                modo: 'margen'
            });
            await db.query(
                `INSERT INTO public.nodos_ofertas_gestor (
                    nodo_id, articulo_catalogo_id, precio_base_nodo_snapshot,
                    margen_gestor_pct, precio_venta_vecino, ganancia_unitaria_gestor,
                    habilitado_lamda, publicado_tienda
                 ) VALUES ($1, $2, $3, $4, $5, $6, true, true)
                 ON CONFLICT (nodo_id, articulo_catalogo_id) DO UPDATE SET
                    habilitado_lamda = true,
                    publicado_tienda = true,
                    margen_gestor_pct = EXCLUDED.margen_gestor_pct,
                    precio_venta_vecino = EXCLUDED.precio_venta_vecino,
                    ganancia_unitaria_gestor = EXCLUDED.ganancia_unitaria_gestor`,
                [nodo.id, cat.id, base, margenInicial, calcOf.precio_tienda, calcOf.ganancia_neta_nodo]
            );
        }
        const postRes = await db.query(
            `SELECT COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [nodo.id]
        );
        ofertasPublicadas = Number(postRes.rows[0]?.publicadas || 0);
    }

    // 4. Sembrar de forma idempotente los 3 frascos reales de miel local en public.nodos_productos_locales
    for (const m of MIELES_LOCALES_SEED) {
        const exMiel = await db.query(
            `SELECT id FROM public.nodos_productos_locales
             WHERE nodo_id = $1::int AND LOWER(TRIM(presentacion)) = LOWER(TRIM($2))
             ORDER BY id ASC
             LIMIT 1`,
            [nodo.id, m.presentacion]
        );
        if (exMiel.rows.length > 0) {
            await db.query(
                `UPDATE public.nodos_productos_locales
                 SET nombre = $2,
                     categoria = $3,
                     descripcion = $4,
                     precio_local = $5,
                     disponible = true,
                     activo = true,
                     orden = $6,
                     foto_url = $7,
                     updated_at = NOW()
                 WHERE id = $1::int`,
                [exMiel.rows[0].id, m.nombre, m.categoria, m.descripcion, m.precio_local, m.orden, m.foto_url]
            );
        } else {
            await db.query(
                `INSERT INTO public.nodos_productos_locales (
                    nodo_id, nombre, presentacion, categoria, descripcion,
                    precio_local, disponible, stock_local_cantidad, activo, orden, foto_url
                 ) VALUES ($1::int, $2, $3, $4, $5, $6, true, $7, true, $8, $9)`,
                [nodo.id, m.nombre, m.presentacion, m.categoria, m.descripcion, m.precio_local, m.stock_local_cantidad, m.orden, m.foto_url]
            );
        }
    }

    const mielesRes = await db.query(
        `SELECT id, nombre, presentacion, precio_local, stock_local_cantidad, foto_url
         FROM public.nodos_productos_locales
         WHERE nodo_id = $1::int AND activo = true
         ORDER BY orden ASC, id ASC`,
        [nodo.id]
    );

    const out = {
        creado_en_esta_corrida: creadoEnEstaCorrida,
        nodo_id: Number(nodo.id),
        codigo_nodo: nodo.codigo_nodo,
        slug: nodo.slug,
        codigo_bunker_cliente: nodo.codigo_bunker_cliente,
        codigo_bunker_cliente_madre: nodo.codigo_bunker_cliente_madre,
        gestor_token: nodo.gestor_token,
        modo_prueba: Boolean(nodo.modo_prueba),
        permite_productos_locales_retiro: Boolean(nodo.permite_productos_locales_retiro),
        ofertas_lamda_publicadas: ofertasPublicadas,
        productos_locales_activos: mielesRes.rows.length,
        productos_locales: mielesRes.rows
    };

    if (logActivo) {
        console.log('✅ Nodo Colmenares Magdalena aprovisionado en DB:', process.env.DB_NAME || '(default)');
        console.log(JSON.stringify(out, null, 2));
    }
    return out;
}

if (require.main === module) {
    provisionarNodoColmenaresMagdalena({ log: true })
        .then(() => process.exit(0))
        .catch((err) => {
            console.error('❌ Error aprovisionando Colmenares Magdalena:', err);
            process.exit(1);
        });
}

module.exports = { provisionarNodoColmenaresMagdalena };
