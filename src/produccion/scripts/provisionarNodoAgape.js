'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const nodosService = require('../services/nodosBarrialesService');
const nodosFotosService = require('../services/nodosFotosService');

const AGAPE_TITULAR_CODIGO = 'CB-0026';
const AGAPE_DOMICILIO_ORIGEN_ID = 39;
const AGAPE_CLIENTES_LEGACY_PROHIBIDOS = new Set([441, 608, 619, 723]);

const AGAPE_VENTANAS_CORTE = [
    {
        dia_entrega: 'Jueves',
        cierre_dia: 'Martes',
        cierre_hora: '22:00',
        ventana_retiro: 'Desde el Jueves en horario comercial'
    }
];

const AGAPE_HORARIOS_FRANJAS = [
    { dias: 'Lunes a Viernes', horario: '09:00 a 13:00 y 17:00 a 20:30 hs' },
    { dias: 'Sábados', horario: '09:00 a 13:30 y 16:00 a 21:00 hs' },
    { dias: 'Domingos', horario: 'Cerrado' }
];

const AGAPE_CONFIG_RETIRO_LOCAL = {
    nombre_punto: 'Ágape — Berisso',
    direccion_corta: 'Calle Gral. Paz e/ 26 y 27',
    direccion_completa: 'Calle Gral. Paz e/ 26 y 27, Berisso, Buenos Aires',
    dias_atencion: 'Lunes a Sábado',
    horario_atencion: '09:00 a 13:00 y 17:00 a 20:30 hs',
    horario_resumen: 'Lun a Vie 09:00 a 13:00 y 17:00 a 20:30 hs · Sáb 09:00 a 13:30 y 16:00 a 21:00 hs · Dom Cerrado',
    horarios_franjas: AGAPE_HORARIOS_FRANJAS,
    referencias_mostrador: 'Retirá sin cargo en Calle Gral. Paz e/ 26 y 27, Berisso, presentando el código o QR de tu pedido.',
    abastecimiento_dias_label: 'Jueves',
    mostrar_mapa_link: true
};

/**
 * Provisiona de forma 100% idempotente el nodo NODO-006 ("Ágape" / `agape`),
 * punto fijo de retiro en Berisso vinculado a Romina Alejandra Uran (`CB-0026`),
 * manteniendo intacta su cuenta personal/mayorista B2B y operando con subcuenta
 * independiente `CB-NODO-006`, margen base 30%, solo transferencia (efectivo bloqueado),
 * cierre Miércoles 09:00 -> entrega Jueves, y empaque inicial `SIN_EMPAQUE`.
 */
