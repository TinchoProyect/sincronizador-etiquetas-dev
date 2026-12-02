'use strict';

require('dotenv').config();
const { Pool } = require('pg');
const { asegurarEsquemaEtapa6Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa6Nodos');

/**
 * Mapa determinista por SKU para poblar `public.nodos_articulos_catalogo.nombre_vidriera_base`
 * con nombres amigables B2C en español comercial limpio para consumidor final.
 *
 * REGLA N° 0 (B2B intacto):
 * - Jamás modifica `public.bunker_articulos.descripcion_generada` ni listas mayoristas.
 * - Jamás sobrescribe `public.nodos_ofertas_gestor.nombre_vidriera_personalizado` de ningún Nodo.
 */
const MAPA_NOMBRES_VIDRIERA_BASE = {
    // Granolas y Barritas propias LAMDA
    'GSX200G': 'Granola Granas de Sol x 200g',
    'GSX500G': 'Granola Granas de Sol x 500g',
    'GSX1': 'Granola Granas de Sol x 1kg',
    'GDFX200G': 'Granola Granas de Flor x 200g',
    'GDFX500G': 'Granola Granas de Flor x 500g',
    'GDFX1': 'Granola Granas de Flor x 1kg',
    'BF3X50': 'Barritas Energéticas Pack x 3 (50g)',
    'BF5X50': 'Barritas Energéticas Pack x 5 (50g)',
    'BF24X50': 'Barritas Energéticas Caja x 24 (50g)',

    // Mixes de Frutos Secos
    'MFSPx300': 'Mix de Frutos Secos Premium x 300g',
    'MFSPx500': 'Mix de Frutos Secos Premium x 500g',
    'MFSPX1': 'Mix de Frutos Secos Premium x 1kg',
    'MFSTx300': 'Mix de Frutos Secos Tropical x 300g',
    'MFSTx1': 'Mix de Frutos Secos Tropical x 1kg',
    'MCTX300': 'Mix de Frutos Secos Color Tropical x 300g',
    'MFSX300G': 'Mix de Frutos Secos con Pasas x 300g',
    'MFSx1': 'Mix de Frutos Secos con Pasas x 1kg',
    'MFSSPx1': 'Mix de Frutos Secos sin Pasas x 1kg',

    // Almendras, Castañas, Maní, Nueces, Pistachos
    'APN25/27X150G': 'Almendras Peladas x 150g',
    'APN25/27X500G': 'Almendras Peladas x 500g',
    'APN1x1': 'Almendras Peladas x 1kg',
    'EMB-AFZYRL': 'Almendras Peladas Grandes x 1kg',
    'ATySx150': 'Almendras Peladas Tostadas y Saladas x 150g',
    'ATYSX1': 'Almendras Peladas Tostadas y Saladas x 1kg',
    'ATX150': 'Almendras Tostadas x 150g',
    'ATX1': 'Almendras Tostadas x 1kg',
    'CCW4X500G': 'Castañas de Cajú x 500g',
    'CCW4x1k': 'Castañas de Cajú x 1kg',
    'CCTX1': 'Castañas de Cajú Tostadas x 1kg',
    'CCTSx150': 'Castañas de Cajú Tostadas y Saladas x 150g',
    'EMB-IZP49Q': 'Castañas de Cajú Tostadas y Saladas x 1kg',
    'MCVX500G': 'Maní Virginia con Cáscara x 500g',
    'NMECHAMX200G': 'Nuez Pelada Mariposa Extra Light x 200g',
    'NMECHAMX500G': 'Nuez Pelada Mariposa Extra Light x 500g',
    'NMBEX1K': 'Nuez Pelada Mariposa Extra Light x 1kg',
    'NPMX1': 'Nuez Pecán Mariposa x 1kg',
    'PTSX150G': 'Pistacho con Cáscara Tostado y Salado x 150g',
    'PTSX500G': 'Pistacho con Cáscara Tostado y Salado x 500g',
    'PPCXK': 'Pistacho Pelado Natural x 1kg',

    // Harinas, Legumbres, Frutas Disecadas, Repostería, Snacks
    'HASPX500G': 'Harina de Almendra sin Piel x 500g',
    'HASPx1': 'Harina de Almendra sin Piel x 1kg',
    'HACPX1': 'Harina de Almendra con Piel x 1kg',
    'EMB-IIVL86': 'Maíz Frito Barbacoa x 250g',
    'EMB-W8QB6Y': 'Maíz Frito Mostaza y Miel x 250g',
    'DTX2': 'Damasco Turco x 1kg',
    'DIMx1': 'Dátil Medjoul con Carozo Israel x 1kg',
    'EMB-ONZLKK': 'Dátil Sayer sin Carozo Irán x 1kg',
    'ADPX200G': 'Pasas de Arándanos x 200g',
    'EMB-Y5ZHVZ': 'Lenteja Roja Turca x 500g',
    'FGCX1K': 'Cerezas Glaseadas x 1kg',
    'EMB-601GSR': 'Jengibre Glaseado en Cubos x 1kg',
    'FGKx1K': 'Kiwi Glaseado en Rodajas x 1kg',

    // Semillas (sin prefijo SEM + tildes)
    'SAAX1': 'Amapola Azul x 1kg',
    'EMB-JYS9SJ': 'Chía Gris x 1kg',
    'EMB-BFBA8P': 'Girasol x 1kg',
    'SLX1': 'Lino x 1kg',
    'QRX1': 'Quinoa x 1kg',
    'SBx1': 'Sésamo Blanco x 1kg',
    'SNx1': 'Sésamo Negro x 1kg',
    'SZAX5': 'Zapallo A x 1kg',
    'SZAAX500G': 'Zapallo AA x 500g',
    'SZAAX1': 'Zapallo AA x 1kg',

    // Ajustes ortográficos/tildes limpios en Nivel 2
    'AAIX500G': 'Avena Arrollada Instantánea x 500g',
    'AAIX1': 'Avena Arrollada Instantánea x 1kg',
    'AYX500G': 'Arroz Integral Yamaní x 500g',
    'AYX1': 'Arroz Integral Yamaní x 1kg',
    'MPX500G': 'Maíz Pisingallo x 500g',
    'MPX1': 'Maíz Pisingallo x 1kg',
    'AMX500G': 'Azúcar Mascabo x 500g',
    'AMX1': 'Azúcar Mascabo x 1kg',
    'ARBX500G': 'Azúcar Orgánica Rubia x 500g',
    'ARBX1': 'Azúcar Orgánica Rubia x 1kg',
    'PNX500G': 'Porotos Negros x 500g',
    'PNX1': 'Porotos Negros x 1kg',
    'MRSSGX250G': 'Maní Repelado sin Sal x 250g',
    'MRSSGX500G': 'Maní Repelado sin Sal x 500g',
    'MRSX250G': 'Maní Repelado Salado x 250g',
    'MRSX500G': 'Maní Repelado Salado x 500g',
    'SNIX250G': 'Sésamo Integral x 250g',
    'SNIX500G': 'Sésamo Integral x 500g'
};

async function normalizarNombresVidrieraBaseNodos(client) {
    const skus = Object.keys(MAPA_NOMBRES_VIDRIERA_BASE);
    let actualizados = 0;
    const faltantes = [];

    for (const sku of skus) {
        const nombreLimpio = MAPA_NOMBRES_VIDRIERA_BASE[sku];
        const res = await client.query(
            `UPDATE public.nodos_articulos_catalogo
             SET nombre_vidriera_base = $2,
                 updated_at = NOW()
             WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1))
               AND COALESCE(nombre_vidriera_base, '') IS DISTINCT FROM $2
             RETURNING id, sku_nodo`,
            [sku, nombreLimpio]
        );
        if (res.rowCount > 0) {
            actualizados += res.rowCount;
        } else {
            const existsRes = await client.query(
                `SELECT id FROM public.nodos_articulos_catalogo WHERE UPPER(BTRIM(sku_nodo)) = UPPER(BTRIM($1)) LIMIT 1`,
                [sku]
            );
            if (existsRes.rows.length === 0) {
                faltantes.push(sku);
            }
        }
    }

    return {
        total_mapa: skus.length,
        actualizados,
        faltantes
    };
}

async function aplicarHerenciaZapalloYModoParaiso(client) {
    // 1) Vincular ANCLA_PRINCIPAL de 'zapallo' (familia_id = 2) reutilizando biblioteca_imagen_id = 32
    let zapalloAnclaRes = { inserted: false, already_exists: false };
    const chkZap = await client.query(
        `SELECT id FROM public.lamda_imagenes_base
         WHERE activo = true
           AND tipo_ancla = 'ANCLA_PRINCIPAL'
           AND familia_id = 2
           AND articulo_principal_norm = 'zapallo'
         LIMIT 1`
    );
    if (chkZap.rows.length > 0) {
        zapalloAnclaRes = { inserted: false, already_exists: true, id: chkZap.rows[0].id };
    } else {
        const bibRes = await client.query(
            `SELECT id, foto_id, url, url_original, width, height, bytes, origen_tipo, origen_foto_lote_id
             FROM public.lamda_imagenes_base
             WHERE id = 32 AND activo = true
             LIMIT 1`
        );
        if (bibRes.rows.length > 0) {
            const b = bibRes.rows[0];
            const ins = await client.query(
                `INSERT INTO public.lamda_imagenes_base (
                    tipo_ancla, familia_id, articulo_principal_norm, biblioteca_imagen_id,
                    foto_id, url, url_original, width, height, bytes,
                    origen_tipo, origen_foto_lote_id, titulo_referencia, activo, created_at, updated_at
                 ) VALUES (
                    'ANCLA_PRINCIPAL', 2, 'zapallo', $1,
                    $2, $3, $4, $5, $6, $7,
                    $8, $9, 'Zapallo', true, NOW(), NOW()
                 )
                 RETURNING id`,
                [b.biblioteca_imagen_id || b.id, b.foto_id, b.url, b.url_original, b.width, b.height, b.bytes, b.origen_tipo, b.origen_foto_lote_id]
            );
            zapalloAnclaRes = { inserted: true, already_exists: false, id: ins.rows[0]?.id };
        }
    }

    // 2) Cambiar Paraíso (id = 1) a modo_vidriera_tienda = 'PORTADAS' y registrar og_share en tema_visual.logos
    const nodoRes = await client.query(
        `UPDATE public.nodos_maestro
         SET modo_vidriera_tienda = 'PORTADAS',
             tema_visual = jsonb_set(
                 COALESCE(tema_visual, '{}'::jsonb),
                 '{logos,og_share}',
                 to_jsonb('/img/nodos/paraiso/paraiso-og-share.png'::text),
                 true
             ),
             updated_at = NOW()
         WHERE id = 1 AND LOWER(slug) = 'paraiso'
         RETURNING id, slug, modo_vidriera_tienda, tema_visual->'logos'->>'og_share' AS og_share`
    );

    return {
        zapallo_ancla: zapalloAnclaRes,
        paraiso: nodoRes.rows[0] || null
    };
}

if (require.main === module) {
    (async () => {
        const dbName = process.env.DB_NAME || 'etiquetas_pruebas';
        const pool = new Pool({
            user: process.env.DB_USER || 'postgres',
            host: process.env.DB_HOST || 'localhost',
            database: dbName,
            password: process.env.DB_PASSWORD || 'taKionga',
            port: Number(process.env.DB_PORT || 5432)
        });
        const client = await pool.connect();
        try {
            await asegurarEsquemaEtapa6Nodos(client);
            await client.query('BEGIN');
            const normRes = await normalizarNombresVidrieraBaseNodos(client);
            const et2Res = await aplicarHerenciaZapalloYModoParaiso(client);
            await client.query('COMMIT');
            console.log(JSON.stringify({ ok: true, db: dbName, normalizacion: normRes, mejoras_etapa2: et2Res }, null, 2));
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            console.error('❌ Error:', err);
            process.exitCode = 1;
        } finally {
            client.release();
            await pool.end();
        }
    })();
}

module.exports = {
    MAPA_NOMBRES_VIDRIERA_BASE,
    normalizarNombresVidrieraBaseNodos,
    aplicarHerenciaZapalloYModoParaiso
};
