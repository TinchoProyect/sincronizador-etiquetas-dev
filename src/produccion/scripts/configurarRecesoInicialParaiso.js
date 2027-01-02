#!/usr/bin/env node
'use strict';

/**
 * Precarga Única e Idempotente de Receso por Vacaciones — Tienda Paraíso
 * ----------------------------------------------------------------------
 * Configura por única vez el receso de Paraíso desde el 01/01/2027 hasta el
 * lunes 18/01/2027 (motivo: VACACIONES), controlado por sello único en
 * `public.nodos_configuracion_canal.migraciones_puntuales_aplicadas`.
 *
 * Una vez aplicada, futuras ejecuciones NO pisan modificaciones ni
 * desactivaciones posteriores hechas por Matías desde el panel del gestor.
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });

const db = require('../config/database');
const { asegurarEsquemaEtapa20Nodos } = require('../migrations/asegurarEsquemaEtapa20Nodos');

const MIGRACION_KEY = 'receso_vacaciones_paraiso_ene2027_v1';
const MIGRACION_KEY_V2 = 'receso_vacaciones_paraiso_diferido_ene2027_v2';
const CONFIG_RECESO_PARAISO = Object.freeze({
    activo: true,
    modo_operacion: 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA',
    motivo_tipo: 'VACACIONES',
    motivo_personalizado: '',
    fecha_inicio: '2027-01-01',
    fecha_reapertura: '2027-01-18',
    mensaje_personalizado: ''
});

async function configurarRecesoInicialParaiso(opciones = {}) {
    const logActivo = opciones.log !== false;
    const force = Boolean(opciones.force);

    await asegurarEsquemaEtapa20Nodos(null, { log: false });

    // Asegurar columna de sello único (fast-path read-only)
    const colSello = await db.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'nodos_configuracion_canal'
           AND column_name = 'migraciones_puntuales_aplicadas'
         LIMIT 1`
    );
    if (colSello.rowCount === 0) {
        await db.query(
            `ALTER TABLE public.nodos_configuracion_canal
             ADD COLUMN IF NOT EXISTS migraciones_puntuales_aplicadas JSONB NOT NULL DEFAULT '{}'::jsonb`
        );
    }

    await db.query(
        `INSERT INTO public.nodos_configuracion_canal (
            id, cuenta_bancaria_id, banco_recaudador, alias_recaudador, cbu_recaudador, titular_recaudador
        )
        SELECT
            1, NULL, 'Banco Galicia', 'LAMDA.SER.MARTIN', '0070373230004007844141', 'Martín Ignacio Serrano'
        WHERE NOT EXISTS (
            SELECT 1 FROM public.nodos_configuracion_canal WHERE id = 1
        )`
    );

    const checkRes = await db.query(
        `SELECT migraciones_puntuales_aplicadas ->> $1 AS aplicada_v1_at,
                migraciones_puntuales_aplicadas ->> $2 AS aplicada_v2_at
         FROM public.nodos_configuracion_canal
         WHERE id = 1`,
        [MIGRACION_KEY, MIGRACION_KEY_V2]
    );
    const aplicadaV1At = checkRes.rows[0]?.aplicada_v1_at || null;
    const aplicadaV2At = checkRes.rows[0]?.aplicada_v2_at || null;

    if (aplicadaV1At && aplicadaV2At && !force) {
        if (logActivo) {
            console.log(`ℹ️ [RECESO-PARAISO] Ya aplicada previamente v1 (${aplicadaV1At}) / v2 (${aplicadaV2At}). Sin cambios.`);
        }
        return {
            ok: true,
            ya_aplicada: true,
            migracion_key: MIGRACION_KEY,
            migracion_key_v2: MIGRACION_KEY_V2,
            aplicada_at: aplicadaV2At
        };
    }

    const parRes = await db.query(
        `SELECT id, slug, nombre_marca, COALESCE(config_receso, '{}'::jsonb) AS config_receso
         FROM public.nodos_maestro
         WHERE LOWER(slug) = 'paraiso'
         LIMIT 1`
    );

    let actualizado = false;
    if (parRes.rowCount > 0) {
        const row = parRes.rows[0];
        const cfgActual = (row.config_receso && typeof row.config_receso === 'object') ? row.config_receso : {};
        const estaVacia = Object.keys(cfgActual).length === 0;
        const esInicialV1SinModo = Boolean(
            cfgActual.activo === true &&
            cfgActual.fecha_reapertura === '2027-01-18' &&
            !cfgActual.modo_operacion
        );
        if (estaVacia || esInicialV1SinModo || force) {
            const nuevaCfg = estaVacia || force
                ? CONFIG_RECESO_PARAISO
                : { ...cfgActual, modo_operacion: 'RECIBIR_PEDIDOS_DIFERIR_ENTREGA' };
            await db.query(
                `UPDATE public.nodos_maestro
                 SET config_receso = $1::jsonb,
                     updated_at = NOW()
                 WHERE id = $2`,
                [JSON.stringify(nuevaCfg), row.id]
            );
            actualizado = true;
            if (logActivo) {
                console.log('✅ [RECESO-PARAISO] Receso por vacaciones actualizado a RECIBIR_PEDIDOS_DIFERIR_ENTREGA (2027-01-01 -> 2027-01-18, primera entrega jue 21/01).');
            }
        } else if (logActivo) {
            console.log('ℹ️ [RECESO-PARAISO] Paraíso ya tenía config_receso personalizada. Se preserva sin sobrescribir.');
        }
    } else if (logActivo) {
        console.warn('⚠️ [RECESO-PARAISO] Nodo paraiso no encontrado.');
    }

    await db.query(
        `UPDATE public.nodos_configuracion_canal
         SET migraciones_puntuales_aplicadas = COALESCE(migraciones_puntuales_aplicadas, '{}'::jsonb)
             || CASE WHEN $3::boolean THEN '{}'::jsonb ELSE jsonb_build_object($1::text, to_jsonb(NOW()::text)) END
             || jsonb_build_object($2::text, to_jsonb(NOW()::text)),
             updated_at = NOW()
         WHERE id = 1`,
        [MIGRACION_KEY, MIGRACION_KEY_V2, Boolean(aplicadaV1At)]
    );

    return {
        ok: true,
        ya_aplicada: false,
        migracion_key: MIGRACION_KEY,
        migracion_key_v2: MIGRACION_KEY_V2,
        actualizado,
        config_receso: actualizado ? CONFIG_RECESO_PARAISO : null
    };
}

if (require.main === module) {
    const force = process.argv.includes('--force');
    configurarRecesoInicialParaiso({ log: true, force })
        .then((res) => {
            console.log(JSON.stringify(res, null, 2));
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ [RECESO-PARAISO] Error:', err);
            process.exit(1);
        });
}

module.exports = {
    MIGRACION_KEY,
    MIGRACION_KEY_V2,
    CONFIG_RECESO_PARAISO,
    configurarRecesoInicialParaiso
};
