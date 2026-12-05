#!/usr/bin/env node
'use strict';

/**
 * Rutina Idempotente de Aprovisionamiento del Nodo Kiosco Avenida (`NODO-004`, `slug = 'kiosco-avenida'`, perfil `LOCALES`)
 * -----------------------------------------------------------------------------------------------------------------------
 * Reglas de idempotencia seguras para Laboratorio (`etiquetas_pruebas`) y Producción (`etiquetas`):
 * 1. Busca primero al titular (`LENCINA, ZUNILDA VERONICA`, `CB-0069`, `lomas_soft_id = '0766'`, CUIT `27246502426`)
 *    en `public.bunker_clientes`. Si ya existe (Producción Cloud), lo reutiliza 100% sin duplicar cliente ni alterar su
 *    lista B2B (`Gastronomicos`), corrigiendo de forma idempotente únicamente el typo telefónico / localidad en domicilio.
 *    Si aún no existe (Laboratorio `etiquetas_pruebas`), espeja limpiamente `CB-0069` (`0766`) + `clientes_domicilios`
 *    + vínculo B2B a Lista `Gastronomicos` + `Cuenta Principal` (`$ 0,00`).
 * 2. Vincula `NODO-004` mediante `cliente_madre_bunker_id` + `codigo_bunker_cliente_madre = 'CB-0069'` con
 *    `usar_cuenta_madre_unificada = true` (subcuenta `CB-NODO-004` archivada `ARCHIVADA_UNIFICADA` y en Lista 8).
 * 3. Al crear el nodo por primera vez, fija `modo_vidriera_tienda = 'CUADRICULA'`, publica todo el catálogo activo
 *    de `public.nodos_articulos_catalogo` con margen inicial `28.00%` e ingesta el video promocional MP4.
 *    En corridas posteriores respeta intactos todos los ajustes comerciales del nodo/gestor.
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const db = require('../config/database');
const nodosService = require('../services/nodosBarrialesService');
const nodosFotosService = require('../services/nodosFotosService');

const KIOSCO_AVENIDA_TITULAR_CANONICO = {
    codigo_bunker_cliente: 'CB-0069',
    lomas_soft_id: '0766',
    lomas_soft_num: 766,
    cliente_nombre: 'LENCINA, ZUNILDA VERONICA',
    razon_social: 'LENCINA, ZUNILDA VERONICA',
    cuit_digitos: '27246502426',
    condicion_iva: 'Responsable Inscripto',
    domicilio_fiscal: '12 E/ 511 Y 512 2073',
    provincia: 'BUENOS AIRES',
    categoria_monotributo: 'N/A',
    actividad_principal: 'VENTA AL POR MENOR EN KIOSCOS, POLIRRUBROS Y COMERCIOS NO ESPECIALIZADOS N.C.P.',
    whatsapp_facturas: JSON.stringify([{
        id: 'cont_mx7qu9oo_tt0n',
        numero: '5492216208218',
        nombre: 'Vero',
        cargo: 'Titular',
        enviar_alerta: true,
        default_factura: true
    }]),
    telefono_digitos: '5492216208218',
    telefono_display: '+54 9 221 620-8218',
    domicilio_alias: 'Kiosco Avenida',
    direccion_corta: 'Av. 19 N° 426 (e/ 40 y 41)',
    direccion_completa: 'Av. 19 N° 426 e/ 40 y 41, B1902 La Plata',
    localidad: 'La Plata',
    provincia_domicilio: 'Buenos Aires',
    codigo_postal: '1902',
    latitud: -34.91885142,
    longitud: -57.97148746
};

const KIOSCO_AVENIDA_CONFIG_RETIRO_LOCAL = {
    nombre_punto: 'Kiosco Avenida',
    direccion_corta: 'Av. 19 N° 426 (e/ 40 y 41)',
    direccion_completa: 'Av. 19 N° 426 e/ 40 y 41, B1902 La Plata',
    dias_atencion: 'Lunes a Domingo',
    horario_atencion: '09:00 a 21:00 hs',
    horarios_franjas: [
        { dias: 'Lunes a Viernes', horario: '09:00 a 21:00 hs' },
        { dias: 'Sábados', horario: '09:00 a 21:00 hs' },
        { dias: 'Domingos', horario: '09:00 a 21:00 hs' }
    ],
    referencias_mostrador: 'Retirá por el mostrador de Kiosco Avenida presentando el QR o código de tu pedido.',
    mostrar_mapa_link: true,
    abastecimiento_dias_label: 'Martes y Viernes'
};

const KIOSCO_AVENIDA_VENTANAS_CORTE = [
    {
        dia_entrega: 'Martes',
        cierre_dia: 'Lunes',
        cierre_hora: '14:00',
        ventana_retiro: 'Todos los días de 09:00 a 21:00 hs'
    },
    {
        dia_entrega: 'Viernes',
        cierre_dia: 'Jueves',
        cierre_hora: '14:00',
        ventana_retiro: 'Todos los días de 09:00 a 21:00 hs'
    }
];

async function asegurarClienteMadreKioscoAvenidaEnBunker() {
    // 1. Buscar primero por CB-0069, lomas_soft_id = 0766 / 766 o CUIT 27246502426
    const existBunker = await db.query(
        `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, cuit_cuil, whatsapp_facturas
         FROM public.bunker_clientes
         WHERE UPPER(BTRIM(codigo_bunker_cliente)) = $1
            OR LTRIM(REGEXP_REPLACE(COALESCE(lomas_soft_id::text, ''), '[^0-9]', '', 'g'), '0') = '766'
            OR REGEXP_REPLACE(COALESCE(cuit_cuil, ''), '[^0-9]', '', 'g') = $2
         ORDER BY
            CASE WHEN UPPER(BTRIM(codigo_bunker_cliente)) = $1 THEN 0
                 WHEN LTRIM(REGEXP_REPLACE(COALESCE(lomas_soft_id::text, ''), '[^0-9]', '', 'g'), '0') = '766' THEN 1
                 ELSE 2 END,
            id ASC
         LIMIT 1`,
        [KIOSCO_AVENIDA_TITULAR_CANONICO.codigo_bunker_cliente, KIOSCO_AVENIDA_TITULAR_CANONICO.cuit_digitos]
    );

    let clienteBunker = existBunker.rows[0] || null;
    let creadoTitular = false;

    if (!clienteBunker) {
        const insCli = await db.query(
            `INSERT INTO public.bunker_clientes (
                codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id,
                cuit_cuil, condicion_iva, domicilio_fiscal, provincia, estado_clave,
                categoria_monotributo, actividad_principal, whatsapp_facturas,
                canal_envio_preferido, preferencia_facturacion, salvavidas_modo, created_at, updated_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACTIVO',$9,$10,$11,'whatsapp','PREGUNTAR','ACTIVO',NOW(),NOW())
             RETURNING id, codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id, cuit_cuil, whatsapp_facturas`,
            [
                KIOSCO_AVENIDA_TITULAR_CANONICO.codigo_bunker_cliente,
                KIOSCO_AVENIDA_TITULAR_CANONICO.cliente_nombre,
                KIOSCO_AVENIDA_TITULAR_CANONICO.razon_social,
                KIOSCO_AVENIDA_TITULAR_CANONICO.lomas_soft_id,
                KIOSCO_AVENIDA_TITULAR_CANONICO.cuit_digitos,
                KIOSCO_AVENIDA_TITULAR_CANONICO.condicion_iva,
                KIOSCO_AVENIDA_TITULAR_CANONICO.domicilio_fiscal,
                KIOSCO_AVENIDA_TITULAR_CANONICO.provincia,
                KIOSCO_AVENIDA_TITULAR_CANONICO.categoria_monotributo,
                KIOSCO_AVENIDA_TITULAR_CANONICO.actividad_principal,
                KIOSCO_AVENIDA_TITULAR_CANONICO.whatsapp_facturas
            ]
        );
        clienteBunker = insCli.rows[0];
        creadoTitular = true;
    }

    // 2. Asegurar registro en public.clientes para lomas_soft_id 766 si no existe
    let legacyCliRes = await db.query(
        `SELECT id, cliente_id FROM public.clientes WHERE cliente_id = $1 ORDER BY id ASC LIMIT 1`,
        [KIOSCO_AVENIDA_TITULAR_CANONICO.lomas_soft_num]
    );
    let legacyClienteIdPk = legacyCliRes.rows[0]?.id || null;
    if (!legacyClienteIdPk) {
        const insLegacy = await db.query(
            `INSERT INTO public.clientes (
                cliente_id, nombre, condicion_iva, cuit, celular, domicilio, provincia,
                modalidad_default, preferencia_facturacion, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'REPARTO', 'PREGUNTAR', NOW(), NOW())
             RETURNING id, cliente_id`,
            [
                KIOSCO_AVENIDA_TITULAR_CANONICO.lomas_soft_num,
                KIOSCO_AVENIDA_TITULAR_CANONICO.cliente_nombre,
                KIOSCO_AVENIDA_TITULAR_CANONICO.condicion_iva,
                KIOSCO_AVENIDA_TITULAR_CANONICO.cuit_digitos,
                KIOSCO_AVENIDA_TITULAR_CANONICO.telefono_digitos,
                KIOSCO_AVENIDA_TITULAR_CANONICO.domicilio_fiscal,
                KIOSCO_AVENIDA_TITULAR_CANONICO.provincia
            ]
        );
        legacyClienteIdPk = insLegacy.rows[0].id;
    }

    // 3. Asegurar y sanear domicilio de Kiosco Avenida en public.clientes_domicilios (typo telefónico / localidad / provincia)
    const domRes = await db.query(
        `SELECT id, alias, direccion, localidad, provincia, codigo_postal, telefono_contacto, latitud, longitud
         FROM public.clientes_domicilios
         WHERE bunker_cliente_id = $1
            OR ($2::int IS NOT NULL AND id_cliente = $2::int)
         ORDER BY COALESCE(es_predeterminado, false) DESC, id ASC
         LIMIT 1`,
        [Number(clienteBunker.id), legacyClienteIdPk ? Number(legacyClienteIdPk) : null]
    );

    if (domRes.rows.length === 0) {
        await db.query(
            `INSERT INTO public.clientes_domicilios (
                id_cliente, bunker_cliente_id, alias, direccion, localidad, provincia, codigo_postal,
                latitud, longitud, telefono_contacto, es_predeterminado, activo, coordenadas_validadas,
                origen_carga, fecha_creacion, fecha_modificacion, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true, true, true, 'INTERNO', NOW(), NOW(), NOW())`,
            [
                legacyClienteIdPk,
                Number(clienteBunker.id),
                KIOSCO_AVENIDA_TITULAR_CANONICO.domicilio_alias,
                KIOSCO_AVENIDA_TITULAR_CANONICO.direccion_corta,
                KIOSCO_AVENIDA_TITULAR_CANONICO.localidad,
                KIOSCO_AVENIDA_TITULAR_CANONICO.provincia_domicilio,
                KIOSCO_AVENIDA_TITULAR_CANONICO.codigo_postal,
                KIOSCO_AVENIDA_TITULAR_CANONICO.latitud,
                KIOSCO_AVENIDA_TITULAR_CANONICO.longitud,
                KIOSCO_AVENIDA_TITULAR_CANONICO.telefono_display
            ]
        );
    } else {
        const d = domRes.rows[0];
        const telActual = String(d.telefono_contacto || '').trim();
        const telCorregido = (!telActual || telActual.includes('(922)') || telActual.includes('9221'))
            ? KIOSCO_AVENIDA_TITULAR_CANONICO.telefono_display
            : telActual;
        const locFinal = String(d.localidad || '').trim() || KIOSCO_AVENIDA_TITULAR_CANONICO.localidad;
        const provFinal = String(d.provincia || '').trim() || KIOSCO_AVENIDA_TITULAR_CANONICO.provincia_domicilio;
        const dirActual = String(d.direccion || '').trim();
        const dirFinal = (!dirActual || /^19\s*e\/\s*40\s*y\s*41$/i.test(dirActual))
            ? KIOSCO_AVENIDA_TITULAR_CANONICO.direccion_corta
            : dirActual;
        const cpActual = String(d.codigo_postal || '').trim();
        const cpFinal = (!cpActual || cpActual === '1900')
            ? KIOSCO_AVENIDA_TITULAR_CANONICO.codigo_postal
            : cpActual;

        if (
            telCorregido !== telActual ||
            locFinal !== String(d.localidad || '') ||
            provFinal !== String(d.provincia || '') ||
            dirFinal !== dirActual ||
            cpFinal !== cpActual
        ) {
            await db.query(
                `UPDATE public.clientes_domicilios
                 SET telefono_contacto = $2,
                     localidad = $3,
                     provincia = $4,
                     direccion = $5,
                     codigo_postal = $6,
                     fecha_modificacion = NOW()
                 WHERE id = $1`,
                [d.id, telCorregido, locFinal, provFinal, dirFinal, cpFinal]
            );
        }
    }

    // 4. Asegurar asignación B2B a Lista Gastronomicos si el cliente aún no tiene ninguna lista asignada
    const listasActuales = await db.query(
        `SELECT id, bunker_lista_precio_id FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1 LIMIT 1`,
        [Number(clienteBunker.id)]
    );
    if (listasActuales.rows.length === 0) {
        const listaGastro = await db.query(
            `SELECT id FROM public.bunker_listas_precios
             WHERE (LOWER(nombre) LIKE 'gastronomic%' OR id = 7)
               AND COALESCE(canal_comercial, 'MAYORISTA') = 'MAYORISTA'
             ORDER BY CASE WHEN id = 7 THEN 0 ELSE 1 END, id ASC
             LIMIT 1`
        );
        if (listaGastro.rows.length > 0) {
            await db.query(
                `INSERT INTO public.bunker_cliente_listas_precios (bunker_cliente_id, bunker_lista_precio_id)
                 VALUES ($1, $2)`,
                [Number(clienteBunker.id), Number(listaGastro.rows[0].id)]
            );
        }
    }

    // 5. Asegurar Cuenta Principal activa en factura_cuentas_corrientes (sin modificar saldos existentes)
    const chkCc = await db.query(
        `SELECT id FROM public.factura_cuentas_corrientes
         WHERE codigo_bunker_cliente = $1 AND nombre_cuenta = 'Cuenta Principal'
         LIMIT 1`,
        [clienteBunker.codigo_bunker_cliente]
    );
    if (chkCc.rows.length === 0) {
        await db.query(
            `INSERT INTO public.factura_cuentas_corrientes (
                codigo_bunker_cliente, nombre_cuenta, moneda, saldo, estado, creada_en, actualizada_en, saldo_apertura
             ) VALUES ($1, 'Cuenta Principal', 'ARS', 0, 'ACTIVA', NOW(), NOW(), 0)`,
            [clienteBunker.codigo_bunker_cliente]
        );
    }

    return { clienteBunker, creadoTitular };
}

async function provisionarNodoKioscoAvenida(opciones = {}) {
    const logActivo = opciones.log !== false;
    await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });

    const { clienteBunker, creadoTitular } = await asegurarClienteMadreKioscoAvenidaEnBunker();

    const existenteRes = await db.query(
        `SELECT id, codigo_nodo, slug, nombre_marca, gestor_nombre, gestor_token,
                bunker_cliente_id, codigo_bunker_cliente, cliente_madre_bunker_id,
                codigo_bunker_cliente_madre, cuenta_bancaria_id, alias_bancario_display,
                alicuota_iva_margen_pct, alicuota_iibb_margen_pct, modo_vidriera_tienda,
                COALESCE(config_video_bienvenida, '{}'::jsonb) AS config_video_bienvenida,
                activo
         FROM public.nodos_maestro
         WHERE LOWER(slug) = 'kiosco-avenida'
         LIMIT 1`
    );

    let nodoKA = existenteRes.rows[0] || null;
    let creadoEnEstaCorrida = false;

    if (!nodoKA) {
        let codigoNodoDeseado = 'NODO-004';
        const chkCod = await db.query(
            `SELECT id FROM public.nodos_maestro WHERE UPPER(codigo_nodo) = UPPER($1) LIMIT 1`,
            [codigoNodoDeseado]
        );
        if (chkCod.rows.length > 0) {
            codigoNodoDeseado = '';
        }

        const cfgCanalRes = await db.query(
            `SELECT cuenta_bancaria_id FROM public.nodos_configuracion_canal WHERE id = 1 LIMIT 1`
        );
        const cfgCanal = cfgCanalRes.rows[0] || null;

        const zebraDataUrl = nodosService.leerLogoZebraKioscoAvenidaDataUrl();
        const modulosLocales = nodosService.obtenerPresetModulosActivos('LOCALES');
        const dicTextosLocales = {
            ...nodosService.obtenerPresetDiccionarioTextosNodo('LOCALES'),
            subtitulo_catalogo: 'FRUTOS SECOS Y SALUDABLES'
        };
        const temaVisualKA = nodosService.enriquecerTemaVisualConVersionAssets(
            nodosService.TEMA_VISUAL_KIOSCO_AVENIDA_OFICIAL
        );

        nodoKA = await nodosService.guardarNodoMaestro({
            codigo_nodo: codigoNodoDeseado,
            slug: 'kiosco-avenida',
            nombre_marca: 'Kiosco Avenida',
            bajada_marca: 'Alimentos Saludables · Retiro sin cargo',
            subtitulo_marca: 'Alimentos Saludables · Retiro sin cargo en Av. 19 N° 426 (e/ 40 y 41)',
            gestor_nombre: 'Vero',
            gestor_telefono: KIOSCO_AVENIDA_TITULAR_CANONICO.telefono_digitos,
            gestor_email: '',
            barrio_zona: 'La Plata',
            direccion_retiro: KIOSCO_AVENIDA_TITULAR_CANONICO.direccion_completa,
            cliente_madre_bunker_id: Number(clienteBunker.id),
            codigo_bunker_cliente_madre: clienteBunker.codigo_bunker_cliente,
            usar_cuenta_madre_unificada: true,
            usa_cuenta_compartida: true,
            cuenta_bancaria_id: cfgCanal?.cuenta_bancaria_id || null,
            perfil_operativo: 'LOCALES',
            modulos_activos: modulosLocales,
            config_retiro_local: KIOSCO_AVENIDA_CONFIG_RETIRO_LOCAL,
            diccionario_textos: dicTextosLocales,
            permitir_retiro_nodo: true,
            permitir_reparto_propio: false,
            permitir_envio_barrial: false,
            permitir_encomienda: false,
            permitir_transferencia: true,
            cobro_efectivo_entrega: false,
            mostrar_ingredientes_tienda: true,
            cargo_envio_barrial: 0,
            margen_gestor_default_pct: 28,
            config_ventanas_corte: KIOSCO_AVENIDA_VENTANAS_CORTE,
            color_primario: '#1B4332',
            latitud: KIOSCO_AVENIDA_TITULAR_CANONICO.latitud,
            longitud: KIOSCO_AVENIDA_TITULAR_CANONICO.longitud,
            logo_original_base64: zebraDataUrl,
            logo_zpl_config: nodosService.LOGO_ZPL_CONFIG_KIOSCO_AVENIDA_OFICIAL,
            tema_visual: temaVisualKA
        });

        // Fijar modo_vidriera_tienda = 'CUADRICULA' solo en creación inicial (guardarNodoMaestro inserta 'PORTADAS')
        await db.query(
            `UPDATE public.nodos_maestro
             SET modo_vidriera_tienda = 'CUADRICULA',
                 updated_at = NOW()
             WHERE id = $1`,
            [nodoKA.id]
        );
        nodoKA.modo_vidriera_tienda = 'CUADRICULA';
        creadoEnEstaCorrida = true;
    } else if (nodoKA.activo === false && opciones.reactivarSiInactivo === true) {
        const updAct = await db.query(
            `UPDATE public.nodos_maestro SET activo = true, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [nodoKA.id]
        );
        nodoKA = updAct.rows[0];
    }

    // Publicar todo el catálogo activo con margen inicial 28% únicamente en creación inicial (o si tenía 0 publicadas al nacer)
    const conteoOfertasPre = await db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
         FROM public.nodos_ofertas_gestor
         WHERE nodo_id = $1`,
        [nodoKA.id]
    );
    let totalOfertas = Number(conteoOfertasPre.rows[0]?.total || 0);
    let ofertasPublicadas = Number(conteoOfertasPre.rows[0]?.publicadas || 0);
    let ofertasPublicadasNuevas = 0;

    if (creadoEnEstaCorrida || totalOfertas === 0) {
        const catRes = await db.query(
            `SELECT id, precio_base_nodo_final
             FROM public.nodos_articulos_catalogo
             WHERE activo = true
               AND COALESCE(precio_base_nodo_final, 0) > 0
             ORDER BY id ASC`
        );
        const margenInicial = 28.00;
        for (const cat of catRes.rows) {
            const base = Number(cat.precio_base_nodo_final || 0);
            const calcOf = nodosService.calcularPrecioYGananciaNetaOfertaNodo({
                costoBaseLamda: base,
                margenPct: margenInicial,
                ivaPct: nodoKA.alicuota_iva_margen_pct ?? 21,
                iibbPct: nodoKA.alicuota_iibb_margen_pct ?? 4,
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
                [nodoKA.id, cat.id, base, margenInicial, calcOf.precio_tienda, calcOf.ganancia_neta_nodo]
            );
            if (insOf.rowCount > 0) ofertasPublicadasNuevas += 1;
        }

        const postRes = await db.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [nodoKA.id]
        );
        totalOfertas = Number(postRes.rows[0]?.total || 0);
        ofertasPublicadas = Number(postRes.rows[0]?.publicadas || 0);
    }

    // Ingesta idempotente del video promocional MP4 si el nodo todavía no tiene video cargado
    let videoIngestado = false;
    const vidCfg = (nodoKA.config_video_bienvenida && typeof nodoKA.config_video_bienvenida === 'object')
        ? nodoKA.config_video_bienvenida
        : {};
    const masterVideoPath = path.join(__dirname, '..', 'assets', 'videos', 'kiosco-avenida-bienvenida-master.mp4');
    if (vidCfg.tiene_video !== true && fs.existsSync(masterVideoPath)) {
        const cfgVidNueva = await nodosFotosService.subirOIngestarVideoBienvenidaNodo({
            nodoId: Number(nodoKA.id),
            tempFilePath: masterVideoPath,
            preservarArchivoOrigen: true,
            activo: true,
            mostrarEnTienda: true,
            habilitarEnDifusion: true,
            etiquetaBoton: 'Ver presentación'
        });
        nodoKA.config_video_bienvenida = cfgVidNueva;
        videoIngestado = true;
    }

    const publicHost = String(process.env.NODOS_PUBLIC_BASE_URL || 'https://tienda.lamdaser.com').replace(/\/+$/, '');
    const resultado = {
        ok: true,
        created: creadoEnEstaCorrida,
        titular_bunker_creado: creadoTitular,
        cliente_madre_bunker_id: Number(clienteBunker.id),
        codigo_bunker_cliente_madre: clienteBunker.codigo_bunker_cliente,
        nodo_id: Number(nodoKA.id),
        codigo_nodo: nodoKA.codigo_nodo,
        slug: nodoKA.slug,
        perfil_operativo: 'LOCALES',
        modo_vidriera_tienda: nodoKA.modo_vidriera_tienda || 'CUADRICULA',
        codigo_bunker_cliente: nodoKA.codigo_bunker_cliente,
        ofertas_publicadas_nuevas: ofertasPublicadasNuevas,
        ofertas_total: totalOfertas,
        ofertas_publicadas: ofertasPublicadas,
        video_ingestado: videoIngestado,
        tiene_video: Boolean(nodoKA.config_video_bienvenida?.tiene_video),
        gestor_token: nodoKA.gestor_token,
        urls: {
            tienda: `${publicHost}/tienda/kiosco-avenida`,
            gestor: `${publicHost}/gestor/kiosco-avenida?t=${encodeURIComponent(nodoKA.gestor_token || '')}`
        }
    };

    if (logActivo) {
        console.log(`✅ [PROVISION-KIOSCO-AVENIDA] Verificado (creado=${creadoEnEstaCorrida}, titular_nuevo=${creadoTitular}, id=${resultado.nodo_id}, madre=${resultado.codigo_bunker_cliente_madre}, ofertas=${ofertasPublicadas}/${totalOfertas}, video=${resultado.tiene_video})`);
    }

    return resultado;
}

if (require.main === module) {
    provisionarNodoKioscoAvenida({ log: true })
        .then((res) => {
            console.log(JSON.stringify(res, null, 2));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ [PROVISION-KIOSCO-AVENIDA] Error:', err);
            process.exit(1);
        });
}

module.exports = {
    provisionarNodoKioscoAvenida,
    asegurarClienteMadreKioscoAvenidaEnBunker,
    KIOSCO_AVENIDA_TITULAR_CANONICO,
    KIOSCO_AVENIDA_CONFIG_RETIRO_LOCAL
};