async function provisionarNodoAgape(opts = {}) {
    const logActivo = opts.log !== false;
    await nodosService.asegurarEsquemaNodosBarriales();

    // 1. Verificar existencia del Cliente Madre CB-0026 (sin mutar sus datos ni su lista B2B)
    const madreRes = await db.query(
        `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social,
                cuit_cuil, email_portal, lomas_soft_id, whatsapp_facturas
         FROM public.bunker_clientes
         WHERE UPPER(TRIM(codigo_bunker_cliente)) = $1
         LIMIT 1`,
        [AGAPE_TITULAR_CODIGO]
    );
    if (madreRes.rows.length === 0) {
        throw new Error(`No existe el Cliente Búnker titular ${AGAPE_TITULAR_CODIGO} en la base de datos activa.`);
    }
    const madre = madreRes.rows[0];

    // 2. Leer GPS validado desde clientes_domicilios.id = 39 (Almacén - Romina, Berisso)
    let domCoords = {
        direccion: 'Calle Gral. Paz e/ 26 y 27, Berisso',
        lat: -34.88023141,
        lng: -57.86859945
    };
    const domRes = await db.query(
        `SELECT id, direccion, localidad, latitud, longitud
         FROM public.clientes_domicilios
         WHERE id = $1
         LIMIT 1`,
        [AGAPE_DOMICILIO_ORIGEN_ID]
    );
    if (domRes.rows.length > 0) {
        const dRow = domRes.rows[0];
        const latN = Number(dRow.latitud);
        const lngN = Number(dRow.longitud);
        if (Number.isFinite(latN) && Number.isFinite(lngN)) {
            domCoords.lat = latN;
            domCoords.lng = lngN;
        }
    }

    // 3. Buscar si NODO-006 / `agape` ya existe
    const exRes = await db.query(
        `SELECT *
         FROM public.nodos_maestro
         WHERE LOWER(TRIM(slug)) = 'agape' OR UPPER(TRIM(codigo_nodo)) = 'NODO-006'
         ORDER BY id ASC
         LIMIT 1`
    );
    const existente = exRes.rows[0] || null;
    let nodoAgape = existente;
    let creadoEnEstaCorrida = false;

    const logoZebraBase64 = nodosService.leerLogoZebraAgapeDataUrl();
    const temaVisualAgape = nodosService.enriquecerTemaVisualConVersionAssets(nodosService.TEMA_VISUAL_AGAPE_OFICIAL);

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

    if (!existente) {
        const guardado = await nodosService.guardarNodoMaestro({
            codigo_nodo: 'NODO-006',
            slug: 'agape',
            nombre_marca: 'Ágape',
            bajada_marca: 'Frutos secos · Un emprendimiento familiar',
            subtitulo_marca: 'Frutos secos · Retiro sin cargo en Berisso',
            gestor_nombre: 'Romina Alejandra Uran',
            gestor_telefono: '5492213049641',
            gestor_email: madre.email_portal || 'romy_uran@hotmail.com',
            cliente_madre_bunker_id: Number(madre.id),
            codigo_bunker_cliente_madre: madre.codigo_bunker_cliente,
            usar_cuenta_madre_unificada: false,
            usa_cuenta_compartida: true,
            barrio_zona: 'Berisso',
            direccion_retiro: domCoords.direccion,
            latitud: domCoords.lat,
            longitud: domCoords.lng,
            lista_precio_bunker_id: 8,
            margen_gestor_default_pct: 30.00,
            alicuota_iva_margen_pct: 21.00,
            alicuota_iibb_margen_pct: 4.00,
            color_primario: '#74958A',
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
            clonar_ofertas_margenes: false,
            config_ventanas_corte: AGAPE_VENTANAS_CORTE,
            config_retiro_local: AGAPE_CONFIG_RETIRO_LOCAL,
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
                nombre_contacto_tienda: 'Ágape — Berisso',
                whatsapp_lineas: [],
                whatsapp_activo_modo: 'BASE',
                whatsapp_activo_numero: '',
                whatsapp_tienda: '',
                mostrar_whatsapp_tienda: true,
                email_tienda: madre.email_portal || 'romy_uran@hotmail.com',
                mostrar_email_tienda: true,
                usar_email_para_lamda: true,
                instagram_usuario: '',
                mostrar_instagram_tienda: false,
                incluir_instagram_en_difusion: false
            },
            logo_original_base64: logoZebraBase64,
            logo_zpl_config: nodosService.LOGO_ZPL_CONFIG_AGAPE_OFICIAL,
            tema_visual: temaVisualAgape
        }, null);
        nodoAgape = guardado?.nodo || guardado;
        creadoEnEstaCorrida = true;
    } else {
        // Reconciliación idempotente: asegura identidad visual, cuenta separada, bloqueo efectivo y perfil LOCALES
        const modEx = nodosService.resolverModulosActivosNodo(existente, {});
        const modActualizados = {
            ...modEx,
            bloquear_efectivo_gestor: true,
            cobro_efectivo_entrega: false
        };
        const guardado = await nodosService.guardarNodoMaestro({
            nombre_marca: existente.nombre_marca || 'Ágape',
            bajada_marca: existente.bajada_marca || 'Frutos secos · Un emprendimiento familiar',
            slug: 'agape',
            subtitulo_marca: existente.subtitulo_marca || 'Frutos secos · Retiro sin cargo en Berisso',
            gestor_nombre: existente.gestor_nombre || 'Romina Alejandra Uran',
            gestor_telefono: existente.gestor_telefono || '5492213049641',
            gestor_email: existente.gestor_email || madre.email_portal || 'romy_uran@hotmail.com',
            cliente_madre_bunker_id: Number(madre.id),
            codigo_bunker_cliente_madre: madre.codigo_bunker_cliente,
            usar_cuenta_madre_unificada: false,
            usa_cuenta_compartida: existente.usa_cuenta_compartida !== undefined ? Boolean(existente.usa_cuenta_compartida) : true,
            barrio_zona: existente.barrio_zona || 'Berisso',
            direccion_retiro: existente.direccion_retiro || domCoords.direccion,
            latitud: existente.latitud != null ? Number(existente.latitud) : domCoords.lat,
            longitud: existente.longitud != null ? Number(existente.longitud) : domCoords.lng,
            lista_precio_bunker_id: Number(existente.lista_precio_bunker_id || 8),
            margen_gestor_default_pct: Number(existente.margen_gestor_default_pct || 30.00),
            alicuota_iva_margen_pct: Number(existente.alicuota_iva_margen_pct ?? 21.00),
            alicuota_iibb_margen_pct: Number(existente.alicuota_iibb_margen_pct ?? 4.00),
            color_primario: '#74958A',
            perfil_operativo: 'LOCALES',
            modulos_activos: modActualizados,
            permitir_retiro_nodo: existente.permitir_retiro_nodo !== false,
            permitir_reparto_propio: Boolean(existente.permitir_reparto_propio ?? false),
            permitir_envio_barrial: Boolean(existente.permitir_envio_barrial ?? false),
            permitir_encomienda: Boolean(existente.permitir_encomienda ?? false),
            cobro_efectivo_entrega: false,
            permitir_transferencia: existente.permitir_transferencia !== false,
            mostrar_ingredientes_tienda: existente.mostrar_ingredientes_tienda !== false,
            cargo_envio_barrial: Number(existente.cargo_envio_barrial || 0),
            config_ventanas_corte: (Array.isArray(existente.config_ventanas_corte) && existente.config_ventanas_corte.length > 0)
                ? existente.config_ventanas_corte
                : AGAPE_VENTANAS_CORTE,
            config_retiro_local: (existente.config_retiro_local && Object.keys(existente.config_retiro_local).length > 0)
                ? existente.config_retiro_local
                : AGAPE_CONFIG_RETIRO_LOCAL,
            logo_original_base64: logoZebraBase64 || existente.logo_original_base64 || null,
            logo_zpl_config: nodosService.LOGO_ZPL_CONFIG_AGAPE_OFICIAL,
            tema_visual: temaVisualAgape
        }, existente.id);
        nodoAgape = guardado?.nodo || guardado;
    }

    // Asegurar subcuenta CB-NODO-006 ACTIVA
    if (nodoAgape.codigo_bunker_cliente) {
        await db.query(
            `UPDATE public.factura_cuentas_corrientes
             SET estado = 'ACTIVA'
             WHERE UPPER(TRIM(codigo_bunker_cliente)) = UPPER(TRIM($1))
               AND estado <> 'ACTIVA'`,
            [nodoAgape.codigo_bunker_cliente]
        );
    }

    // Verificación de seguridad: cliente_operativo_id no debe colisionar jamás con filas legacy prohibidas (incluido 723 / Romina B2B)
    if (nodoAgape.cliente_operativo_id) {
        const cliRes = await db.query(
            `SELECT id, cliente_id FROM public.clientes WHERE id = $1 LIMIT 1`,
            [Number(nodoAgape.cliente_operativo_id)]
        );
        const legNum = Number(cliRes.rows[0]?.cliente_id || 0);
        if (AGAPE_CLIENTES_LEGACY_PROHIBIDOS.has(legNum)) {
            throw new Error(`Colisión crítica detectada en Ágape: cliente_operativo_id apunta a cliente legacy prohibido (${legNum}).`);
        }
    }

    // 4. Vincular y publicar catálogo inicial en nodos_ofertas_gestor al 30% (solo en alta inicial o si tiene 0 publicadas)
    const conteoOfertasPre = await db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
         FROM public.nodos_ofertas_gestor
         WHERE nodo_id = $1`,
        [nodoAgape.id]
    );
    let totalOfertas = Number(conteoOfertasPre.rows[0]?.total || 0);
    let ofertasPublicadas = Number(conteoOfertasPre.rows[0]?.publicadas || 0);
    let ofertasPublicadasNuevas = 0;

    if (creadoEnEstaCorrida || ofertasPublicadas === 0) {
        const catRes = await db.query(
            `SELECT id, precio_base_nodo_final
             FROM public.nodos_articulos_catalogo
             WHERE activo = true
               AND COALESCE(precio_base_nodo_final, 0) > 0
             ORDER BY id ASC`
        );
        const margenInicial = 30.00;
        for (const cat of catRes.rows) {
            const base = Number(cat.precio_base_nodo_final || 0);
            const calcOf = nodosService.calcularPrecioYGananciaNetaOfertaNodo({
                costoBaseLamda: base,
                margenPct: margenInicial,
                ivaPct: nodoAgape.alicuota_iva_margen_pct ?? 21,
                iibbPct: nodoAgape.alicuota_iibb_margen_pct ?? 4,
                modo: 'margen'
            });
            const insOf = await db.query(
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
                    ganancia_unitaria_gestor = EXCLUDED.ganancia_unitaria_gestor
                 RETURNING id`,
                [nodoAgape.id, cat.id, base, margenInicial, calcOf.precio_tienda, calcOf.ganancia_neta_nodo]
            );
            if (insOf.rowCount > 0) ofertasPublicadasNuevas += 1;
        }

        const postRes = await db.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [nodoAgape.id]
        );
        totalOfertas = Number(postRes.rows[0]?.total || 0);
        ofertasPublicadas = Number(postRes.rows[0]?.publicadas || 0);
    }

    // 5. Ingesta idempotente del video promocional (master musicalizado si existe, o base muda mientras tanto)
    let videoIngestado = false;
    const vidCfg = (nodoAgape.config_video_bienvenida && typeof nodoAgape.config_video_bienvenida === 'object')
        ? nodoAgape.config_video_bienvenida
        : {};
    const mediaDir = nodosFotosService.obtenerDirectorioMediaNodos();
    const candidatosVideo = [
        path.join(mediaDir, 'videos-bienvenida', 'agape', 'agape-bienvenida-master.mp4'),
        path.join(__dirname, '..', 'assets', 'videos', 'agape-bienvenida-master.mp4'),
        path.join(mediaDir, 'videos-bienvenida', 'agape', 'agape-bienvenida-mudo.mp4'),
        path.join(__dirname, '..', 'assets', 'videos', 'agape-bienvenida-mudo.mp4')
    ];
    const videoPath = candidatosVideo.find(p => fs.existsSync(p)) || null;
    if (vidCfg.tiene_video !== true && videoPath) {
        const cfgVidNueva = await nodosFotosService.subirOIngestarVideoBienvenidaNodo({
            nodoId: Number(nodoAgape.id),
            tempFilePath: videoPath,
            preservarArchivoOrigen: true,
            activo: true,
            mostrarEnTienda: true,
            habilitarEnDifusion: true,
            etiquetaBoton: 'Ver presentación'
        });
        nodoAgape.config_video_bienvenida = cfgVidNueva;
        videoIngestado = true;
    }

    const [ccAgapeRes, cliLegacyRominaRes] = await Promise.all([
        nodoAgape.codigo_bunker_cliente
            ? db.query(
                `SELECT id, codigo_bunker_cliente, nombre_cuenta, saldo, estado
                 FROM public.factura_cuentas_corrientes
                 WHERE codigo_bunker_cliente = $1
                 LIMIT 1`,
                [nodoAgape.codigo_bunker_cliente]
            )
            : Promise.resolve({ rows: [] }),
        db.query(
            `SELECT id, cliente_id, lista_precios, nombre, apellido
             FROM public.clientes
             WHERE cliente_id = 723
             LIMIT 1`
        )
    ]);

    const publicHost = String(process.env.NODOS_PUBLIC_BASE_URL || 'https://tienda.lamdaser.com').replace(/\/+$/, '');
    const resultado = {
        ok: true,
        created: creadoEnEstaCorrida,
        nodo_id: Number(nodoAgape.id),
        codigo_nodo: nodoAgape.codigo_nodo,
        slug: nodoAgape.slug,
        perfil_operativo: nodoAgape.perfil_operativo || 'LOCALES',
        codigo_bunker_cliente: nodoAgape.codigo_bunker_cliente,
        codigo_bunker_cliente_madre: nodoAgape.codigo_bunker_cliente_madre,
        usar_cuenta_madre_unificada: Boolean(nodoAgape.usar_cuenta_madre_unificada),
        usa_cuenta_compartida: Boolean(nodoAgape.usa_cuenta_compartida),
        cuenta_corriente_agape: ccAgapeRes.rows[0] || null,
        cliente_b2b_romina_intacto: cliLegacyRominaRes.rows[0] || null,
        lista_precio_bunker_id: Number(nodoAgape.lista_precio_bunker_id || 8),
        margen_gestor_default_pct: Number(nodoAgape.margen_gestor_default_pct || 30),
        bloquear_efectivo_gestor: Boolean(nodoAgape.modulos_activos?.bloquear_efectivo_gestor),
        cobro_efectivo_entrega: Boolean(nodoAgape.cobro_efectivo_entrega),
        config_empaque: nodoAgape.config_empaque || null,
        config_ventanas_corte: nodoAgape.config_ventanas_corte || [],
        ofertas_publicadas_nuevas: ofertasPublicadasNuevas,
        ofertas_total: totalOfertas,
        ofertas_publicadas: ofertasPublicadas,
        video_ingestado: videoIngestado,
        tiene_video: Boolean(nodoAgape.config_video_bienvenida?.tiene_video),
        gestor_token: nodoAgape.gestor_token,
        urls: {
            tienda: `${publicHost}/tienda/agape`,
            gestor: `${publicHost}/gestor/agape?t=${encodeURIComponent(nodoAgape.gestor_token || '')}`
        }
    };

    if (logActivo) {
        console.log(`✅ [PROVISION-AGAPE] Verificado (creado=${creadoEnEstaCorrida}, id=${resultado.nodo_id}, cod=${resultado.codigo_nodo}, cta=${resultado.codigo_bunker_cliente}, unificada=${resultado.usar_cuenta_madre_unificada}, ofertas=${ofertasPublicadas}/${totalOfertas}, bloquear_efvo=${resultado.bloquear_efectivo_gestor}, video=${resultado.tiene_video})`);
    }

    return resultado;
}

if (require.main === module) {
    provisionarNodoAgape({ log: true })
        .then((res) => {
            console.log(JSON.stringify(res, null, 2));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ [PROVISION-AGAPE] Error:', err);
            process.exit(1);
        });
}

module.exports = {
    provisionarNodoAgape,
    AGAPE_TITULAR_CODIGO,
    AGAPE_VENTANAS_CORTE,
    AGAPE_CONFIG_RETIRO_LOCAL
};
