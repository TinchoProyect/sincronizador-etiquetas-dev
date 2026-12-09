#!/usr/bin/env node
'use strict';

/**
 * Rutina Idempotente de Aprovisionamiento del Nodo Pulpha (`NODO-005`, `slug = 'pulpha'`)
 * --------------------------------------------------------------------------------------
 * - Independencia contable y económica total respecto a `CB-0038` (Martín Ignacio Serrano):
 *     * `usar_cuenta_madre_unificada = false`: todo débito, crédito y liquidación del Nodo
 *       opera exclusivamente en su propia Cuenta Corriente independiente (`CB-NODO-005`,
 *       estado `ACTIVA` en `public.factura_cuentas_corrientes`).
 *     * `usa_cuenta_compartida = false` + alias Marca Blanca por defecto (`PULPHA.LA.PLATA`),
 *       100% editable desde Panel Gestor / Admin.
 *     * Crea fila operativa propia en `public.clientes` (`cliente_id >= 9001`), evitando
 *       cualquier colisión con filas legacy `441 / 608 / 619`.
 * - Vincula `Pulpha` a `RUTA_JUEVES_LP` en modo `SOLO_RUTA_LOCAL` ($0 Sin cargo, corte
 *   Miércoles 10:00 hs, entrega "Jueves de 09:00 a 16:00 hs", 0 dependencia Zipnova).
 * - Publica catálogo inicial activo en Lista 8 (`Lista Base Nodos Barriales`) con margen
 *   `28%` y retención interna `21% IVA + 4% IIBB` solo al crearse o si tenía 0 publicadas.
 * - En corridas posteriores respeta intactos todos los ajustes comerciales del gestor/admin.
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const db = require('../config/database');
const nodosService = require('../services/nodosBarrialesService');
const nodosFotosService = require('../services/nodosFotosService');
const RutasMaestrasModel = require('../../logistica/models/rutasMaestrasModel');

const PULPHA_TITULAR_CODIGO = 'CB-0038';
const PULPHA_CLIENTES_LEGACY_PROHIBIDOS = new Set([441, 608, 619]);

const PULPHA_VENTANAS_CORTE = [
    {
        dia_entrega: 'Jueves',
        cierre_dia: 'Miércoles',
        cierre_hora: '10:00',
        ventana_retiro: 'Jueves de 09:00 a 16:00 hs'
    }
];

async function provisionarNodoPulpha(opciones = {}) {
    const logActivo = opciones.log !== false;
    await nodosService.asegurarEsquemaNodosBarriales({ sembrarDemo: false });
    await RutasMaestrasModel.asegurarEsquema().catch(() => {});

    // 1. Verificar existencia previa de `pulpha`
    const existenteRes = await db.query(
        `SELECT id, codigo_nodo, slug, nombre_marca, gestor_nombre, gestor_token,
                bunker_cliente_id, codigo_bunker_cliente, cliente_operativo_id,
                cliente_madre_bunker_id, codigo_bunker_cliente_madre,
                usar_cuenta_madre_unificada, usa_cuenta_compartida,
                lista_precio_bunker_id, cuenta_bancaria_id, alias_bancario_display,
                alicuota_iva_margen_pct, alicuota_iibb_margen_pct, modo_vidriera_tienda,
                COALESCE(config_video_bienvenida, '{}'::jsonb) AS config_video_bienvenida,
                activo
         FROM public.nodos_maestro
         WHERE LOWER(slug) = 'pulpha'
         LIMIT 1`
    );

    let nodoPulpha = existenteRes.rows[0] || null;
    let creadoEnEstaCorrida = false;

    if (!nodoPulpha) {
        // Resolver titular por código determinista ('CB-0038') sin IDs hardcodeados
        const titularRes = await db.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, whatsapp_facturas
             FROM public.bunker_clientes
             WHERE UPPER(TRIM(codigo_bunker_cliente)) = UPPER($1)
             LIMIT 1`,
            [PULPHA_TITULAR_CODIGO]
        );
        if (titularRes.rows.length === 0) {
            const msg = `Titular '${PULPHA_TITULAR_CODIGO}' aún no existe en public.bunker_clientes; se omite alta automática de Pulpha.`;
            if (logActivo) console.warn(`⚠️ [PROVISION-PULPHA] ${msg}`);
            return {
                ok: false,
                skipped: true,
                reason: 'CLIENTE_TITULAR_NO_ENCONTRADO',
                codigo_bunker_titular: PULPHA_TITULAR_CODIGO
            };
        }
        const titular = titularRes.rows[0];

        // Resolver Lista 8 (Lista Base Nodos Barriales)
        const listaRes = await db.query(
            `SELECT id FROM public.bunker_listas_precios
             WHERE id = 8 OR canal_comercial = 'NODOS' OR LOWER(nombre) LIKE '%nodos barriales%'
             ORDER BY CASE WHEN id = 8 THEN 0 ELSE 1 END, id ASC
             LIMIT 1`
        );
        if (listaRes.rows.length === 0) {
            throw new Error('No se encontró Lista Base Nodos Barriales (lista 8) en public.bunker_listas_precios.');
        }
        const listaNodosId = Number(listaRes.rows[0].id);

        // Resolver código de nodo libre (preferencia NODO-005 si no está ocupado)
        let codigoNodoDeseado = 'NODO-005';
        const chkCod = await db.query(
            `SELECT id FROM public.nodos_maestro WHERE UPPER(codigo_nodo) = UPPER($1) LIMIT 1`,
            [codigoNodoDeseado]
        );
        if (chkCod.rows.length > 0) {
            codigoNodoDeseado = '';
        }

        // Cuenta recaudadora base (para CBU/banco/titular iniciales, preservando alias Marca Blanca propio)
        const cfgCanalRes = await db.query(
            `SELECT cuenta_bancaria_id, banco_recaudador, cbu_recaudador, titular_recaudador, cuil_recaudador, numero_cuenta_recaudador
             FROM public.nodos_configuracion_canal
             WHERE id = 1
             LIMIT 1`
        );
        const cfgCanal = cfgCanalRes.rows[0] || {};

        const zebraDataUrl = nodosService.leerLogoZebraPulphaDataUrl();
        const modulosRedes = {
            ...nodosService.obtenerPresetModulosActivos('REDES'),
            ruta_local_captura_abierta: true
        };
        const dicTextosPulpha = {
            ...nodosService.obtenerPresetDiccionarioTextosNodo('REDES'),
            subtitulo_catalogo: 'FRUTOS SECOS Y SALUDABLES'
        };
        const temaVisualPulpha = nodosService.enriquecerTemaVisualConVersionAssets(
            nodosService.TEMA_VISUAL_PULPHA_OFICIAL
        );
        const tokenPreferido = String(process.env.PULPHA_GESTOR_TOKEN || '').trim();

        nodoPulpha = await nodosService.guardarNodoMaestro({
            codigo_nodo: codigoNodoDeseado,
            slug: 'pulpha',
            nombre_marca: 'Pulpha',
            bajada_marca: 'Alimentos Saludables · Envíos en Gran La Plata',
            subtitulo_marca: 'Frutos Secos · Granolas · Snacks · Envíos a domicilio sin cargo',
            gestor_nombre: 'Martín Serrano',
            gestor_telefono: '5492216615746',
            gestor_email: '',
            barrio_zona: 'Gran La Plata',
            direccion_retiro: '',
            cliente_madre_bunker_id: Number(titular.id),
            codigo_bunker_cliente_madre: titular.codigo_bunker_cliente,
            usar_cuenta_madre_unificada: false,
            usa_cuenta_compartida: false,
            cuenta_bancaria_id: cfgCanal.cuenta_bancaria_id || 1,
            banco_display: cfgCanal.banco_recaudador || 'Banco Galicia',
            alias_bancario_display: 'PULPHA.LA.PLATA',
            cbu_display: cfgCanal.cbu_recaudador || '0070373230004007844141',
            titular_display: 'Martín Ignacio Serrano',
            cuil_display: cfgCanal.cuil_recaudador || '23-24892174-9',
            numero_cuenta_display: cfgCanal.numero_cuenta_recaudador || '400784413734',
            lista_precio_bunker_id: listaNodosId,
            perfil_operativo: 'REDES',
            modulos_activos: modulosRedes,
            config_paqueteria: {
                ...nodosService.obtenerConfigPaqueteriaDefault(),
                cobertura_nacional_activa: false,
                envio_gratis_activo: false,
                envio_gratis_desde_monto: 0
            },
            diccionario_textos: dicTextosPulpha,
            config_perfil_publico: {
                nombre_contacto_tienda: 'Equipo Pulpha',
                whatsapp_activo_modo: 'BASE'
            },
            permitir_retiro_nodo: false,
            permitir_reparto_propio: false,
            permitir_envio_barrial: false,
            permitir_encomienda: true,
            permitir_transferencia: true,
            cobro_efectivo_entrega: false,
            mostrar_ingredientes_tienda: true,
            cargo_envio_barrial: 0,
            margen_gestor_default_pct: 35,
            alicuota_iva_margen_pct: 21,
            alicuota_iibb_margen_pct: 4,
            config_ventanas_corte: PULPHA_VENTANAS_CORTE,
            color_primario: '#6E4D8B',
            logo_original_base64: zebraDataUrl,
            logo_zpl_config: nodosService.LOGO_ZPL_CONFIG_PULPHA_OFICIAL,
            tema_visual: temaVisualPulpha,
            gestor_token: tokenPreferido,
            config_empaque: {
                modalidad: 'LAMDA_ESTANDAR',
                insumo_id: 199,
                criterio_cobro: 'FIJO_PRUDENCIAL',
                costo_unitario_neto: 300,
                alicuota_iva_pct: 21
            }
        });

        // Fijar campos bancarios no cubiertos por INSERT base de guardarNodoMaestro y asegurar independencia total
        await db.query(
            `UPDATE public.nodos_maestro
             SET banco_display = $2,
                 cuil_display = $3,
                 numero_cuenta_display = $4,
                 usar_cuenta_madre_unificada = false,
                 usa_cuenta_compartida = false,
                 config_empaque = CASE
                     WHEN config_empaque IS NULL OR config_empaque = '{}'::jsonb
                         THEN '{"modalidad":"LAMDA_ESTANDAR","insumo_id":199,"criterio_cobro":"FIJO_PRUDENCIAL","costo_unitario_neto":300,"alicuota_iva_pct":21}'::jsonb
                     ELSE config_empaque
                 END,
                 updated_at = NOW()
             WHERE id = $1`,
            [
                nodoPulpha.id,
                cfgCanal.banco_recaudador || 'Banco Galicia',
                cfgCanal.cuil_recaudador || '23-24892174-9',
                cfgCanal.numero_cuenta_recaudador || '400784413734'
            ]
        );

        // Blindaje contable: asegurar que su subcuenta propia CB-NODO-xxx quede ACTIVA (jamás unificada)
        if (nodoPulpha.codigo_bunker_cliente) {
            await db.query(
                `UPDATE public.factura_cuentas_corrientes
                 SET estado = 'ACTIVA',
                     actualizada_en = NOW()
                 WHERE codigo_bunker_cliente = $1`,
                [nodoPulpha.codigo_bunker_cliente]
            );
        }

        // Blindaje de Lista 8 en bunker_cliente_listas_precios para su propia ficha CB-NODO-xxx (sin tocar CB-0038)
        if (nodoPulpha.bunker_cliente_id) {
            const chkLstBc = await db.query(
                `SELECT 1 FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1 LIMIT 1`,
                [Number(nodoPulpha.bunker_cliente_id)]
            );
            if (chkLstBc.rows.length === 0) {
                await db.query(
                    `INSERT INTO public.bunker_cliente_listas_precios (bunker_cliente_id, bunker_lista_precio_id)
                     VALUES ($1, $2)`,
                    [Number(nodoPulpha.bunker_cliente_id), listaNodosId]
                );
            }
        }

        creadoEnEstaCorrida = true;
    } else if (nodoPulpha.activo === false && opciones.reactivarSiInactivo === true) {
        const updAct = await db.query(
            `UPDATE public.nodos_maestro SET activo = true, updated_at = NOW() WHERE id = $1 RETURNING *`,
            [nodoPulpha.id]
        );
        nodoPulpha = updAct.rows[0];
    }

    // Asegurar default de config_empaque solo si está vacío (preserva configuraciones editadas)
    await db.query(
        `UPDATE public.nodos_maestro
         SET config_empaque = '{"modalidad":"LAMDA_ESTANDAR","insumo_id":199,"criterio_cobro":"FIJO_PRUDENCIAL","costo_unitario_neto":300,"alicuota_iva_pct":21}'::jsonb,
             updated_at = NOW()
         WHERE id = $1
           AND (config_empaque IS NULL OR config_empaque = '{}'::jsonb OR NULLIF(BTRIM(COALESCE(config_empaque->>'modalidad', '')), '') IS NULL)`,
        [nodoPulpha.id]
    ).catch(() => {});

    // 2. Verificación de seguridad: cliente_operativo_id no debe colisionar jamás con filas legacy 441 / 608 / 619
    if (nodoPulpha.cliente_operativo_id) {
        const cliRes = await db.query(
            `SELECT id, cliente_id FROM public.clientes WHERE id = $1 LIMIT 1`,
            [Number(nodoPulpha.cliente_operativo_id)]
        );
        const legNum = Number(cliRes.rows[0]?.cliente_id || 0);
        if (PULPHA_CLIENTES_LEGACY_PROHIBIDOS.has(legNum)) {
            throw new Error(`Colisión crítica detectada en Pulpha: cliente_operativo_id apunta a cliente legacy prohibido (${legNum}).`);
        }
    }

    // 3. Vincular y publicar catálogo inicial en nodos_ofertas_gestor (solo en alta inicial o si tiene 0 publicadas)
    const conteoOfertasPre = await db.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
         FROM public.nodos_ofertas_gestor
         WHERE nodo_id = $1`,
        [nodoPulpha.id]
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
        const margenInicial = 35.00;
        for (const cat of catRes.rows) {
            const base = Number(cat.precio_base_nodo_final || 0);
            const calcOf = nodosService.calcularPrecioYGananciaNetaOfertaNodo({
                costoBaseLamda: base,
                margenPct: margenInicial,
                ivaPct: nodoPulpha.alicuota_iva_margen_pct ?? 21,
                iibbPct: nodoPulpha.alicuota_iibb_margen_pct ?? 4,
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
                [nodoPulpha.id, cat.id, base, margenInicial, calcOf.precio_tienda, calcOf.ganancia_neta_nodo]
            );
            if (insOf.rowCount > 0) ofertasPublicadasNuevas += 1;
        }

        const postRes = await db.query(
            `SELECT COUNT(*)::int AS total,
                    COUNT(*) FILTER (WHERE publicado_tienda = true)::int AS publicadas
             FROM public.nodos_ofertas_gestor
             WHERE nodo_id = $1`,
            [nodoPulpha.id]
        );
        totalOfertas = Number(postRes.rows[0]?.total || 0);
        ofertasPublicadas = Number(postRes.rows[0]?.publicadas || 0);
    }

    // 4. Vincular de forma idempotente a `RUTA_JUEVES_LP` en modo SOLO_RUTA_LOCAL ($0 Sin cargo)
    let rutaJuevesVinculada = false;
    let rutaJuevesLinkId = null;
    const rutaJuevRes = await db.query(
        `SELECT id FROM public.logistica_rutas_maestras WHERE codigo = 'RUTA_JUEVES_LP' LIMIT 1`
    );
    if (rutaJuevRes.rows.length > 0) {
        const rutaJuevesId = Number(rutaJuevRes.rows[0].id);
        const linkExistRes = await db.query(
            `SELECT id FROM public.logistica_rutas_maestras_nodos
             WHERE ruta_maestra_id = $1 AND nodo_id = $2
             LIMIT 1`,
            [rutaJuevesId, nodoPulpha.id]
        );
        if (linkExistRes.rows.length === 0) {
            const linkNuevo = await RutasMaestrasModel.vincularNodoARuta(rutaJuevesId, {
                nodo_id: Number(nodoPulpha.id),
                autorizado_lamda: true,
                activo_nodo: true,
                modo_coexistencia_postal: 'SOLO_RUTA_LOCAL',
                tarifa_neta_override: 0,
                envio_gratis_desde_override: 0,
                prioridad: 10
            });
            rutaJuevesLinkId = Number(linkNuevo.id);
            rutaJuevesVinculada = true;
        } else {
            rutaJuevesLinkId = Number(linkExistRes.rows[0].id);
        }
    } else if (logActivo) {
        console.warn('⚠️ [PROVISION-PULPHA] RUTA_JUEVES_LP aún no existe; se omite vínculo automático de ruta.');
    }

    // 5. Ingesta idempotente del video promocional MP4 si el nodo aún no tiene video cargado
    let videoIngestado = false;
    const vidCfg = (nodoPulpha.config_video_bienvenida && typeof nodoPulpha.config_video_bienvenida === 'object')
        ? nodoPulpha.config_video_bienvenida
        : {};
    const mediaDir = nodosFotosService.obtenerDirectorioMediaNodos();
    const candidatosVideo = [
        path.join(mediaDir, 'videos-bienvenida', 'pulpha', 'pulpha-bienvenida-master.mp4'),
        path.join(__dirname, '..', 'assets', 'videos', 'pulpha-bienvenida-master.mp4')
    ];
    const masterVideoPath = candidatosVideo.find(p => fs.existsSync(p)) || null;
    if (vidCfg.tiene_video !== true && masterVideoPath) {
        const cfgVidNueva = await nodosFotosService.subirOIngestarVideoBienvenidaNodo({
            nodoId: Number(nodoPulpha.id),
            tempFilePath: masterVideoPath,
            preservarArchivoOrigen: true,
            activo: true,
            mostrarEnTienda: true,
            habilitarEnDifusion: true,
            etiquetaBoton: 'Ver presentación'
        });
        nodoPulpha.config_video_bienvenida = cfgVidNueva;
        videoIngestado = true;
    }

    const ccPulphaRes = nodoPulpha.codigo_bunker_cliente
        ? await db.query(
            `SELECT id, codigo_bunker_cliente, nombre_cuenta, saldo, estado
             FROM public.factura_cuentas_corrientes
             WHERE codigo_bunker_cliente = $1
             LIMIT 1`,
            [nodoPulpha.codigo_bunker_cliente]
        )
        : { rows: [] };

    const publicHost = String(process.env.NODOS_PUBLIC_BASE_URL || 'https://tienda.lamdaser.com').replace(/\/+$/, '');
    const resultado = {
        ok: true,
        created: creadoEnEstaCorrida,
        nodo_id: Number(nodoPulpha.id),
        codigo_nodo: nodoPulpha.codigo_nodo,
        slug: nodoPulpha.slug,
        perfil_operativo: nodoPulpha.perfil_operativo || 'REDES',
        codigo_bunker_cliente: nodoPulpha.codigo_bunker_cliente,
        codigo_bunker_cliente_madre: nodoPulpha.codigo_bunker_cliente_madre,
        usar_cuenta_madre_unificada: Boolean(nodoPulpha.usar_cuenta_madre_unificada),
        usa_cuenta_compartida: Boolean(nodoPulpha.usa_cuenta_compartida),
        cuenta_corriente_pulpha: ccPulphaRes.rows[0] || null,
        lista_precio_bunker_id: Number(nodoPulpha.lista_precio_bunker_id || 8),
        alias_bancario_display: nodoPulpha.alias_bancario_display,
        ofertas_publicadas_nuevas: ofertasPublicadasNuevas,
        ofertas_total: totalOfertas,
        ofertas_publicadas: ofertasPublicadas,
        ruta_jueves_link_id: rutaJuevesLinkId,
        ruta_jueves_vinculada_ahora: rutaJuevesVinculada,
        video_ingestado: videoIngestado,
        tiene_video: Boolean(nodoPulpha.config_video_bienvenida?.tiene_video),
        gestor_token: nodoPulpha.gestor_token,
        urls: {
            tienda: `${publicHost}/tienda/pulpha`,
            gestor: `${publicHost}/gestor/pulpha?t=${encodeURIComponent(nodoPulpha.gestor_token || '')}`
        }
    };

    if (logActivo) {
        console.log(`✅ [PROVISION-PULPHA] Verificado (creado=${creadoEnEstaCorrida}, id=${resultado.nodo_id}, cta=${resultado.codigo_bunker_cliente}, unificada=${resultado.usar_cuenta_madre_unificada}, ofertas=${ofertasPublicadas}/${totalOfertas}, ruta_jueves_link=${rutaJuevesLinkId}, video=${resultado.tiene_video})`);
    }

    return resultado;
}

if (require.main === module) {
    provisionarNodoPulpha({ log: true })
        .then((res) => {
            console.log(JSON.stringify(res, null, 2));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ [PROVISION-PULPHA] Error:', err);
            process.exit(1);
        });
}

module.exports = {
    provisionarNodoPulpha,
    PULPHA_TITULAR_CODIGO,
    PULPHA_VENTANAS_CORTE
};
