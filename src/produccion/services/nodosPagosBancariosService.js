'use strict';

/**
 * ============================================================================
 * SERVICIO DE COBROS POR TRANSFERENCIA BANCARIA (BANCO GALICIA),
 * AVISOS DECLARATIVOS EN TRAMOS Y CONCILIADOR BANCARIO HÍBRIDO DE NODOS
 * ============================================================================
 * - Fuente única de cobro oficial: Banco Galicia (`LAMDA.SER.MARTIN` / CBU `0070373230004007844141` /
 *   Titular `Martín Ignacio Serrano` / CUIL `23-24892174-9` / Cuenta `400784413734`),
 *   vinculada a `public.fin_cuentas_bancarias` y `public.nodos_configuracion_canal (id = 1)`.
 * - Separa estrictamente la pista declarativa del comprador (`public.nodos_pedidos_avisos_pago`)
 *   de la acreditación empírica real en extracto bancario (`public.nodos_pedidos_cobros_banco` <-> `fin_movimientos_bancarios`).
 * - Soporta relación N:M controlada:
 *     * N transferencias parciales (o de cuentas de terceros) -> 1 pedido grande.
 *     * 1 transferencia grande -> M pedidos abiertos del mismo comprador (`SUM(monto_aplicado) <= credito`).
 * - Libera mercadería a `/deposito-nodos` únicamente cuando `monto_acreditado_banco >= total_vecino`
 *   (`CONCILIADO_BANCO_LAMDA`), reasignando limpiamente el canasto en nodos vecinales si el lote original ya cerró.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const cuentasBancariasService = require('../../facturacion/services/cuentasBancariasService');
const {
    agregarReferenciaNodoADescripcion
} = require('../../shared/nodosCuentaUnificadaHelper');

let invocarGemini25Flash = null;
try {
    ({ invocarGemini25Flash } = require('../../services/whatsappAgenteHibridoLlmService'));
} catch (_) {
    invocarGemini25Flash = null;
}

const CUENTA_OFICIAL_GALICIA_DEFAULT = Object.freeze({
    banco_recaudador: 'Banco Galicia',
    banco_display: 'Banco Galicia',
    banco_fin_nombre: 'Banco de Galicia y Buenos Aires S.A.U (CUIT: 30-50000173-5)',
    alias_recaudador: 'LAMDA.SER.MARTIN',
    alias_bancario_display: 'LAMDA.SER.MARTIN',
    cbu_recaudador: '0070373230004007844141',
    cbu_display: '0070373230004007844141',
    titular_recaudador: 'Martín Ignacio Serrano',
    titular_display: 'Martín Ignacio Serrano',
    titular_fin_nombre: 'MARTIN IGNACIO SERRANO (DU Nro. 24892174)',
    tipo_cuenta_fin: 'Caja de Ahorro en Pesos (CA $)',
    cuil_recaudador: '23-24892174-9',
    cuil_display: '23-24892174-9',
    numero_cuenta_recaudador: '400784413734',
    numero_cuenta_display: '400784413734',
    solo_transferencia_bancaria: false
});

const CUENTA_SIMULADA_MODO_PRUEBA = Object.freeze({
    banco: 'Cuenta Simulada (Modo Prueba)',
    alias: 'MODO.PRUEBA.NO.TRANSFERIR',
    cbu: '0000000000000000000000',
    titular: 'SIMULACIÓN — No transferir dinero real',
    cuil: '00-00000000-0',
    numero_cuenta: '000000000000',
    es_cuenta_simulada: true
});

/**
 * Resuelve datos bancarios seguros para exposición al consumidor final.
 * Cuando el nodo o el pedido está en Modo Prueba / Simulación, jamás emite CBU/Alias/Titular reales.
 */
function resolverDatosBancariosSegurosTienda(origen = {}, cfgCanal = null) {
    const o = (origen && typeof origen === 'object') ? origen : {};
    const cfg = (cfgCanal && typeof cfgCanal === 'object') ? cfgCanal : {};
    const esSimulado = Boolean(o.modo_prueba || o.nodo_modo_prueba || o.es_simulacion || o.es_cuenta_simulada);
    if (esSimulado) {
        return { ...CUENTA_SIMULADA_MODO_PRUEBA };
    }
    return {
        banco: o.banco_display || o.banco || cfg.banco_display || cfg.banco_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.banco_display,
        alias: o.alias_bancario_display || o.alias || cfg.alias_bancario_display || cfg.alias_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.alias_bancario_display,
        cbu: o.cbu_display || o.cbu || cfg.cbu_display || cfg.cbu_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_display,
        titular: o.titular_display || o.titular || cfg.titular_display || cfg.titular_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.titular_display,
        cuil: o.cuil_display || o.cuil || cfg.cuil_display || cfg.cuil_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cuil_display,
        numero_cuenta: o.numero_cuenta_display || o.numero_cuenta || cfg.numero_cuenta_display || cfg.numero_cuenta_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_display,
        es_cuenta_simulada: false
    };
}

const MAX_COMPROBANTE_BYTES = 5 * 1024 * 1024; // 5 MB

let _esquemaPagosInicializado = false;

function marcarEsquemaPagosListo(estado = true) {
    _esquemaPagosInicializado = Boolean(estado);
}

function esModoLaboratorioPagosNodos() {
    const flagLab = String(process.env.LAMDA_MODO_LABORATORIO || process.env.MODO_LABORATORIO || '').trim().toLowerCase();
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    return flagLab === 'true' || flagLab === '1' || dbName === 'etiquetas_pruebas';
}

function obtenerDirectorioComprobantesNodos() {
    if (esModoLaboratorioPagosNodos()) {
        if (process.env.NODOS_COMPROBANTES_DIR_LAB) {
            return path.resolve(process.env.NODOS_COMPROBANTES_DIR_LAB);
        }
        return path.join(process.cwd(), 'data', 'nodos-comprobantes');
    }
    if (process.env.NODOS_COMPROBANTES_DIR) {
        return path.resolve(process.env.NODOS_COMPROBANTES_DIR);
    }
    if (process.platform === 'win32') {
        return path.join(process.cwd(), 'data', 'nodos-comprobantes');
    }
    return '/opt/lamda/nodos-comprobantes';
}

/**
 * Valida magic bytes reales del archivo subido (JPG, PNG, WEBP o PDF) y límite de 5 MB.
 */
function validarBufferComprobantePago(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error('El archivo adjunto está vacío.');
    }
    if (buffer.length > MAX_COMPROBANTE_BYTES) {
        throw new Error('El comprobante supera el tamaño máximo permitido de 5 MB.');
    }
    if (buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) {
        return { mime: 'image/jpeg', ext: '.jpg' };
    }
    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47 &&
        buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
    ) {
        return { mime: 'image/png', ext: '.png' };
    }
    if (
        buffer.length >= 12 &&
        buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
        buffer.slice(8, 12).toString('ascii') === 'WEBP'
    ) {
        return { mime: 'image/webp', ext: '.webp' };
    }
    if (buffer.length >= 5 && buffer.slice(0, 5).toString('ascii') === '%PDF-') {
        return { mime: 'application/pdf', ext: '.pdf' };
    }
    throw new Error('Formato de comprobante no admitido. Subí una imagen (JPG, PNG, WEBP) o archivo PDF de hasta 5 MB.');
}

function normalizarTextoComparacionBancaria(str = '') {
    return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizarTelefonoSimple(raw = '') {
    const digits = String(raw || '').replace(/\D+/g, '');
    if (!digits) return '';
    if (digits.startsWith('549') && digits.length >= 12) return digits;
    if (digits.startsWith('54') && digits.length >= 11) return '549' + digits.slice(2);
    if (digits.startsWith('0')) return '549' + digits.slice(1);
    if (digits.length === 10) return '549' + digits;
    return digits;
}

/**
 * Calcula similitud por tokens entre dos nombres bancarios/personales (soporta "APELLIDO, NOMBRE" vs "Nombre Apellido").
 * Retorna score entre 0 y 1.
 */
function calcularSimilitudNombresBancarios(nombreA = '', nombreB = '') {
    const normA = normalizarTextoComparacionBancaria(nombreA);
    const normB = normalizarTextoComparacionBancaria(nombreB);
    if (!normA || !normB) return 0;
    if (normA === normB) return 1;
    if (normA.length >= 5 && normB.length >= 5 && (normA.includes(normB) || normB.includes(normA))) {
        return 0.92;
    }
    const stopWords = new Set(['DE', 'DEL', 'LA', 'LAS', 'LOS', 'EL', 'Y', 'SRL', 'SA', 'SAS', 'SAU']);
    const toksA = normA.split(' ').filter(t => t.length >= 2 && !stopWords.has(t));
    const toksB = normB.split(' ').filter(t => t.length >= 2 && !stopWords.has(t));
    if (toksA.length === 0 || toksB.length === 0) return 0;

    let coincidencias = 0;
    for (const ta of toksA) {
        if (toksB.some(tb => tb === ta || (ta.length >= 4 && tb.length >= 4 && (tb.startsWith(ta) || ta.startsWith(tb))))) {
            coincidencias++;
        }
    }
    if (coincidencias === 0) return 0;
    const minLen = Math.min(toksA.length, toksB.length);
    const maxLen = Math.max(toksA.length, toksB.length);
    if (coincidencias >= 2 && coincidencias >= minLen) return 0.95;
    return Number(((coincidencias / maxLen) * 0.85 + (coincidencias / minLen) * 0.15).toFixed(3));
}

function esPedidoPagoConfirmadoNodos(ped = {}) {
    const estOp = String(ped.estado_operativo || '').toUpperCase();
    if (estOp === 'ANULADO') return false;
    const estPago = String(ped.estado_pago || '').toUpperCase();
    if (estPago === 'CONCILIADO_BANCO_LAMDA' || estPago === 'COBRADO_EFECTIVO_GESTOR' || estPago === 'CORTESIA_BONIFICADA') return true;
    if (Boolean(ped.es_cortesia)) return true;
    if (Boolean(ped.impactado_cta_cte_pago)) return true;
    return false;
}

/**
 * Compuerta diferenciada de Depósito (`/deposito-nodos` y presupuestos espejo):
 * - Pedidos en EFECTIVO: habilitados desde la confirmación (`COBRAR_EN_ENTREGA`) para que ingresen al canasto/armado
 *   y el referente retire la mercadería y cobre al repartir.
 * - Pedidos por TRANSFERENCIA: estrictamente bloqueados hasta `CONCILIADO_BANCO_LAMDA`.
 */
function esPedidoHabilitadoArmadoDepositoNodos(ped = {}) {
    const estOp = String(ped.estado_operativo || '').toUpperCase();
    const estPago = String(ped.estado_pago || '').toUpperCase();
    if (estOp === 'ANULADO' || estOp === 'PENDIENTE_APROBACION_ENVIO' || estPago === 'PENDIENTE_APROBACION_ENVIO') return false;
    if (String(ped.medio_pago || 'TRANSFERENCIA').toUpperCase() === 'EFECTIVO') return true;
    return esPedidoPagoConfirmadoNodos(ped);
}

/**
 * Ejecuta las sentencias DDL de cobros bancarios sobre el runner/client provisto por el bootstrap centralizado.
 */
async function ejecutarMigracionPagosBancariosNodos(runner = null) {
    const ownClient = !runner;
    const client = runner || await db.connect();
    try {
        // 1. Asegurar tablas base financieras si aún no las inicializó facturación (:3004)
        await client.query(`
            CREATE TABLE IF NOT EXISTS public.fin_cuentas_bancarias (
                id SERIAL PRIMARY KEY,
                banco VARCHAR(150) NOT NULL,
                titular VARCHAR(150) NOT NULL,
                tipo_cuenta VARCHAR(100) NOT NULL,
                numero_cuenta VARCHAR(50) UNIQUE NOT NULL,
                cbu VARCHAR(22) UNIQUE NOT NULL,
                alias VARCHAR(100) NOT NULL,
                saldo NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
                estado VARCHAR(20) NOT NULL DEFAULT 'ACTIVA',
                creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                actualizado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS public.fin_movimientos_bancarios (
                id SERIAL PRIMARY KEY,
                cuenta_id INTEGER NOT NULL REFERENCES public.fin_cuentas_bancarias(id) ON DELETE CASCADE,
                fecha_movimiento TIMESTAMP NOT NULL,
                concepto VARCHAR(500) NOT NULL,
                tipo_operacion VARCHAR(50) NOT NULL DEFAULT 'Otros',
                debito NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
                credito NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
                referencia VARCHAR(150),
                saldo_resultante NUMERIC(15, 2) NOT NULL DEFAULT 0.00,
                hash_dedup VARCHAR(64) UNIQUE NOT NULL,
                cuit_extraido VARCHAR(20),
                referencia_operacion VARCHAR(100),
                cliente_id INTEGER,
                estado_clasificacion VARCHAR(30) DEFAULT 'AUTO',
                metadata_adicional JSONB,
                creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // 2. Resolver o sembrar la cuenta oficial de Banco Galicia (CBU 0070373230004007844141 / Cuenta 400784413734)
        let galiciaRes = await client.query(
            `SELECT id, alias, cbu, numero_cuenta
             FROM public.fin_cuentas_bancarias
             WHERE cbu = $1 OR numero_cuenta = $2 OR UPPER(alias) = UPPER($3)
             ORDER BY id ASC
             LIMIT 1`,
            [
                CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.alias_recaudador
            ]
        );
        let galiciaCuentaId = galiciaRes.rows[0]?.id ? Number(galiciaRes.rows[0].id) : null;

        if (!galiciaCuentaId) {
            const insGal = await client.query(
                `INSERT INTO public.fin_cuentas_bancarias (
                    banco, titular, tipo_cuenta, numero_cuenta, cbu, alias, saldo, estado
                 ) VALUES ($1, $2, $3, $4, $5, $6, 0.00, 'ACTIVA')
                 ON CONFLICT (cbu) DO UPDATE SET alias = EXCLUDED.alias
                 RETURNING id`,
                [
                    CUENTA_OFICIAL_GALICIA_DEFAULT.banco_fin_nombre,
                    CUENTA_OFICIAL_GALICIA_DEFAULT.titular_fin_nombre,
                    CUENTA_OFICIAL_GALICIA_DEFAULT.tipo_cuenta_fin,
                    CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_recaudador,
                    CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_recaudador,
                    CUENTA_OFICIAL_GALICIA_DEFAULT.alias_recaudador
                ]
            );
            galiciaCuentaId = Number(insGal.rows[0].id);
        }

        // 3. Extender nodos_configuracion_canal y nodos_maestro con campos bancarios y autonomía de efectivo por tienda
        await client.query(`
            ALTER TABLE public.nodos_configuracion_canal
                ADD COLUMN IF NOT EXISTS cuil_recaudador VARCHAR(30) DEFAULT '23-24892174-9',
                ADD COLUMN IF NOT EXISTS numero_cuenta_recaudador VARCHAR(50) DEFAULT '400784413734',
                ADD COLUMN IF NOT EXISTS solo_transferencia_bancaria BOOLEAN NOT NULL DEFAULT false;

            ALTER TABLE public.nodos_configuracion_canal
                ALTER COLUMN solo_transferencia_bancaria SET DEFAULT false;

            ALTER TABLE public.nodos_maestro
                ADD COLUMN IF NOT EXISTS banco_display VARCHAR(120) DEFAULT 'Banco Galicia',
                ADD COLUMN IF NOT EXISTS cuil_display VARCHAR(30) DEFAULT '23-24892174-9',
                ADD COLUMN IF NOT EXISTS numero_cuenta_display VARCHAR(50) DEFAULT '400784413734',
                ADD COLUMN IF NOT EXISTS cobro_efectivo_entrega BOOLEAN;
        `);

        // 4. Migrar idempotentemente nodos_configuracion_canal (id = 1) hacia Banco Galicia oficial y liberar autonomía por tienda
        await client.query(
            `INSERT INTO public.nodos_configuracion_canal (
                id, cuenta_bancaria_id, banco_recaudador, alias_recaudador, cbu_recaudador,
                titular_recaudador, cuil_recaudador, numero_cuenta_recaudador, solo_transferencia_bancaria, updated_at
             ) VALUES (1, $1, $2, $3, $4, $5, $6, $7, false, NOW())
             ON CONFLICT (id) DO UPDATE SET
                cuenta_bancaria_id = COALESCE(public.nodos_configuracion_canal.cuenta_bancaria_id, EXCLUDED.cuenta_bancaria_id),
                banco_recaudador = CASE
                    WHEN public.nodos_configuracion_canal.banco_recaudador IS NULL
                      OR public.nodos_configuracion_canal.banco_recaudador ILIKE '%provisori%'
                      OR public.nodos_configuracion_canal.banco_recaudador ILIKE '%Galicia y Buenos Aires%'
                      OR public.nodos_configuracion_canal.alias_recaudador = 'pago.canasto'
                    THEN EXCLUDED.banco_recaudador
                    ELSE public.nodos_configuracion_canal.banco_recaudador
                END,
                alias_recaudador = CASE
                    WHEN public.nodos_configuracion_canal.alias_recaudador IS NULL
                      OR public.nodos_configuracion_canal.alias_recaudador = ''
                      OR public.nodos_configuracion_canal.alias_recaudador = 'pago.canasto'
                    THEN EXCLUDED.alias_recaudador
                    ELSE public.nodos_configuracion_canal.alias_recaudador
                END,
                cbu_recaudador = CASE
                    WHEN public.nodos_configuracion_canal.cbu_recaudador IS NULL
                      OR public.nodos_configuracion_canal.cbu_recaudador = ''
                      OR public.nodos_configuracion_canal.cbu_recaudador = '0000000000000000000000'
                    THEN EXCLUDED.cbu_recaudador
                    ELSE public.nodos_configuracion_canal.cbu_recaudador
                END,
                titular_recaudador = CASE
                    WHEN public.nodos_configuracion_canal.titular_recaudador IS NULL
                      OR public.nodos_configuracion_canal.titular_recaudador ILIKE '%provisori%'
                      OR public.nodos_configuracion_canal.titular_recaudador ILIKE '%canal nodos%'
                      OR public.nodos_configuracion_canal.titular_recaudador ILIKE '%DU Nro.%'
                    THEN EXCLUDED.titular_recaudador
                    ELSE public.nodos_configuracion_canal.titular_recaudador
                END,
                cuil_recaudador = COALESCE(NULLIF(TRIM(public.nodos_configuracion_canal.cuil_recaudador), ''), EXCLUDED.cuil_recaudador),
                numero_cuenta_recaudador = COALESCE(NULLIF(TRIM(public.nodos_configuracion_canal.numero_cuenta_recaudador), ''), EXCLUDED.numero_cuenta_recaudador),
                solo_transferencia_bancaria = false,
                updated_at = NOW()`,
            [
                galiciaCuentaId,
                CUENTA_OFICIAL_GALICIA_DEFAULT.banco_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.alias_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.titular_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.cuil_recaudador,
                CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_recaudador
            ]
        );

        // Inicializar una única vez cobro_efectivo_entrega cuando es NULL (VECINOS=true, REDES/LOCALES=false)
        await client.query(`
            UPDATE public.nodos_maestro
            SET cobro_efectivo_entrega = CASE
                WHEN LOWER(COALESCE(slug, '')) IN ('manso', 'moro') THEN false
                WHEN LOWER(COALESCE(slug, '')) = 'paraiso' THEN true
                WHEN modulos_activos ? 'cobro_efectivo_entrega' THEN COALESCE((modulos_activos->>'cobro_efectivo_entrega')::boolean, false)
                WHEN UPPER(COALESCE(perfil_operativo, 'VECINOS')) IN ('REDES', 'ECOMMERCE_FULFILLMENT', 'LOCALES') THEN false
                ELSE true
            END
            WHERE cobro_efectivo_entrega IS NULL;

            UPDATE public.nodos_maestro
            SET modulos_activos = jsonb_set(
                COALESCE(modulos_activos, '{}'::jsonb),
                '{cobro_efectivo_entrega}',
                to_jsonb(COALESCE(cobro_efectivo_entrega, false)),
                true
            )
            WHERE cobro_efectivo_entrega IS NOT NULL
              AND COALESCE((modulos_activos->>'cobro_efectivo_entrega')::boolean, NOT cobro_efectivo_entrega) IS DISTINCT FROM cobro_efectivo_entrega;
        `);

        // Sincronizar todos los nodos que usan la cuenta compartida del canal con la configuración vigente de id=1
        const cfgActivaRes = await client.query(`SELECT * FROM public.nodos_configuracion_canal WHERE id = 1 LIMIT 1`);
        const cfgCanal = cfgActivaRes.rows[0];
        if (cfgCanal) {
            await client.query(
                `UPDATE public.nodos_maestro
                 SET cuenta_bancaria_id = $1,
                     banco_display = $2,
                     alias_bancario_display = $3,
                     cbu_display = $4,
                     titular_display = $5,
                     cuil_display = $6,
                     numero_cuenta_display = $7
                 WHERE COALESCE(usa_cuenta_compartida, true) = true
                   AND (
                       COALESCE(alias_bancario_display, '') <> $3
                       OR COALESCE(cbu_display, '') <> $4
                       OR COALESCE(titular_display, '') <> $5
                       OR COALESCE(banco_display, '') <> $2
                       OR COALESCE(cuil_display, '') <> $6
                       OR COALESCE(numero_cuenta_display, '') <> $7
                       OR cuenta_bancaria_id IS DISTINCT FROM $1
                   )`,
                [
                    cfgCanal.cuenta_bancaria_id || galiciaCuentaId,
                    cfgCanal.banco_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.banco_recaudador,
                    cfgCanal.alias_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.alias_recaudador,
                    cfgCanal.cbu_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_recaudador,
                    cfgCanal.titular_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.titular_recaudador,
                    cfgCanal.cuil_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cuil_recaudador,
                    cfgCanal.numero_cuenta_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_recaudador
                ]
            );
        }

        // 5. Columnas resumen de pago / reclamo / recibo en nodos_pedidos_vecinos + tablas 1:N / N:M de avisos y cobros reales
        await client.query(`
            ALTER TABLE public.nodos_pedidos_vecinos
                ADD COLUMN IF NOT EXISTS monto_declarado_cliente NUMERIC(14,2) NOT NULL DEFAULT 0.00,
                ADD COLUMN IF NOT EXISTS monto_acreditado_banco NUMERIC(14,2) NOT NULL DEFAULT 0.00,
                ADD COLUMN IF NOT EXISTS cantidad_avisos_pago INTEGER NOT NULL DEFAULT 0,
                ADD COLUMN IF NOT EXISTS ultimo_aviso_pago_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS reclamo_pago_no_recibido BOOLEAN NOT NULL DEFAULT false,
                ADD COLUMN IF NOT EXISTS reclamo_pago_motivo TEXT,
                ADD COLUMN IF NOT EXISTS reclamo_pago_fecha TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS recibo_emitido_at TIMESTAMPTZ,
                ADD COLUMN IF NOT EXISTS recibo_wa_enviado BOOLEAN NOT NULL DEFAULT false,
                ADD COLUMN IF NOT EXISTS recibo_wa_detalle JSONB;

            ALTER TABLE public.nodos_alias_vecinos_aprendidos
                ADD COLUMN IF NOT EXISTS cbu_cvu_origen VARCHAR(30);

            CREATE TABLE IF NOT EXISTS public.nodos_pedidos_avisos_pago (
                id SERIAL PRIMARY KEY,
                pedido_id INTEGER NOT NULL REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE CASCADE,
                nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
                vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
                monto_informado NUMERIC(14,2) NOT NULL CHECK (monto_informado > 0),
                titular_emisor VARCHAR(180),
                es_cuenta_tercero BOOLEAN NOT NULL DEFAULT false,
                nota_cliente VARCHAR(280),
                comprobante_token VARCHAR(64),
                comprobante_filename VARCHAR(220),
                comprobante_mime VARCHAR(80),
                comprobante_bytes INTEGER,
                estado_aviso VARCHAR(32) NOT NULL DEFAULT 'INFORMADO',
                movimiento_bancario_id INTEGER REFERENCES public.fin_movimientos_bancarios(id) ON DELETE SET NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_nodos_avisos_pago_pedido
                ON public.nodos_pedidos_avisos_pago(pedido_id);
            CREATE INDEX IF NOT EXISTS idx_nodos_avisos_pago_nodo_estado
                ON public.nodos_pedidos_avisos_pago(nodo_id, estado_aviso);

            CREATE TABLE IF NOT EXISTS public.nodos_pedidos_cobros_banco (
                id SERIAL PRIMARY KEY,
                pedido_id INTEGER NOT NULL REFERENCES public.nodos_pedidos_vecinos(id) ON DELETE CASCADE,
                nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
                vecino_id INTEGER REFERENCES public.nodos_vecinos(id) ON DELETE SET NULL,
                movimiento_bancario_id INTEGER REFERENCES public.fin_movimientos_bancarios(id) ON DELETE RESTRICT,
                aviso_pago_id INTEGER REFERENCES public.nodos_pedidos_avisos_pago(id) ON DELETE SET NULL,
                monto_aplicado NUMERIC(14,2) NOT NULL CHECK (monto_aplicado > 0),
                fecha_banco TIMESTAMP,
                cuit_origen VARCHAR(24),
                cbu_origen VARCHAR(30),
                titular_banco VARCHAR(180),
                referencia_banco VARCHAR(160),
                movimiento_pago_cc_id BIGINT,
                conciliado_por VARCHAR(120) DEFAULT 'Administración LAMDA',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_nodos_cobros_banco_pedido
                ON public.nodos_pedidos_cobros_banco(pedido_id);
            CREATE INDEX IF NOT EXISTS idx_nodos_cobros_banco_mov
                ON public.nodos_pedidos_cobros_banco(movimiento_bancario_id);
            CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_cobro_pedido_mov
                ON public.nodos_pedidos_cobros_banco(pedido_id, movimiento_bancario_id)
                WHERE movimiento_bancario_id IS NOT NULL;

            CREATE TABLE IF NOT EXISTS public.nodos_vecinos_reintegros (
                id SERIAL PRIMARY KEY,
                codigo_solicitud VARCHAR(32) NOT NULL UNIQUE,
                nodo_id INTEGER NOT NULL REFERENCES public.nodos_maestro(id) ON DELETE CASCADE,
                vecino_id INTEGER NOT NULL REFERENCES public.nodos_vecinos(id) ON DELETE CASCADE,
                monto_solicitado NUMERIC(14,2) NOT NULL CHECK (monto_solicitado > 0),
                cbu_cvu_destino VARCHAR(40),
                alias_destino VARCHAR(120),
                cuit_cuil_titular VARCHAR(24),
                titular_cuenta_destino VARCHAR(180) NOT NULL,
                cbu_origen_conocido VARCHAR(40),
                cuit_origen_conocido VARCHAR(24),
                titular_origen_conocido VARCHAR(180),
                coincide_cuenta_origen BOOLEAN NOT NULL DEFAULT false,
                estado VARCHAR(24) NOT NULL DEFAULT 'PENDIENTE'
                    CHECK (estado IN ('PENDIENTE', 'COMPLETADO', 'RECHAZADO', 'CANCELADO')),
                movimiento_vecino_cc_id INTEGER REFERENCES public.nodos_vecinos_movimientos_cc(id) ON DELETE SET NULL,
                movimiento_bancario_id INTEGER REFERENCES public.fin_movimientos_bancarios(id) ON DELETE SET NULL,
                movimiento_cc_factura_id BIGINT,
                motivo_resolucion TEXT,
                resuelto_por VARCHAR(120),
                fecha_resolucion TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            );

            CREATE INDEX IF NOT EXISTS idx_nodos_vec_reint_estado
                ON public.nodos_vecinos_reintegros(estado, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_nodos_vec_reint_vecino
                ON public.nodos_vecinos_reintegros(vecino_id, estado);
            CREATE INDEX IF NOT EXISTS idx_nodos_vec_reint_mov_banco
                ON public.nodos_vecinos_reintegros(movimiento_bancario_id)
                WHERE movimiento_bancario_id IS NOT NULL;
            CREATE UNIQUE INDEX IF NOT EXISTS unq_nodos_vec_reint_pendiente
                ON public.nodos_vecinos_reintegros(vecino_id)
                WHERE estado = 'PENDIENTE';
        `);

        // Backfill idempotente: pedidos históricos que ya figuraban conciliados antes de este módulo (solo transferencias reales)
        await client.query(`
            UPDATE public.nodos_pedidos_vecinos
            SET monto_acreditado_banco = total_vecino
            WHERE (
                    UPPER(COALESCE(estado_pago, '')) = 'CONCILIADO_BANCO_LAMDA'
                    OR (
                        COALESCE(impactado_cta_cte_pago, false) = true
                        AND UPPER(COALESCE(medio_pago, 'TRANSFERENCIA')) = 'TRANSFERENCIA'
                        AND UPPER(COALESCE(estado_pago, '')) NOT IN ('COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA')
                    )
                  )
              AND COALESCE(monto_acreditado_banco, 0) = 0
              AND COALESCE(total_vecino, 0) > 0;
        `);

        try {
            fs.mkdirSync(obtenerDirectorioComprobantesNodos(), { recursive: true });
        } catch (_) {}

        _esquemaPagosInicializado = true;
    } finally {
        if (ownClient) {
            client.release();
        }
    }
}

async function asegurarEsquemaPagosBancariosNodos(runner = null, opciones = {}) {
    if (_esquemaPagosInicializado && !opciones.forzar) {
        return;
    }
    const { inicializarEsquemaEtapa1Nodos } = require('../migrations/asegurarEsquemaEtapa1Nodos');
    return inicializarEsquemaEtapa1Nodos({ forzar: Boolean(opciones && opciones.forzar), log: false });
}

async function obtenerConfiguracionBancariaCanalNodos(runner = null) {
    const q = runner || db;
    await asegurarEsquemaPagosBancariosNodos(runner);
    const res = await q.query(`SELECT * FROM public.nodos_configuracion_canal WHERE id = 1 LIMIT 1`);
    const row = res.rows[0] || {};
    return {
        id: 1,
        cuenta_bancaria_id: row.cuenta_bancaria_id ? Number(row.cuenta_bancaria_id) : 1,
        banco_recaudador: row.banco_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.banco_recaudador,
        alias_recaudador: row.alias_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.alias_recaudador,
        cbu_recaudador: row.cbu_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cbu_recaudador,
        titular_recaudador: row.titular_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.titular_recaudador,
        cuil_recaudador: row.cuil_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.cuil_recaudador,
        numero_cuenta_recaudador: row.numero_cuenta_recaudador || CUENTA_OFICIAL_GALICIA_DEFAULT.numero_cuenta_recaudador,
        solo_transferencia_bancaria: Boolean(row.solo_transferencia_bancaria === true)
    };
}

/**
 * Resuelve y valida pertenencia de un pedido para operaciones públicas del comprador en `/tienda/:slug`
 * (por `tracking_token` criptográfico, o por `codigo_pedido` + `portal_token` / `telefono` coincidente).
 */
async function _resolverPedidoAutorizadoComprador(q, slug, codigoOToken, credenciales = {}) {
    const cleanSlug = String(slug || '').trim();
    const identificador = String(codigoOToken || '').trim();
    if (!cleanSlug || !identificador) {
        const err = new Error('Identificador de pedido requerido.');
        err.statusCode = 400;
        throw err;
    }

    const trackingTokParam = String(credenciales.tracking_token || '').trim();
    const portalTokParam = String(credenciales.portal_token || '').trim();
    const telNormParam = normalizarTelefonoSimple(credenciales.telefono || credenciales.vecino_telefono || '');

    const esTokenDirecto = /^trk_[a-zA-Z0-9_-]{12,}$/i.test(identificador) || identificador.length >= 24;
    const codigoNorm = !esTokenDirecto
        ? (/^\d+$/.test(identificador)
            ? `NB-${identificador}`
            : (identificador.toUpperCase().startsWith('NB-')
                ? identificador.toUpperCase()
                : `NB-${identificador.toUpperCase().replace(/^#?NB-?/i, '')}`))
        : '';

    const res = await q.query(
        `SELECT npv.*,
                nv.portal_token AS vec_portal_token,
                nv.telefono_normalizado AS vec_tel_norm,
                nm.slug AS nm_slug, nm.slug_historico, nm.nombre_marca, nm.gestor_nombre, nm.gestor_telefono,
                nm.banco_display, nm.alias_bancario_display, nm.cbu_display, nm.titular_display,
                nm.cuil_display, nm.numero_cuenta_display, nm.activo AS nodo_activo,
                COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba
         FROM public.nodos_pedidos_vecinos npv
         JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
         LEFT JOIN public.nodos_vecinos nv ON nv.id = npv.vecino_id
         WHERE (LOWER(nm.slug) = LOWER($1) OR LOWER(COALESCE(nm.slug_historico, '')) = LOWER($1))
           AND COALESCE(nm.activo, true) = true
           AND (
               ($2 <> '' AND npv.tracking_token = $2)
               OR ($3 <> '' AND UPPER(TRIM(npv.codigo_pedido)) = $3)
           )
         ORDER BY npv.id DESC
         LIMIT 1`,
        [cleanSlug, esTokenDirecto ? identificador : trackingTokParam, codigoNorm]
    );

    if (res.rows.length === 0) {
        const err = new Error('Pedido no encontrado en esta tienda.');
        err.statusCode = 404;
        throw err;
    }

    const ped = res.rows[0];

    // Verificación estricta de pertenencia (anti-enumeración)
    const poseeTrackingValido = Boolean(
        (esTokenDirecto && ped.tracking_token && identificador === ped.tracking_token) ||
        (trackingTokParam && ped.tracking_token && trackingTokParam === ped.tracking_token)
    );
    const poseePortalValido = Boolean(
        portalTokParam && ped.vec_portal_token && portalTokParam === ped.vec_portal_token
    );
    const telPed = normalizarTelefonoSimple(ped.vec_tel_norm || ped.vecino_telefono || '');
    const poseeTelefonoValido = Boolean(
        telNormParam && telPed && telNormParam.length >= 8 && telNormParam.slice(-8) === telPed.slice(-8)
    );

    if (!poseeTrackingValido && !poseePortalValido && !poseeTelefonoValido) {
        const err = new Error('No autorizado para consultar o informar pagos de este pedido.');
        err.statusCode = 403;
        throw err;
    }

    return ped;
}

/**
 * Construye el resumen estructurado de estado de pago, avisos declarados y acreditaciones reales
 * para inyectar en Seguimiento, Mi Cuenta, Post-Checkout, Panel de Gestión y Liquidación.
 */
async function obtenerResumenPagosPorPedidosIds(pedidoIds = [], runner = null, opciones = {}) {
    const ids = Array.from(new Set((pedidoIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0)));
    const mapa = new Map();
    if (ids.length === 0) return mapa;

    const q = runner || db;
    await asegurarEsquemaPagosBancariosNodos(runner);

    const [avisosRes, cobrosRes] = await Promise.all([
        q.query(
            `SELECT id, pedido_id, monto_informado, titular_emisor, es_cuenta_tercero, nota_cliente,
                    comprobante_token, comprobante_filename, comprobante_mime, comprobante_bytes,
                    estado_aviso, movimiento_bancario_id, created_at
             FROM public.nodos_pedidos_avisos_pago
             WHERE pedido_id = ANY($1::int[])
             ORDER BY id ASC`,
            [ids]
        ),
        q.query(
            `SELECT id, pedido_id, movimiento_bancario_id, aviso_pago_id, monto_aplicado,
                    fecha_banco, cuit_origen, cbu_origen, titular_banco, referencia_banco, created_at
             FROM public.nodos_pedidos_cobros_banco
             WHERE pedido_id = ANY($1::int[])
             ORDER BY id ASC`,
            [ids]
        )
    ]);

    for (const pid of ids) {
        mapa.set(pid, { avisos: [], cobros_banco: [] });
    }
    for (const av of avisosRes.rows) {
        const pid = Number(av.pedido_id);
        if (!mapa.has(pid)) mapa.set(pid, { avisos: [], cobros_banco: [] });
        mapa.get(pid).avisos.push({
            id: Number(av.id),
            monto_informado: Number(av.monto_informado || 0),
            titular_emisor: av.titular_emisor || '',
            es_cuenta_tercero: Boolean(av.es_cuenta_tercero),
            nota_cliente: av.nota_cliente || '',
            tiene_comprobante: Boolean(av.comprobante_filename),
            comprobante_mime: av.comprobante_mime || null,
            comprobante_url: av.comprobante_filename
                ? (opciones.incluirTokenComprobante && av.comprobante_token
                    ? `/api/produccion/nodos/comprobante-pago/${av.id}?ct=${encodeURIComponent(av.comprobante_token)}`
                    : `/api/produccion/nodos/comprobante-pago/${av.id}`)
                : null,
            estado_aviso: av.estado_aviso || 'INFORMADO',
            movimiento_bancario_id: av.movimiento_bancario_id ? Number(av.movimiento_bancario_id) : null,
            created_at: av.created_at
        });
    }
    for (const cb of cobrosRes.rows) {
        const pid = Number(cb.pedido_id);
        if (!mapa.has(pid)) mapa.set(pid, { avisos: [], cobros_banco: [] });
        mapa.get(pid).cobros_banco.push({
            id: Number(cb.id),
            movimiento_bancario_id: cb.movimiento_bancario_id ? Number(cb.movimiento_bancario_id) : null,
            aviso_pago_id: cb.aviso_pago_id ? Number(cb.aviso_pago_id) : null,
            monto_aplicado: Number(cb.monto_aplicado || 0),
            fecha_banco: cb.fecha_banco,
            cuit_origen: cb.cuit_origen || null,
            cbu_origen: cb.cbu_origen || null,
            titular_banco: cb.titular_banco || '',
            referencia_banco: cb.referencia_banco || '',
            created_at: cb.created_at
        });
    }

    return mapa;
}

function enriquecerPedidoConResumenPago(pedRow, detallePagos = null) {
    const totalVecino = Math.max(0, Number(pedRow.total_vecino || 0));
    const avisos = Array.isArray(detallePagos?.avisos) ? detallePagos.avisos : [];
    const cobrosBanco = Array.isArray(detallePagos?.cobros_banco) ? detallePagos.cobros_banco : [];
    const pagoConfirmado = esPedidoPagoConfirmadoNodos(pedRow);
    const saldoFavorAplicado = Math.max(0, Number(pedRow.saldo_favor_aplicado_lamda || 0));

    const montoAcreditado = pagoConfirmado
        ? Math.max(totalVecino, Number(pedRow.monto_acreditado_banco || 0))
        : Math.max(saldoFavorAplicado, Number(pedRow.monto_acreditado_banco || 0));

    const avisosVigentes = avisos.filter(a => String(a.estado_aviso || '').toUpperCase() !== 'OBSERVADO_NO_RECIBIDO');
    const sumaAvisosVigentes = avisosVigentes.reduce((s, a) => s + Number(a.monto_informado || 0), 0);
    const montoDeclarado = avisos.length > 0
        ? Number(sumaAvisosVigentes.toFixed(2))
        : Math.max(0, Number(pedRow.monto_declarado_cliente || 0));

    const saldoPendienteAcreditar = pagoConfirmado
        ? 0
        : Math.max(0, Number((totalVecino - montoAcreditado).toFixed(2)));

    // Saldo sugerido para precargar en el input de "Ya hice la transferencia":
    // Si tiene reclamo de pago no recibido, vuelve a sugerir el saldo real no acreditado en banco.
    const reclamoActivo = !pagoConfirmado && Boolean(pedRow.reclamo_pago_no_recibido);
    const baseCubiertaDeclarativa = reclamoActivo
        ? montoAcreditado
        : Math.max(montoAcreditado, montoDeclarado);
    const saldoPendienteDeclarar = pagoConfirmado
        ? 0
        : Math.max(0, Number((totalVecino - baseCubiertaDeclarativa).toFixed(2)));

    return {
        estado_pago: pedRow.estado_pago || (pagoConfirmado ? 'CONCILIADO_BANCO_LAMDA' : 'PENDIENTE_TRANSFERENCIA'),
        pago_confirmado: pagoConfirmado,
        saldo_favor_aplicado_lamda: Number(saldoFavorAplicado.toFixed(2)),
        monto_declarado_cliente: Number(montoDeclarado.toFixed(2)),
        monto_acreditado_banco: Number(montoAcreditado.toFixed(2)),
        saldo_pendiente_acreditar: saldoPendienteAcreditar,
        saldo_pendiente_declarar: saldoPendienteDeclarar,
        cantidad_avisos_pago: avisos.length || Number(pedRow.cantidad_avisos_pago || 0),
        ultimo_aviso_pago_at: pedRow.ultimo_aviso_pago_at || (avisos.length ? avisos[avisos.length - 1].created_at : null),
        reclamo_pago_no_recibido: reclamoActivo,
        reclamo_pago_motivo: reclamoActivo ? (pedRow.reclamo_pago_motivo || '') : null,
        reclamo_pago_fecha: reclamoActivo ? (pedRow.reclamo_pago_fecha || null) : null,
        avisos_pago: avisos,
        cobros_banco: cobrosBanco
    };
}

/**
 * Consulta pública del estado de pago y cuenta bancaria oficial para un pedido del comprador.
 */
async function obtenerEstadoPagoPublicoPedido(slug, codigoOToken, credenciales = {}) {
    await asegurarEsquemaPagosBancariosNodos();
    const ped = await _resolverPedidoAutorizadoComprador(db, slug, codigoOToken, credenciales);
    const [cfgCanal, mapaPagos] = await Promise.all([
        obtenerConfiguracionBancariaCanalNodos(),
        obtenerResumenPagosPorPedidosIds([Number(ped.id)], null, { incluirTokenComprobante: true })
    ]);
    const resumenPago = enriquecerPedidoConResumenPago(ped, mapaPagos.get(Number(ped.id)));

    const estBloqEnvio = String(ped.estado_operativo || '').toUpperCase() === 'PENDIENTE_APROBACION_ENVIO'
        || String(ped.estado_pago || '').toUpperCase() === 'PENDIENTE_APROBACION_ENVIO';
    const datosBancarios = estBloqEnvio ? null : resolverDatosBancariosSegurosTienda(ped, cfgCanal);
    const pedidoPayload = {
        id: Number(ped.id),
        pedido_id: Number(ped.id),
        codigo_pedido: ped.codigo_pedido,
        tracking_token: ped.tracking_token,
        vecino_nombre: ped.vecino_nombre,
        medio_pago: ped.medio_pago,
        total_vecino: Number(ped.total_vecino || 0),
        pago_bloqueado_por_envio: estBloqEnvio,
        ...resumenPago
    };

    return {
        ok: true,
        pago_bloqueado_por_envio: estBloqEnvio,
        ...pedidoPayload,
        pedido: pedidoPayload,
        cuenta_bancaria: datosBancarios,
        datos_bancarios: datosBancarios
    };
}

/**
 * Registra un aviso declarativo de transferencia del comprador ("Ya hice la transferencia"),
 * soportando pagos únicos en 1 toque, pagos en varios tramos desde distintas cuentas,
 * titular emisor tercero opcional y comprobante opcional validado por magic bytes.
 * NUNCA marca `pago_confirmado = true` ni libera mercadería en depósito.
 */
async function registrarAvisoPagoComprador(slug, codigoOToken, payload = {}, fileObj = null) {
    await asegurarEsquemaPagosBancariosNodos();

    let archivoValidado = null;
    if (fileObj && fileObj.buffer) {
        const infoMime = validarBufferComprobantePago(fileObj.buffer);
        archivoValidado = {
            buffer: fileObj.buffer,
            mime: infoMime.mime,
            ext: infoMime.ext,
            bytes: fileObj.buffer.length
        };
    }

    const client = await db.connect();
    let rutaFisicaEscrita = null;
    let pedidoIdFinal = null;

    try {
        await client.query('BEGIN');

        const ped = await _resolverPedidoAutorizadoComprador(client, slug, codigoOToken, payload);
        pedidoIdFinal = Number(ped.id);

        if (String(ped.estado_operativo || '').toUpperCase() === 'ANULADO') {
            const err = new Error('Este pedido se encuentra anulado.');
            err.statusCode = 400;
            throw err;
        }
        if (String(ped.estado_operativo || '').toUpperCase() === 'PENDIENTE_APROBACION_ENVIO' ||
            String(ped.estado_pago || '').toUpperCase() === 'PENDIENTE_APROBACION_ENVIO') {
            const err = new Error('El envío fuera de zona todavía requiere aprobación del gestor antes de habilitar el pago.');
            err.statusCode = 400;
            throw err;
        }
        if (esPedidoPagoConfirmadoNodos(ped)) {
            const err = new Error('El pago de este pedido ya fue acreditado y confirmado.');
            err.statusCode = 400;
            throw err;
        }

        // Lock pedido row
        const lockRes = await client.query(
            `SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1 FOR UPDATE`,
            [pedidoIdFinal]
        );
        const pedLocked = lockRes.rows[0];
        const totalPedido = Math.max(0, Number(pedLocked.total_vecino || 0));
        const acreditadoActual = Math.max(0, Number(pedLocked.monto_acreditado_banco || 0));
        const saldoMaxInformable = Math.max(0, Number((totalPedido - acreditadoActual).toFixed(2)));

        // Calcular cuánto ya informó en avisos vigentes
        const avPrevRes = await client.query(
            `SELECT COALESCE(SUM(monto_informado), 0)::numeric(14,2) AS suma_vigente,
                    COUNT(*)::int AS total_avisos
             FROM public.nodos_pedidos_avisos_pago
             WHERE pedido_id = $1 AND estado_aviso <> 'OBSERVADO_NO_RECIBIDO'`,
            [pedidoIdFinal]
        );
        const sumaVigentePrev = Number(avPrevRes.rows[0]?.suma_vigente || 0);
        const saldoSugeridoDefault = Math.max(0, Number((saldoMaxInformable - sumaVigentePrev).toFixed(2))) || saldoMaxInformable;

        const montoInput = payload.monto_informado !== undefined && payload.monto_informado !== null && String(payload.monto_informado).trim() !== ''
            ? Number(String(payload.monto_informado).replace(/\$/g, '').replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'))
            : saldoSugeridoDefault;

        if (!Number.isFinite(montoInput) || montoInput <= 0) {
            const err = new Error('Ingresá un importe transferido válido mayor a $0.');
            err.statusCode = 400;
            throw err;
        }
        const montoInformado = Number(montoInput.toFixed(2));
        if (montoInformado > totalPedido * 1.15 + 100) {
            const err = new Error(`El importe informado ($${montoInformado.toLocaleString('es-AR')}) supera el total del pedido ($${totalPedido.toLocaleString('es-AR')}).`);
            err.statusCode = 400;
            throw err;
        }

        const titularRaw = String(payload.titular_emisor || '').trim().slice(0, 175);
        const normTitular = normalizarTextoComparacionBancaria(titularRaw);
        const normComprador = normalizarTextoComparacionBancaria(pedLocked.vecino_nombre || '');
        const esTercero = Boolean(normTitular && normTitular !== normComprador);
        const notaCliente = String(payload.nota_cliente || '').trim().slice(0, 275) || null;

        let compToken = null;
        let compFilename = null;
        if (archivoValidado) {
            compToken = 'cmp_' + crypto.randomBytes(18).toString('hex');
            compFilename = `aviso_${pedidoIdFinal}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${archivoValidado.ext}`;
            const dirDestino = path.join(obtenerDirectorioComprobantesNodos(), String(pedLocked.nodo_id), String(pedidoIdFinal));
            fs.mkdirSync(dirDestino, { recursive: true });
            rutaFisicaEscrita = path.join(dirDestino, compFilename);
            fs.writeFileSync(rutaFisicaEscrita, archivoValidado.buffer);
        }

        await client.query(
            `INSERT INTO public.nodos_pedidos_avisos_pago (
                pedido_id, nodo_id, vecino_id, monto_informado, titular_emisor, es_cuenta_tercero,
                nota_cliente, comprobante_token, comprobante_filename, comprobante_mime, comprobante_bytes,
                estado_aviso, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'INFORMADO', NOW(), NOW())`,
            [
                pedidoIdFinal,
                Number(pedLocked.nodo_id),
                pedLocked.vecino_id ? Number(pedLocked.vecino_id) : null,
                montoInformado,
                titularRaw || null,
                esTercero,
                notaCliente,
                compToken,
                compFilename,
                archivoValidado ? archivoValidado.mime : null,
                archivoValidado ? archivoValidado.bytes : null
            ]
        );

        const recuentoRes = await client.query(
            `SELECT COALESCE(SUM(monto_informado) FILTER (WHERE estado_aviso <> 'OBSERVADO_NO_RECIBIDO'), 0)::numeric(14,2) AS total_declarado,
                    COUNT(*)::int AS cant_total
             FROM public.nodos_pedidos_avisos_pago
             WHERE pedido_id = $1`,
            [pedidoIdFinal]
        );
        const nuevoDeclarado = Number(recuentoRes.rows[0]?.total_declarado || 0);
        const cantTotalAvisos = Number(recuentoRes.rows[0]?.cant_total || 1);

        let nuevoEstadoPago = 'PAGO_INFORMADO';
        if (acreditadoActual > 0 && acreditadoActual < totalPedido - 0.5) {
            nuevoEstadoPago = 'PAGO_PARCIAL_ACREDITADO';
        } else if (nuevoDeclarado + acreditadoActual < totalPedido - 0.5) {
            nuevoEstadoPago = 'PAGO_INFORMADO_PARCIAL';
        }

        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET estado_pago = $1,
                 monto_declarado_cliente = $2,
                 cantidad_avisos_pago = $3,
                 ultimo_aviso_pago_at = NOW(),
                 titular_transferencia = COALESCE($4, titular_transferencia),
                 reclamo_pago_no_recibido = false,
                 updated_at = NOW()
             WHERE id = $5`,
            [
                nuevoEstadoPago,
                nuevoDeclarado,
                cantTotalAvisos,
                titularRaw ? normalizarTextoComparacionBancaria(titularRaw) : null,
                pedidoIdFinal
            ]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (rutaFisicaEscrita && fs.existsSync(rutaFisicaEscrita)) {
            try { fs.unlinkSync(rutaFisicaEscrita); } catch (_) {}
        }
        throw err;
    } finally {
        client.release();
    }

    return obtenerEstadoPagoPublicoPedido(slug, codigoOToken, payload);
}

/**
 * Permite al Gestor del Nodo (en puerta / reparto) cambiar un pedido emitido en EFECTIVO
 * a TRANSFERENCIA cuando el comprador decide transferir al alias de LAMDA en el momento de la entrega.
 * - Registra aviso en `nodos_pedidos_avisos_pago` (con captura opcional) y deja el pedido listo para
 *   `conciliarCreditosBancariosNodos`, evitando que quede contado como efectivo en mano del Gestor.
 * - Conserva el pedido dentro de su Canasto sin desconectarlo ni exigir doble viaje.
 */
async function registrarTransferenciaEnPuertaPorGestor(nodoId, pedidoId, payload = {}, fileObj = null) {
    await asegurarEsquemaPagosBancariosNodos();

    const nid = Number(nodoId || 0);
    const pid = Number(pedidoId || 0);
    if (!nid || !pid) {
        const err = new Error('Nodo y Pedido requeridos.');
        err.statusCode = 400;
        throw err;
    }

    let archivoValidado = null;
    if (fileObj && fileObj.buffer) {
        const infoMime = validarBufferComprobantePago(fileObj.buffer);
        archivoValidado = {
            buffer: fileObj.buffer,
            mime: infoMime.mime,
            ext: infoMime.ext,
            bytes: fileObj.buffer.length
        };
    }

    const client = await db.connect();
    let rutaFisicaEscrita = null;
    let pedidoActualizado = null;
    let avisoId = null;
    let marcadoEntregado = false;
    let compFilename = null;

    try {
        await client.query('BEGIN');

        const lockRes = await client.query(
            `SELECT npv.*, nm.nombre_marca, nm.gestor_nombre, nm.activo AS nodo_activo
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
             WHERE npv.id = $1::int AND npv.nodo_id = $2::int
             FOR UPDATE OF npv`,
            [pid, nid]
        );
        if (lockRes.rows.length === 0) {
            const err = new Error('Pedido vecinal no encontrado en este Nodo.');
            err.statusCode = 404;
            throw err;
        }
        const pedLocked = lockRes.rows[0];
        if (pedLocked.nodo_activo === false) {
            const err = new Error('Este Nodo se encuentra archivado.');
            err.statusCode = 403;
            throw err;
        }
        const estOp = String(pedLocked.estado_operativo || '').toUpperCase();
        if (estOp === 'ANULADO' || estOp === 'DEVUELTO_SIN_ENTREGAR') {
            const err = new Error(`El pedido #${pedLocked.codigo_pedido} se encuentra ${estOp === 'ANULADO' ? 'anulado' : 'devuelto'}.`);
            err.statusCode = 400;
            throw err;
        }
        if (estOp === 'PENDIENTE_APROBACION_ENVIO' || String(pedLocked.estado_pago || '').toUpperCase() === 'PENDIENTE_APROBACION_ENVIO') {
            const err = new Error('El envío fuera de zona todavía requiere aprobación del gestor antes de habilitar el pago.');
            err.statusCode = 400;
            throw err;
        }
        if (esPedidoPagoConfirmadoNodos(pedLocked)) {
            const err = new Error(`El pedido #${pedLocked.codigo_pedido} ya tiene el pago confirmado y acreditado.`);
            err.statusCode = 400;
            throw err;
        }

        const totalPedido = Math.max(0, Number(pedLocked.total_vecino || 0));
        const acreditadoActual = Math.max(0, Number(pedLocked.monto_acreditado_banco || 0));
        const saldoPendiente = Math.max(0, Number((totalPedido - acreditadoActual).toFixed(2)));

        const montoInput = payload.monto_informado !== undefined && payload.monto_informado !== null && String(payload.monto_informado).trim() !== ''
            ? Number(String(payload.monto_informado).replace(/\$/g, '').replace(/\s/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'))
            : (saldoPendiente || totalPedido);

        if (!Number.isFinite(montoInput) || montoInput <= 0) {
            const err = new Error('Ingresá un importe transferido válido mayor a $0.');
            err.statusCode = 400;
            throw err;
        }
        const montoInformado = Number(montoInput.toFixed(2));
        if (montoInformado > totalPedido * 1.15 + 100) {
            const err = new Error(`El importe informado ($${montoInformado.toLocaleString('es-AR')}) supera el total del pedido ($${totalPedido.toLocaleString('es-AR')}).`);
            err.statusCode = 400;
            throw err;
        }

        const titularRaw = String(payload.titular_transferencia || payload.titular_emisor || pedLocked.vecino_nombre || '').trim().slice(0, 175);
        const normTitular = normalizarTextoComparacionBancaria(titularRaw);
        const normComprador = normalizarTextoComparacionBancaria(pedLocked.vecino_nombre || '');
        const esTercero = Boolean(normTitular && normTitular !== normComprador);
        const notaRaw = String(payload.nota || payload.nota_cliente || '').trim().slice(0, 220);
        const notaCliente = notaRaw
            ? `Transferencia en puerta (Gestor): ${notaRaw}`
            : 'Transferencia en puerta al alias LAMDA (informada por el Gestor al entregar)';

        let compToken = null;
        if (archivoValidado) {
            compToken = 'cmp_' + crypto.randomBytes(18).toString('hex');
            compFilename = `puerta_${pid}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${archivoValidado.ext}`;
            const dirDestino = path.join(obtenerDirectorioComprobantesNodos(), String(nid), String(pid));
            fs.mkdirSync(dirDestino, { recursive: true });
            rutaFisicaEscrita = path.join(dirDestino, compFilename);
            fs.writeFileSync(rutaFisicaEscrita, archivoValidado.buffer);
        }

        const insAviso = await client.query(
            `INSERT INTO public.nodos_pedidos_avisos_pago (
                pedido_id, nodo_id, vecino_id, monto_informado, titular_emisor, es_cuenta_tercero,
                nota_cliente, comprobante_token, comprobante_filename, comprobante_mime, comprobante_bytes,
                estado_aviso, created_at, updated_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'INFORMADO', NOW(), NOW())
             RETURNING id`,
            [
                pid,
                nid,
                pedLocked.vecino_id ? Number(pedLocked.vecino_id) : null,
                montoInformado,
                titularRaw || null,
                esTercero,
                notaCliente,
                compToken,
                compFilename,
                archivoValidado ? archivoValidado.mime : null,
                archivoValidado ? archivoValidado.bytes : null
            ]
        );
        avisoId = Number(insAviso.rows[0].id);

        const recuentoRes = await client.query(
            `SELECT COALESCE(SUM(monto_informado) FILTER (WHERE estado_aviso <> 'OBSERVADO_NO_RECIBIDO'), 0)::numeric(14,2) AS total_declarado,
                    COUNT(*)::int AS cant_total
             FROM public.nodos_pedidos_avisos_pago
             WHERE pedido_id = $1`,
            [pid]
        );
        const nuevoDeclarado = Number(recuentoRes.rows[0]?.total_declarado || 0);
        const cantTotalAvisos = Number(recuentoRes.rows[0]?.cant_total || 1);

        let nuevoEstadoPago = 'PAGO_INFORMADO';
        if (acreditadoActual > 0 && acreditadoActual < totalPedido - 0.5) {
            nuevoEstadoPago = 'PAGO_PARCIAL_ACREDITADO';
        } else if (nuevoDeclarado + acreditadoActual < totalPedido - 0.5) {
            nuevoEstadoPago = 'PAGO_INFORMADO_PARCIAL';
        }

        const hitoActual = Number(pedLocked.hito_tracking_actual || 1);
        const flagEntregar = payload.marcar_entregado !== false &&
            String(payload.marcar_entregado || '').toLowerCase() !== 'false' &&
            String(payload.marcar_entregado || '') !== '0';
        marcadoEntregado = Boolean(flagEntregar && hitoActual >= 4 && hitoActual < 6);

        const updRes = await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET medio_pago = 'TRANSFERENCIA',
                 estado_pago = $1,
                 monto_declarado_cliente = $2,
                 cantidad_avisos_pago = $3,
                 ultimo_aviso_pago_at = NOW(),
                 titular_transferencia = COALESCE($4, titular_transferencia),
                 reclamo_pago_no_recibido = false,
                 estado_operativo = CASE WHEN $5::boolean THEN 'ENTREGADO_VECINO' ELSE estado_operativo END,
                 hito_tracking_actual = CASE WHEN $5::boolean THEN 6 ELSE hito_tracking_actual END,
                 ausente_pasa_retirar = CASE WHEN $5::boolean THEN false ELSE ausente_pasa_retirar END,
                 fecha_entregado_vecino = CASE WHEN $5::boolean THEN COALESCE(fecha_entregado_vecino, NOW()) ELSE fecha_entregado_vecino END,
                 updated_at = NOW()
             WHERE id = $6::int
             RETURNING *`,
            [
                nuevoEstadoPago,
                nuevoDeclarado,
                cantTotalAvisos,
                normTitular || null,
                marcadoEntregado,
                pid
            ]
        );
        pedidoActualizado = updRes.rows[0];

        if (marcadoEntregado) {
            await client.query(
                `UPDATE public.nodos_pedidos_envios_postales
                 SET estado_envio = 'ENTREGADO',
                     fecha_entrega_correo = COALESCE(fecha_entrega_correo, NOW()),
                     updated_at = NOW()
                 WHERE pedido_id = $1::int`,
                [pid]
            );
        }

        const actor = String(payload.actor || pedLocked.gestor_nombre || 'Gestor del Nodo').trim().slice(0, 120);
        const hitoEvento = marcadoEntregado ? 6 : Math.max(1, hitoActual);
        const estadoEvento = marcadoEntregado ? 'ENTREGADO_VECINO' : (pedLocked.estado_operativo || 'EN_PODER_GESTOR');
        const detalleEvento = marcadoEntregado
            ? `Pedido #${pedLocked.codigo_pedido} entregado a ${pedLocked.vecino_nombre} con transferencia en puerta al alias LAMDA ($${montoInformado.toLocaleString('es-AR')}, pendiente acreditación Galicia)`
            : `Cambio de medio de pago EFECTIVO -> TRANSFERENCIA informado en puerta por ${actor} ($${montoInformado.toLocaleString('es-AR')}, pendiente acreditación Galicia)`;

        await client.query(
            `INSERT INTO public.nodos_pedidos_eventos_tracking (
                pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
             ) VALUES ($1::int, $2::int, $3::int, $4, 'PUERTA_CAMBIO_TRANSFERENCIA', $5, $6)`,
            [pid, nid, hitoEvento, estadoEvento, actor, detalleEvento]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (rutaFisicaEscrita && fs.existsSync(rutaFisicaEscrita)) {
            try { fs.unlinkSync(rutaFisicaEscrita); } catch (_) {}
        }
        throw err;
    } finally {
        client.release();
    }

    return {
        ok: true,
        pedido: pedidoActualizado,
        aviso_id: avisoId,
        comprobante_filename: compFilename,
        medio_pago: 'TRANSFERENCIA',
        estado_pago: pedidoActualizado?.estado_pago || 'PAGO_INFORMADO',
        marcado_entregado: marcadoEntregado
    };
}

/**
 * Lee un archivo de comprobante opcional validando autorización estricta:
 * - Si viene desde host público (`esAccesoPublico === true`), exige `ct` (`comprobante_token`),
 *   `tracking_token` del pedido o `gestor_token` válido del nodo propietario.
 */
async function obtenerArchivoComprobanteAvisoPago(avisoId, opciones = {}) {
    await asegurarEsquemaPagosBancariosNodos();
    const idNum = Number(avisoId || 0);
    if (!idNum) {
        const err = new Error('Identificador de comprobante inválido.');
        err.statusCode = 400;
        throw err;
    }

    if (opciones.requerirAutorizacion) {
        const ctPre = String(opciones.comprobanteToken || '').trim();
        const trkPre = String(opciones.trackingToken || '').trim();
        const gtokPre = String(opciones.gestorToken || '').trim();
        if (!ctPre && !trkPre && !gtokPre) {
            const err = new Error('No autorizado para visualizar este comprobante.');
            err.statusCode = 403;
            throw err;
        }
    }

    const res = await db.query(
        `SELECT av.*, npv.tracking_token, nm.gestor_token
         FROM public.nodos_pedidos_avisos_pago av
         JOIN public.nodos_pedidos_vecinos npv ON npv.id = av.pedido_id
         JOIN public.nodos_maestro nm ON nm.id = av.nodo_id
         WHERE av.id = $1
         LIMIT 1`,
        [idNum]
    );
    if (res.rows.length === 0 || !res.rows[0].comprobante_filename) {
        const err = new Error('Comprobante no encontrado.');
        err.statusCode = 404;
        throw err;
    }
    const row = res.rows[0];

    if (opciones.requerirAutorizacion) {
        const ct = String(opciones.comprobanteToken || '').trim();
        const trk = String(opciones.trackingToken || '').trim();
        const gtok = String(opciones.gestorToken || '').trim();
        const okCt = Boolean(ct && row.comprobante_token && ct === row.comprobante_token);
        const okTrk = Boolean(trk && row.tracking_token && trk === row.tracking_token);
        const okGestor = Boolean(gtok && row.gestor_token && gtok === row.gestor_token);
        if (!okCt && !okTrk && !okGestor) {
            const err = new Error('No autorizado para visualizar este comprobante.');
            err.statusCode = 403;
            throw err;
        }
    }

    const safeFile = path.basename(String(row.comprobante_filename));
    const absPath = path.join(obtenerDirectorioComprobantesNodos(), String(row.nodo_id), String(row.pedido_id), safeFile);
    if (!fs.existsSync(absPath)) {
        const err = new Error('El archivo físico del comprobante no se encuentra disponible.');
        err.statusCode = 404;
        throw err;
    }

    return {
        absPath,
        mime: row.comprobante_mime || 'application/octet-stream',
        filename: safeFile
    };
}

/**
 * Marca desde Administración LAMDA en 1 clic un pedido informado sin acreditación bancaria como
 * `OBSERVADO_NO_RECIBIDO`, encendiendo alerta inmediata en Gestión del nodo y en la Tienda del comprador.
 */
async function marcarPagoNoRecibidoYSolicitarComprobante(pedidoId, payload = {}) {
    await asegurarEsquemaPagosBancariosNodos();
    const pid = Number(pedidoId || 0);
    if (!pid) {
        throw new Error('ID de pedido inválido.');
    }

    const levantar = Boolean(payload.levantar_reclamo);
    const motivoDefault = 'Revisamos las acreditaciones de Banco Galicia y aún no impactó la transferencia informada. Por favor solicitá el comprobante al comprador.';
    const motivo = String(payload.motivo || motivoDefault).trim().slice(0, 400);

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const pedRes = await client.query(`SELECT * FROM public.nodos_pedidos_vecinos WHERE id = $1 FOR UPDATE`, [pid]);
        if (pedRes.rows.length === 0) {
            throw new Error('Pedido no encontrado.');
        }
        const ped = pedRes.rows[0];
        if (esPedidoPagoConfirmadoNodos(ped)) {
            throw new Error('Este pedido ya tiene el pago acreditado y confirmado.');
        }

        if (levantar) {
            const nuevoEst = Number(ped.monto_acreditado_banco || 0) > 0
                ? 'PAGO_PARCIAL_ACREDITADO'
                : (Number(ped.monto_declarado_cliente || 0) > 0 ? 'PAGO_INFORMADO' : 'PENDIENTE_TRANSFERENCIA');
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET reclamo_pago_no_recibido = false,
                     reclamo_pago_motivo = NULL,
                     estado_pago = $2,
                     updated_at = NOW()
                 WHERE id = $1`,
                [pid, nuevoEst]
            );
        } else {
            await client.query(
                `UPDATE public.nodos_pedidos_avisos_pago
                 SET estado_aviso = 'OBSERVADO_NO_RECIBIDO',
                     updated_at = NOW()
                 WHERE pedido_id = $1 AND estado_aviso = 'INFORMADO'`,
                [pid]
            );
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET estado_pago = 'OBSERVADO_NO_RECIBIDO',
                     reclamo_pago_no_recibido = true,
                     reclamo_pago_motivo = $2,
                     reclamo_pago_fecha = NOW(),
                     updated_at = NOW()
                 WHERE id = $1`,
                [pid, motivo]
            );
        }

        await client.query('COMMIT');
        return { ok: true, pedido_id: pid, reclamo_activo: !levantar };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Motor de Conciliación Híbrido:
 * Cruza los créditos reales disponibles de `public.fin_movimientos_bancarios` (Banco Galicia)
 * contra TODOS los pedidos activos pendientes de cobro (`!pago_confirmado`), tengan o no aviso del comprador.
 * Aprovecha `nodos_alias_vecinos_aprendidos` + `nodos_pedidos_avisos_pago` (montos parciales y titulares terceros)
 * como pistas contextuales y soporta:
 *   - 1 crédito -> 1 pedido (total o parcial)
 *   - N créditos -> 1 pedido (tramos múltiples)
 *   - 1 crédito grande -> M pedidos del mismo comprador (split controlado)
 */
async function obtenerTableroConciliadorGaliciaNodos(filtros = {}) {
    await asegurarEsquemaPagosBancariosNodos();
    const nodoIdFiltro = filtros.nodo_id ? Number(filtros.nodo_id) : 0;
    const cfgCanal = await obtenerConfiguracionBancariaCanalNodos();
    const cuentaId = Number(cfgCanal.cuenta_bancaria_id || 1);

    const [cuentaRes, movsRes, pedidosPendRes, avisosPendRes, aliasRes] = await Promise.all([
        db.query(`SELECT * FROM public.fin_cuentas_bancarias WHERE id = $1 LIMIT 1`, [cuentaId]),
        db.query(
            `SELECT m.*,
                    (
                        COALESCE((
                            SELECT SUM(cb.monto_aplicado)
                            FROM public.nodos_pedidos_cobros_banco cb
                            WHERE cb.movimiento_bancario_id = m.id
                        ), 0)
                        +
                        COALESCE((
                            SELECT SUM(nvcc.monto)
                            FROM public.nodos_vecinos_movimientos_cc nvcc
                            WHERE nvcc.referencia_externa = ('GALICIA-MOV-' || m.id::text)
                              AND nvcc.tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
                              AND COALESCE(nvcc.estado_imputacion, 'APLICADO') = 'APLICADO'
                              AND COALESCE(nvcc.es_simulacion, false) = false
                        ), 0)
                    )::numeric(14,2) AS monto_ya_aplicado_nodos,
                    (
                        COALESCE((
                            SELECT jsonb_agg(jsonb_build_object(
                                'tipo', 'PEDIDO',
                                'pedido_id', cb.pedido_id,
                                'codigo_pedido', p2.codigo_pedido,
                                'monto_aplicado', cb.monto_aplicado
                            ))
                            FROM public.nodos_pedidos_cobros_banco cb
                            JOIN public.nodos_pedidos_vecinos p2 ON p2.id = cb.pedido_id
                            WHERE cb.movimiento_bancario_id = m.id
                        ), '[]'::jsonb)
                        ||
                        COALESCE((
                            SELECT jsonb_agg(jsonb_build_object(
                                'tipo', 'SALDO_FAVOR',
                                'vecino_id', nvcc.vecino_id,
                                'codigo_vecino', nv.codigo_vecino,
                                'vecino_nombre', nv.nombre_completo,
                                'monto_aplicado', nvcc.monto
                            ))
                            FROM public.nodos_vecinos_movimientos_cc nvcc
                            JOIN public.nodos_vecinos nv ON nv.id = nvcc.vecino_id
                            WHERE nvcc.referencia_externa = ('GALICIA-MOV-' || m.id::text)
                              AND nvcc.tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
                              AND COALESCE(nvcc.estado_imputacion, 'APLICADO') = 'APLICADO'
                              AND COALESCE(nvcc.es_simulacion, false) = false
                        ), '[]'::jsonb)
                    ) AS imputaciones_nodos
             FROM public.fin_movimientos_bancarios m
             WHERE m.cuenta_id = $1
               AND m.credito > 0
               AND m.cliente_id IS NULL
               AND m.tipo_operacion IN ('Transferencia', 'Depósito', 'Otros')
             ORDER BY m.fecha_movimiento DESC, m.id DESC
             LIMIT 180`,
            [cuentaId]
        ),
        db.query(
            `SELECT npv.*,
                    nm.nombre_marca, nm.slug AS nodo_slug, nm.perfil_operativo,
                    nv.dni_cuil AS vecino_dni_cuil, nv.titular_transferencia_habitual
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
             LEFT JOIN public.nodos_vecinos nv ON nv.id = npv.vecino_id
             WHERE COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
               AND COALESCE(npv.es_simulacion, false) = false
               AND COALESCE(npv.impactado_cta_cte_pago, false) = false
               AND UPPER(COALESCE(npv.medio_pago, 'TRANSFERENCIA')) <> 'EFECTIVO'
               AND UPPER(COALESCE(npv.estado_pago, '')) NOT IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA')
               AND ($1::int = 0 OR npv.nodo_id = $1::int)
             ORDER BY npv.id DESC`,
            [nodoIdFiltro]
        ),
        db.query(
            `SELECT av.*
             FROM public.nodos_pedidos_avisos_pago av
             JOIN public.nodos_pedidos_vecinos npv ON npv.id = av.pedido_id
             WHERE COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
               AND COALESCE(npv.es_simulacion, false) = false
               AND COALESCE(npv.impactado_cta_cte_pago, false) = false
               AND ($1::int = 0 OR av.nodo_id = $1::int)
             ORDER BY av.id ASC`,
            [nodoIdFiltro]
        ),
        db.query(
            `SELECT * FROM public.nodos_alias_vecinos_aprendidos ORDER BY usos_confirmados DESC, updated_at DESC`
        )
    ]);

    const avisosPorPedido = new Map();
    for (const av of avisosPendRes.rows) {
        const pid = Number(av.pedido_id);
        if (!avisosPorPedido.has(pid)) avisosPorPedido.set(pid, []);
        avisosPorPedido.get(pid).push(av);
    }

    const aliasPorCuit = new Map();
    const aliasPorCbu = new Map();
    const aliasLista = aliasRes.rows.map(a => {
        const cuitClean = String(a.cuit_cuil_origen || '').replace(/\D+/g, '');
        const cbuClean = String(a.cbu_cvu_origen || '').replace(/\D+/g, '');
        if (cuitClean && !aliasPorCuit.has(cuitClean)) aliasPorCuit.set(cuitClean, a);
        if (cbuClean && !aliasPorCbu.has(cbuClean)) aliasPorCbu.set(cbuClean, a);
        return {
            ...a,
            titular_norm: normalizarTextoComparacionBancaria(a.titular_normalizado || '')
        };
    });

    const pedidosAbiertos = pedidosPendRes.rows.map(p => {
        const total = Number(p.total_vecino || 0);
        const acreditado = Number(p.monto_acreditado_banco || 0);
        const saldoPendiente = Math.max(0, Number((total - acreditado).toFixed(2)));
        const avisos = avisosPorPedido.get(Number(p.id)) || [];
        return {
            id: Number(p.id),
            codigo_pedido: p.codigo_pedido,
            nodo_id: Number(p.nodo_id),
            nombre_marca: p.nombre_marca,
            nodo_slug: p.nodo_slug,
            perfil_operativo: p.perfil_operativo,
            vecino_id: p.vecino_id ? Number(p.vecino_id) : null,
            vecino_nombre: p.vecino_nombre,
            vecino_telefono: p.vecino_telefono,
            destinatario_dni: String(p.destinatario_dni || p.vecino_dni_cuil || '').replace(/\D+/g, ''),
            titular_habitual: p.titular_transferencia_habitual || p.titular_transferencia || '',
            estado_pago: p.estado_pago,
            total_vecino: total,
            monto_declarado_cliente: Number(p.monto_declarado_cliente || 0),
            monto_acreditado_banco: acreditado,
            saldo_pendiente_acreditar: saldoPendiente,
            reclamo_pago_no_recibido: Boolean(p.reclamo_pago_no_recibido),
            reclamo_pago_motivo: p.reclamo_pago_motivo || null,
            created_at: p.created_at,
            avisos
        };
    }).filter(p => p.saldo_pendiente_acreditar > 0.5);

    // Contar cuántos pedidos abiertos comparten el mismo saldo pendiente exacto (para ponderar unicidad de importe)
    const conteoPorSaldoExacto = new Map();
    for (const p of pedidosAbiertos) {
        const k = Math.round(p.saldo_pendiente_acreditar);
        conteoPorSaldoExacto.set(k, (conteoPorSaldoExacto.get(k) || 0) + 1);
    }

    const creditosDisponibles = [];
    for (const m of movsRes.rows) {
        const creditoTotal = Number(m.credito || 0);
        const yaAplicado = Number(m.monto_ya_aplicado_nodos || 0);
        const disponible = Number((creditoTotal - yaAplicado).toFixed(2));
        if (disponible <= 0.5) continue;

        const extraido = cuentasBancariasService.extraerDatosBancariosDeConcepto(m.concepto, m.cuit_extraido);
        const cuitMov = extraido.cuit || (m.cuit_extraido ? String(m.cuit_extraido).replace(/\D+/g, '') : null);
        const cbuMov = extraido.cbu || m.metadata_adicional?.cbu_detectado || null;
        const titularMov = extraido.titular || m.metadata_adicional?.nombre_entidad_ia || '';

        creditosDisponibles.push({
            id: Number(m.id),
            fecha_movimiento: m.fecha_movimiento,
            concepto: m.concepto,
            tipo_operacion: m.tipo_operacion,
            credito_total: creditoTotal,
            monto_ya_aplicado: yaAplicado,
            credito_disponible: disponible,
            cuit_origen: cuitMov,
            cbu_origen: cbuMov,
            titular_banco: titularMov,
            imputaciones_previas: Array.isArray(m.imputaciones_nodos) ? m.imputaciones_nodos : []
        });
    }

    // Agrupar pedidos abiertos por vecino_id para detectar 1 transferencia grande -> M pedidos del mismo comprador
    const pedidosPorVecino = new Map();
    for (const p of pedidosAbiertos) {
        if (p.vecino_id) {
            const key = `${p.nodo_id}:${p.vecino_id}`;
            if (!pedidosPorVecino.has(key)) pedidosPorVecino.set(key, []);
            pedidosPorVecino.get(key).push(p);
        }
    }

    const sugerencias = [];
    const pedidosConSugerenciaSet = new Set();
    const movimientosAmbiguosIA = [];

    for (const mov of creditosDisponibles) {
        // Filtrar movimientos previos a la apertura más vieja menos 5 días para no cruzar histórico viejo irrelevante
        let mejorCandidato = null;
        const candidatosEvaluados = [];

        // Identidad aprendida por CUIT / CBU / Titular
        const aliasHit = (mov.cuit_origen && aliasPorCuit.get(mov.cuit_origen))
            || (mov.cbu_origen && aliasPorCbu.get(mov.cbu_origen))
            || (mov.titular_banco
                ? aliasLista.find(a => calcularSimilitudNombresBancarios(mov.titular_banco, a.titular_norm) >= 0.88)
                : null);

        // Evaluar caso especial Safeguard #1: 1 crédito bancario cubre exactamente 2+ pedidos abiertos del mismo comprador
        for (const [, pedsVec] of pedidosPorVecino.entries()) {
            if (pedsVec.length < 2) continue;
            const ordenados = pedsVec.slice().sort((a, b) => a.id - b.id);
            const sumaTotalVec = Number(ordenados.reduce((s, x) => s + x.saldo_pendiente_acreditar, 0).toFixed(2));
            const simVec = Math.max(
                calcularSimilitudNombresBancarios(mov.titular_banco, ordenados[0].vecino_nombre),
                calcularSimilitudNombresBancarios(mov.titular_banco, ordenados[0].titular_habitual),
                (aliasHit && Number(aliasHit.vecino_id) === Number(ordenados[0].vecino_id)) ? 0.96 : 0
            );
            if (Math.abs(mov.credito_disponible - sumaTotalVec) <= 2 && (simVec >= 0.45 || ordenados.some(o => o.avisos.length > 0))) {
                mejorCandidato = {
                    tipo_imputacion: 'SPLIT_MULTI_PEDIDO',
                    puntaje: Math.round(75 + simVec * 25),
                    confianza: simVec >= 0.7 ? 'ALTA' : 'MEDIA',
                    motivos: [
                        `1 crédito bancario ($${mov.credito_disponible.toLocaleString('es-AR')}) cubre exactamente ${ordenados.length} pedidos abiertos del mismo comprador (${ordenados.map(o => '#' + o.codigo_pedido).join(' + ')})`
                    ],
                    imputaciones: ordenados.map(o => ({
                        pedido_id: o.id,
                        codigo_pedido: o.codigo_pedido,
                        nombre_marca: o.nombre_marca,
                        vecino_nombre: o.vecino_nombre,
                        monto_aplicado: o.saldo_pendiente_acreditar,
                        saldo_pendiente_pedido: o.saldo_pendiente_acreditar
                    }))
                };
                break;
            }
        }

        if (!mejorCandidato) {
            for (const ped of pedidosAbiertos) {
                let score = 0;
                const motivos = [];
                let montoSugerido = Math.min(mov.credito_disponible, ped.saldo_pendiente_acreditar);
                let avisoVinculadoId = null;

                // 1) Señal aprendida en nodos_alias_vecinos_aprendidos
                if (aliasHit && ped.vecino_id && Number(aliasHit.vecino_id) === Number(ped.vecino_id)) {
                    score += 52;
                    motivos.push(`Emisor ya aprendido en compras previas (${aliasHit.titular_normalizado})`);
                }

                // 2) DNI contenido dentro del CUIT extraído del extracto Galicia (20-XXXXXXXX-X)
                if (mov.cuit_origen && ped.destinatario_dni && ped.destinatario_dni.length >= 7 && mov.cuit_origen.includes(ped.destinatario_dni)) {
                    score += 50;
                    motivos.push(`CUIT bancario (${mov.cuit_origen}) contiene el DNI del comprador`);
                }

                // 3) Similitud directa con nombre del comprador o su titular habitual
                const simComprador = Math.max(
                    calcularSimilitudNombresBancarios(mov.titular_banco, ped.vecino_nombre),
                    calcularSimilitudNombresBancarios(mov.titular_banco, ped.titular_habitual)
                );
                if (simComprador >= 0.85) {
                    score += 46;
                    motivos.push(`Titular bancario coincide con comprador (${mov.titular_banco})`);
                } else if (simComprador >= 0.5) {
                    score += 26;
                    motivos.push(`Apellido/nombre parcial coincidente (${mov.titular_banco})`);
                }

                // 4) Pistas contextuales de avisos declarados (incluyendo cuenta de terceros y tramos parciales)
                let matchTramoExacto = false;
                let mejorScoreAviso = 0;
                let mejoresMotivosAviso = [];
                for (const av of ped.avisos) {
                    if (String(av.estado_aviso || '') === 'CONCILIADO') continue;
                    let scoreAv = 0;
                    const motivosAv = [];
                    const simTercero = av.titular_emisor
                        ? calcularSimilitudNombresBancarios(mov.titular_banco, av.titular_emisor)
                        : 0;
                    if (simTercero >= 0.8) {
                        scoreAv += 48;
                        motivosAv.push(`Coincide con titular emisor declarado por el cliente ("${av.titular_emisor}")`);
                    } else if (simTercero >= 0.5) {
                        scoreAv += 25;
                        motivosAv.push(`Similitud parcial con titular declarado ("${av.titular_emisor}")`);
                    }

                    const montoAv = Number(av.monto_informado || 0);
                    if (montoAv > 0 && Math.abs(mov.credito_disponible - montoAv) <= 2) {
                        scoreAv += 38;
                        motivosAv.push(`Importe idéntico al tramo informado por el cliente ($${montoAv.toLocaleString('es-AR')})`);
                    }

                    if (scoreAv > mejorScoreAviso) {
                        mejorScoreAviso = scoreAv;
                        avisoVinculadoId = Number(av.id);
                        mejoresMotivosAviso = motivosAv;
                        if (montoAv > 0 && Math.abs(mov.credito_disponible - montoAv) <= 2) {
                            matchTramoExacto = true;
                            montoSugerido = Math.min(mov.credito_disponible, ped.saldo_pendiente_acreditar);
                        }
                    }
                }
                if (mejorScoreAviso > 0) {
                    score += mejorScoreAviso;
                    motivos.push(...mejoresMotivosAviso);
                }

                // 5) Coincidencia de importe con el saldo pendiente total del pedido (incluso si el cliente NO dio aviso)
                if (Math.abs(mov.credito_disponible - ped.saldo_pendiente_acreditar) <= 2) {
                    const cantMismoSaldo = conteoPorSaldoExacto.get(Math.round(ped.saldo_pendiente_acreditar)) || 1;
                    if (!matchTramoExacto) {
                        score += cantMismoSaldo === 1 ? 42 : 28;
                        motivos.push(
                            ped.avisos.length === 0
                                ? `Importe exacto del pedido ($${ped.saldo_pendiente_acreditar.toLocaleString('es-AR')}) — detectado aunque el cliente no tocó "Ya transferí"`
                                : `Importe exacto del saldo pendiente ($${ped.saldo_pendiente_acreditar.toLocaleString('es-AR')})`
                        );
                    }
                }

                // Ventana temporal razonable: el crédito bancario no puede ser semanas anterior al pedido
                const fechaPedMs = new Date(ped.created_at || 0).getTime();
                const fechaMovMs = new Date(mov.fecha_movimiento || 0).getTime();
                if (fechaPedMs > 0 && fechaMovMs > 0 && fechaMovMs < fechaPedMs - (4 * 86400 * 1000)) {
                    score -= 45;
                }

                if (score >= 38) {
                    candidatosEvaluados.push({
                        ped,
                        score,
                        motivos,
                        montoSugerido: Number(montoSugerido.toFixed(2)),
                        avisoVinculadoId
                    });
                }
            }

            candidatosEvaluados.sort((a, b) => b.score - a.score);
            if (candidatosEvaluados.length > 0) {
                const top = candidatosEvaluados[0];
                const segundo = candidatosEvaluados[1] || null;
                const esAmbiguo = Boolean(segundo && (top.score - segundo.score) < 12 && top.score < 80);

                if (esAmbiguo && filtros.usar_ia && invocarGemini25Flash) {
                    movimientosAmbiguosIA.push({ mov, candidatos: candidatosEvaluados.slice(0, 4) });
                }

                const confianza = top.score >= 75 ? 'ALTA' : (top.score >= 52 ? 'MEDIA' : 'BAJA');
                mejorCandidato = {
                    tipo_imputacion: top.montoSugerido < top.ped.saldo_pendiente_acreditar - 0.5 ? 'TRAMO_PARCIAL' : 'PAGO_COMPLETO',
                    puntaje: Math.min(100, top.score),
                    confianza,
                    sin_aviso_cliente: top.ped.avisos.length === 0,
                    aviso_pago_id: top.avisoVinculadoId,
                    motivos: top.motivos,
                    imputaciones: [
                        {
                            pedido_id: top.ped.id,
                            codigo_pedido: top.ped.codigo_pedido,
                            nombre_marca: top.ped.nombre_marca,
                            vecino_nombre: top.ped.vecino_nombre,
                            monto_aplicado: top.montoSugerido,
                            saldo_pendiente_pedido: top.ped.saldo_pendiente_acreditar,
                            aviso_pago_id: top.avisoVinculadoId
                        }
                    ],
                    alternativas: candidatosEvaluados.slice(1, 3).map(alt => ({
                        pedido_id: alt.ped.id,
                        codigo_pedido: alt.ped.codigo_pedido,
                        nombre_marca: alt.ped.nombre_marca,
                        vecino_nombre: alt.ped.vecino_nombre,
                        monto_aplicado: alt.montoSugerido,
                        puntaje: alt.score
                    }))
                };
            }
        }

        if (mejorCandidato) {
            for (const imp of mejorCandidato.imputaciones) {
                pedidosConSugerenciaSet.add(Number(imp.pedido_id));
            }
            sugerencias.push({
                movimiento: mov,
                propuesta: mejorCandidato
            });
        }
    }

    // Desempate asistido por Gemini 2.5 Flash únicamente para casos genuinamente ambiguos si se solicitó usar_ia
    if (movimientosAmbiguosIA.length > 0 && invocarGemini25Flash) {
        for (const itemAmb of movimientosAmbiguosIA.slice(0, 5)) {
            try {
                const promptTexto = JSON.stringify({
                    credito_banco_galicia: {
                        monto: itemAmb.mov.credito_disponible,
                        titular_detectado: itemAmb.mov.titular_banco,
                        cuit: itemAmb.mov.cuit_origen,
                        concepto: itemAmb.mov.concepto
                    },
                    pedidos_candidatos: itemAmb.candidatos.map(c => ({
                        pedido_id: c.ped.id,
                        codigo_pedido: c.ped.codigo_pedido,
                        comprador: c.ped.vecino_nombre,
                        saldo_pendiente: c.ped.saldo_pendiente_acreditar,
                        avisos_declarados: c.ped.avisos.map(a => ({
                            monto: a.monto_informado,
                            titular_emisor: a.titular_emisor
                        }))
                    }))
                });
                const resIa = await invocarGemini25Flash({
                    modulo: 'CUENTAS_BANCARIAS',
                    operacion: 'conciliar_nodos_desempate',
                    systemInstruction: 'Sos un analista de conciliación bancaria argentina. Elegí el pedido_id más probable para el crédito de Banco Galicia comparando apellidos/nombres y pistas de titulares emisores. Si ninguno es confiable devolvé pedido_id: 0.',
                    parts: [{ text: promptTexto }],
                    responseSchema: {
                        type: 'OBJECT',
                        properties: {
                            pedido_id: { type: 'INTEGER' },
                            motivo_ia: { type: 'STRING' }
                        },
                        required: ['pedido_id', 'motivo_ia']
                    },
                    temperature: 0.0,
                    timeoutMs: 8000
                });
                const elegidoId = Number(resIa?.json?.pedido_id || 0);
                if (elegidoId > 0) {
                    const sugTarget = sugerencias.find(s => s.movimiento.id === itemAmb.mov.id);
                    const candIa = itemAmb.candidatos.find(c => c.ped.id === elegidoId);
                    if (sugTarget && candIa) {
                        sugTarget.propuesta.imputaciones = [{
                            pedido_id: candIa.ped.id,
                            codigo_pedido: candIa.ped.codigo_pedido,
                            nombre_marca: candIa.ped.nombre_marca,
                            vecino_nombre: candIa.ped.vecino_nombre,
                            monto_aplicado: candIa.montoSugerido,
                            saldo_pendiente_pedido: candIa.ped.saldo_pendiente_acreditar,
                            aviso_pago_id: candIa.avisoVinculadoId
                        }];
                        sugTarget.propuesta.motivos.unshift(`🤖 Desempate IA: ${resIa.json.motivo_ia}`);
                    }
                }
            } catch (_) {}
        }
    }

    // Pedidos donde el cliente tocó "Ya hice la transferencia" pero NO hay ningún crédito sugerido en Banco Galicia
    const pedidosInformadosSinRespaldo = pedidosAbiertos.filter(p =>
        (p.avisos.length > 0 || ['PAGO_INFORMADO', 'PAGO_INFORMADO_PARCIAL'].includes(String(p.estado_pago || '').toUpperCase())) &&
        !pedidosConSugerenciaSet.has(p.id)
    );

    return {
        cuenta_oficial: {
            ...cfgCanal,
            saldo_extracto: cuentaRes.rows[0] ? Number(cuentaRes.rows[0].saldo || 0) : 0,
            actualizado_en: cuentaRes.rows[0]?.actualizado_en || null
        },
        creditos_disponibles: creditosDisponibles,
        pedidos_pendientes: pedidosAbiertos,
        sugerencias,
        pedidos_informados_sin_respaldo: pedidosInformadosSinRespaldo
    };
}

/**
 * Sube un extracto `.xls` / `.xlsx` de Banco Galicia reutilizando `cuentasBancariasService.procesarExtractoGalicia`
 * y devuelve de inmediato el tablero de sugerencias actualizado.
 */
async function ingestarExtractoGaliciaParaNodos(fileBuffer, filtros = {}) {
    await asegurarEsquemaPagosBancariosNodos();
    if (!Buffer.isBuffer(fileBuffer) || fileBuffer.length === 0) {
        throw new Error('No se recibió ningún archivo Excel de extracto bancario.');
    }
    const cfgCanal = await obtenerConfiguracionBancariaCanalNodos();
    const cuentaId = Number(cfgCanal.cuenta_bancaria_id || 1);
    const resultadoIngesta = await cuentasBancariasService.procesarExtractoGalicia(cuentaId, fileBuffer);
    const conciliador = await obtenerTableroConciliadorGaliciaNodos({
        nodo_id: filtros.nodo_id || 0,
        usar_ia: Boolean(filtros.usar_ia)
    });
    return {
        ingesta: resultadoIngesta,
        conciliador
    };
}

/**
 * Resguardo #2: Cuando un pedido `vecinal` alcanza `CONCILIADO_BANCO_LAMDA`, verifica si su ventana/canasto
 * original sigue abierto previo a retiro del gestor. Si ese lote ya fue retirado o liquidado, reasigna el pedido
 * al lote abierto vigente del nodo o a su próxima ventana de entrega para que jamás quede huérfano.
 */
async function _asegurarVentanaCanastoVigenteAlConciliarVecinal(client, pedRow, helpers) {
    const perfil = String(pedRow.perfil_operativo || 'VECINOS').toUpperCase();
    const modulos = (pedRow.modulos_activos && typeof pedRow.modulos_activos === 'object') ? pedRow.modulos_activos : {};
    const modEntregaUpper = String(pedRow.modalidad_entrega || '').toUpperCase();
    if (['PAQUETERIA_DOMICILIO', 'PAQUETERIA_SUCURSAL', 'ENCOMIENDA', 'ENVIO_POSTAL'].includes(modEntregaUpper)) {
        return null;
    }
    const usaCanasto = modulos.canasto_consolidado !== undefined
        ? Boolean(modulos.canasto_consolidado)
        : !['REDES', 'ECOMMERCE_FULFILLMENT'].includes(perfil);
    if (!usaCanasto) return null;

    // Si el pedido ya viajó o se armó dentro de su Canasto (ej. salió como EFECTIVO y cambió a TRANSFERENCIA en puerta),
    // jamás desvincularlo ni moverlo al canasto de la semana siguiente al acreditarse en Banco Galicia.
    const estOpActual = String(pedRow.estado_operativo || '').toUpperCase();
    const hitoActualPed = Number(pedRow.hito_tracking_actual || 1);
    if (
        pedRow.lote_canasto_id &&
        (
            ['ARMADO_EN_CANASTO', 'EN_PODER_GESTOR', 'EN_CAMINO_VECINO', 'ENTREGADO_VECINO'].includes(estOpActual) ||
            hitoActualPed >= 3
        )
    ) {
        return { reasignado: false, fecha_entrega_label: pedRow.fecha_entrega_label };
    }

    // Consultar si existe lote para su fecha_entrega_label actual
    const loteOrigRes = await client.query(
        `SELECT * FROM public.nodos_lotes_estacion
         WHERE nodo_id = $1 AND fecha_entrega_label = $2
         ORDER BY id DESC LIMIT 1`,
        [Number(pedRow.nodo_id), String(pedRow.fecha_entrega_label || '')]
    );
    const loteOrig = loteOrigRes.rows[0] || null;
    const loteOrigCerrado = Boolean(
        loteOrig && (
            String(loteOrig.estado_canasto || '').toUpperCase() === 'ENTREGADO_AL_GESTOR' ||
            Boolean(loteOrig.debito_cta_cte_registrado) ||
            Boolean(loteOrig.liquidacion_cerrada)
        )
    );

    const corteOriginalVencido = Boolean(pedRow.ciclo_vencido_sin_pago) || (
        pedRow.fecha_corte_ciclo_at != null &&
        Number.isFinite(new Date(pedRow.fecha_corte_ciclo_at).getTime()) &&
        Date.now() > new Date(pedRow.fecha_corte_ciclo_at).getTime()
    );

    if (!loteOrigCerrado && !corteOriginalVencido && pedRow.fecha_entrega_label) {
        return { reasignado: false, fecha_entrega_label: pedRow.fecha_entrega_label };
    }

    // Buscar si el nodo tiene otro canasto actualmente abierto en estación distinto al vencido/cerrado
    const loteAbiertoRes = await client.query(
        `SELECT * FROM public.nodos_lotes_estacion
         WHERE nodo_id = $1
           AND fecha_entrega_label <> $2
           AND COALESCE(estado_canasto, '') <> 'ENTREGADO_AL_GESTOR'
           AND COALESCE(debito_cta_cte_registrado, false) = false
           AND COALESCE(liquidacion_cerrada, false) = false
         ORDER BY fecha_entrega_iso ASC NULLS LAST, id DESC
         LIMIT 1`,
        [Number(pedRow.nodo_id), String(pedRow.fecha_entrega_label || '')]
    );

    let nuevaFechaLabel = '';
    let nuevaVentanaHoraria = pedRow.ventana_horaria_label || '';
    let nuevaFechaIso = null;
    let nuevaCorteAt = null;
    let nuevaCorteLabel = '';

    if (loteAbiertoRes.rows.length > 0) {
        const la = loteAbiertoRes.rows[0];
        let loteVigente = true;
        if (helpers && typeof helpers.calcularProximaVentanaEntrega === 'function') {
            let fRef = new Date();
            for (let t = 0; t < 6; t++) {
                const pChk = helpers.calcularProximaVentanaEntrega(pedRow.config_ventanas_corte, fRef);
                if (pChk.fecha_entrega_label === la.fecha_entrega_label) {
                    if (pChk.fecha_corte_ciclo_at && Date.now() > new Date(pChk.fecha_corte_ciclo_at).getTime()) {
                        loteVigente = false;
                    } else {
                        nuevaCorteAt = pChk.fecha_corte_ciclo_at || null;
                        nuevaCorteLabel = pChk.fecha_corte_ciclo_label || '';
                    }
                    break;
                }
                fRef = new Date(fRef.getTime() + 3 * 86400 * 1000);
            }
        }
        if (loteVigente) {
            nuevaFechaLabel = la.fecha_entrega_label;
            nuevaVentanaHoraria = la.ventana_horaria_label || nuevaVentanaHoraria;
            nuevaFechaIso = la.fecha_entrega_iso || null;
        }
    }

    if (!nuevaFechaLabel && helpers && typeof helpers.calcularProximaVentanaEntrega === 'function') {
        let fechaRef = new Date();
        for (let intento = 0; intento < 8; intento++) {
            const prox = helpers.calcularProximaVentanaEntrega(pedRow.config_ventanas_corte, fechaRef);
            const corteVencido = prox.fecha_corte_ciclo_at && Date.now() > new Date(prox.fecha_corte_ciclo_at).getTime();
            const esMismaEtiqueta = prox.fecha_entrega_label === String(pedRow.fecha_entrega_label || '');
            const chkCerrado = await client.query(
                `SELECT 1 FROM public.nodos_lotes_estacion
                 WHERE nodo_id = $1 AND fecha_entrega_label = $2
                   AND (COALESCE(estado_canasto, '') = 'ENTREGADO_AL_GESTOR' OR COALESCE(debito_cta_cte_registrado, false) = true OR COALESCE(liquidacion_cerrada, false) = true)
                 LIMIT 1`,
                [Number(pedRow.nodo_id), prox.fecha_entrega_label]
            );
            if (!corteVencido && (!esMismaEtiqueta || !corteOriginalVencido) && chkCerrado.rows.length === 0) {
                nuevaFechaLabel = prox.fecha_entrega_label;
                nuevaVentanaHoraria = prox.ventana_horaria_label || nuevaVentanaHoraria;
                nuevaFechaIso = prox.fecha_entrega_iso || null;
                nuevaCorteAt = prox.fecha_corte_ciclo_at || null;
                nuevaCorteLabel = prox.fecha_corte_ciclo_label || '';
                break;
            }
            fechaRef = new Date(fechaRef.getTime() + 2 * 86400 * 1000);
        }
    }

    if (nuevaFechaLabel && nuevaFechaLabel !== pedRow.fecha_entrega_label) {
        await client.query(
            `UPDATE public.nodos_pedidos_vecinos
             SET fecha_entrega_label = $1,
                 ventana_horaria_label = $2,
                 fecha_entrega_comprometida = COALESCE($3::date, fecha_entrega_comprometida),
                 fecha_corte_ciclo_at = COALESCE($4, fecha_corte_ciclo_at),
                 fecha_corte_ciclo_label = COALESCE(NULLIF($5, ''), fecha_corte_ciclo_label),
                 reprogramado_de_fecha_label = COALESCE(NULLIF($6, ''), reprogramado_de_fecha_label),
                 ciclo_vencido_sin_pago = false,
                 lote_canasto_id = NULL,
                 updated_at = NOW()
             WHERE id = $7`,
            [
                nuevaFechaLabel,
                nuevaVentanaHoraria,
                nuevaFechaIso,
                nuevaCorteAt,
                nuevaCorteLabel,
                String(pedRow.fecha_entrega_label || '').trim(),
                Number(pedRow.id)
            ]
        );
        await client.query(
            `INSERT INTO public.nodos_pedidos_eventos_tracking (
                pedido_id, nodo_id, hito_numero, estado_operativo, origen_evento, actor, detalle
             ) VALUES ($1::int, $2::int, $3::int, $4, $5, $6, $7)`,
            [
                Number(pedRow.id),
                Number(pedRow.nodo_id),
                Math.max(1, Number(pedRow.hito_tracking_actual || 1)),
                String(pedRow.estado_operativo || 'PENDIENTE_TRANSFERENCIA'),
                'REPROGRAMACION_PAGO_TARDIO',
                'Sistema LAMDA',
                `Pago acreditado luego del corte (${pedRow.fecha_entrega_label || 'ciclo anterior'}). Reprogramado automáticamente a ${nuevaFechaLabel}.`
            ]
        );
        return {
            reasignado: true,
            fecha_entrega_label: nuevaFechaLabel,
            fecha_corte_ciclo_label: nuevaCorteLabel,
            reprogramado_de_fecha_label: pedRow.fecha_entrega_label || ''
        };
    }

    return { reasignado: false, fecha_entrega_label: pedRow.fecha_entrega_label };
}

/**
 * Concilia de forma transaccional 1 o N imputaciones de créditos bancarios (`fin_movimientos_bancarios`)
 * contra 1 o M pedidos de Nodos (`nodos_pedidos_vecinos`).
 * - Controla estrictamente que `SUM(monto_aplicado)` por `movimiento_bancario_id` jamás supere `credito`.
 * - Registra el asiento `CREDITO` exacto por cada tramo en `factura_cuenta_corriente_movimientos`,
 *   `nodos_vecinos_movimientos_cc` y `nodos_movimientos_cta_cte` sin duplicar.
 * - Cuando un pedido completa `monto_acreditado_banco >= total_vecino`, pasa a `CONCILIADO_BANCO_LAMDA`,
 *   activa Hito 2 (`EN_PREPARACION`) y libera mercadería a `/deposito-nodos`.
 */
async function conciliarCreditosBancariosNodos(payload = {}, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const rawImputaciones = Array.isArray(payload.imputaciones)
        ? payload.imputaciones
        : (payload.pedido_id ? [{
            pedido_id: payload.pedido_id,
            movimiento_bancario_id: payload.movimiento_bancario_id || null,
            aviso_pago_id: payload.aviso_pago_id || null,
            monto_aplicado: payload.monto_aplicado,
            titular_manual: payload.titular_transferencia || null,
            referencia_manual: payload.comprobante_referencia || null
        }] : []);

    if (rawImputaciones.length === 0) {
        throw new Error('Debés indicar al menos una imputación de pago para conciliar.');
    }

    const responsable = String(payload.responsable || 'Administración LAMDA').trim();
    const client = await db.connect();
    const pedidosCompletadosIds = [];

    try {
        await client.query('BEGIN');

        for (const imp of rawImputaciones) {
            const pid = Number(imp.pedido_id || 0);
            const movBancoId = imp.movimiento_bancario_id ? Number(imp.movimiento_bancario_id) : null;
            if (!pid) throw new Error('Identificador de pedido inválido en la imputación.');

            const pedRes = await client.query(
                `SELECT npv.*,
                        nm.nombre_marca, nm.gestor_nombre, nm.codigo_bunker_cliente,
                        nm.perfil_operativo, nm.modulos_activos, nm.config_ventanas_corte,
                        nm.cliente_madre_bunker_id, nm.codigo_bunker_cliente_madre,
                        COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada,
                        npep.id AS envio_postal_id
                 FROM public.nodos_pedidos_vecinos npv
                 JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                 LEFT JOIN public.nodos_pedidos_envios_postales npep ON npep.pedido_id = npv.id
                 WHERE npv.id = $1
                 FOR UPDATE OF npv`,
                [pid]
            );
            if (pedRes.rows.length === 0) {
                throw new Error(`Pedido #${pid} no encontrado.`);
            }
            const ped = pedRes.rows[0];
            const esSimulacionPed = Boolean(ped.es_simulacion);
            if (esSimulacionPed && movBancoId) {
                const errSimMov = new Error(`Bloqueo Sandbox: no se puede vincular un crédito bancario real de Banco Galicia al pedido simulado #${ped.codigo_pedido}.`);
                errSimMov.statusCode = 400;
                throw errSimMov;
            }
            const estPedConc = String(ped.estado_operativo || '').toUpperCase();
            if (estPedConc === 'ANULADO' || estPedConc === 'DEVUELTO_SIN_ENTREGAR') {
                throw new Error(`El pedido #${ped.codigo_pedido} está ${estPedConc === 'ANULADO' ? 'ANULADO' : 'DEVUELTO'} y no admite imputación.`);
            }
            if (esPedidoPagoConfirmadoNodos(ped)) {
                continue;
            }

            const totalPedido = Number(ped.total_vecino || 0);
            const yaAcreditadoPedido = Number(ped.monto_acreditado_banco || 0);
            const saldoPendientePedido = Math.max(0, Number((totalPedido - yaAcreditadoPedido).toFixed(2)));
            if (saldoPendientePedido <= 0.01) continue;

            let movBanco = null;
            let cuitOrigen = null;
            let cbuOrigen = null;
            let titularBanco = '';
            let fechaBanco = new Date();
            let referenciaBanco = '';

            if (movBancoId) {
                const movRes = await client.query(
                    `SELECT * FROM public.fin_movimientos_bancarios WHERE id = $1 FOR UPDATE`,
                    [movBancoId]
                );
                if (movRes.rows.length === 0) {
                    throw new Error(`Movimiento bancario #${movBancoId} no encontrado.`);
                }
                movBanco = movRes.rows[0];
                if (movBanco.cliente_id) {
                    const errB2b = new Error(`El movimiento bancario #${movBancoId} ya fue imputado a un cliente mayorista en Cuentas Bancarias.`);
                    errB2b.statusCode = 409;
                    throw errB2b;
                }
                const dupCheck = await client.query(
                    `SELECT id FROM public.nodos_pedidos_cobros_banco WHERE pedido_id = $1 AND movimiento_bancario_id = $2 LIMIT 1`,
                    [pid, movBancoId]
                );
                if (dupCheck.rows.length > 0) {
                    continue; // Idempotencia: ya estaba vinculado a este pedido
                }

                const yaUsadoMov = await obtenerMontoUsadoMovimientoBancoTx(client, movBancoId);
                const dispMov = Number((Number(movBanco.credito || 0) - yaUsadoMov).toFixed(2));
                if (dispMov <= 0.01) {
                    const errAgot = new Error(`El crédito bancario #${movBancoId} ya fue imputado en su totalidad.`);
                    errAgot.statusCode = 409;
                    throw errAgot;
                }

                const montoSolicitado = imp.monto_aplicado !== undefined && imp.monto_aplicado !== null && imp.monto_aplicado !== ''
                    ? Number(imp.monto_aplicado)
                    : Math.min(dispMov, saldoPendientePedido);

                if (!Number.isFinite(montoSolicitado) || montoSolicitado <= 0) {
                    throw new Error('El monto a aplicar debe ser mayor a $0.');
                }
                if (montoSolicitado > dispMov + 0.05) {
                    throw new Error(`El monto a aplicar ($${montoSolicitado.toLocaleString('es-AR')}) supera el saldo disponible del movimiento bancario ($${dispMov.toLocaleString('es-AR')}).`);
                }
                if (montoSolicitado > saldoPendientePedido + 1.00) {
                    throw new Error(`El monto a aplicar ($${montoSolicitado.toLocaleString('es-AR')}) supera el saldo pendiente del pedido #${ped.codigo_pedido} ($${saldoPendientePedido.toLocaleString('es-AR')}).`);
                }
                imp._montoEfectivo = Number(Math.min(montoSolicitado, saldoPendientePedido).toFixed(2));

                const ext = cuentasBancariasService.extraerDatosBancariosDeConcepto(movBanco.concepto, movBanco.cuit_extraido);
                cuitOrigen = ext.cuit || movBanco.cuit_extraido || null;
                cbuOrigen = ext.cbu || movBanco.metadata_adicional?.cbu_detectado || null;
                titularBanco = normalizarTextoComparacionBancaria(
                    ext.titular || movBanco.metadata_adicional?.nombre_entidad_ia || imp.titular_manual || ped.vecino_nombre
                );
                fechaBanco = movBanco.fecha_movimiento || new Date();
                referenciaBanco = `GALICIA-MOV-${movBancoId}`;
            } else {
                const montoManual = imp.monto_aplicado !== undefined && imp.monto_aplicado !== null && imp.monto_aplicado !== ''
                    ? Number(imp.monto_aplicado)
                    : saldoPendientePedido;
                if (!Number.isFinite(montoManual) || montoManual <= 0 || montoManual > saldoPendientePedido + 1.00) {
                    throw new Error(`Monto inválido para conciliar el pedido #${ped.codigo_pedido}.`);
                }
                imp._montoEfectivo = Number(Math.min(montoManual, saldoPendientePedido).toFixed(2));
                titularBanco = normalizarTextoComparacionBancaria(
                    imp.titular_manual || ped.titular_transferencia || ped.vecino_nombre
                );
                referenciaBanco = String(imp.referencia_manual || `TRF-${ped.codigo_pedido}`).trim();
            }

            const montoAplicar = imp._montoEfectivo;
            const nuevoAcreditado = Number((yaAcreditadoPedido + montoAplicar).toFixed(2));
            const quedaCompleto = nuevoAcreditado >= totalPedido - 0.50;

            // 1. Impactar asiento CREDITO exacto por `montoAplicar` en Cuenta Corriente operativa del Nodo (omitido en Modo Prueba)
            let movCcFacturaId = null;
            let saldoResultanteCc = 0;
            if (!esSimulacionPed && helpers.resolverCuentaContableOperativaNodo && helpers.recalcularSaldosCuentaMadreBunker) {
                const destCc = await helpers.resolverCuentaContableOperativaNodo(client, ped);
                if (destCc.ccId) {
                    const etiquetaTramo = (!quedaCompleto || yaAcreditadoPedido > 0)
                        ? ` [Tramo $${montoAplicar.toLocaleString('es-AR')} de $${totalPedido.toLocaleString('es-AR')}]`
                        : '';
                    const etiquetaMov = movBancoId ? ` [MovBanco #${movBancoId}]` : '';
                    const descBaseCc = `Transferencia Vecino #${ped.codigo_pedido} (${ped.vecino_nombre} · Titular: ${titularBanco})${etiquetaTramo} acreditada en Banco Galicia${etiquetaMov}`;
                    const descCc = destCc.usaCuentaMadreUnificada
                        ? agregarReferenciaNodoADescripcion(descBaseCc, ped.nombre_marca)
                        : descBaseCc;

                    const insMovCc = await client.query(
                        `INSERT INTO public.factura_cuenta_corriente_movimientos (
                            cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                            tipo_comprobante, comprobante_id, descripcion, fecha_movimiento,
                            creado_en, metadatos
                         ) VALUES ($1, 'CREDITO', $2, 0, 'TRANSFERENCIA_VECINO_NODO', NULL, $3, NOW(), NOW(), $4)
                         RETURNING id`,
                        [
                            destCc.ccId,
                            montoAplicar,
                            descCc,
                            JSON.stringify({
                                pedido_id: ped.id,
                                codigo_pedido: ped.codigo_pedido,
                                nodo_id: ped.nodo_id,
                                nodo_marca: ped.nombre_marca || null,
                                usa_cuenta_madre_unificada: destCc.usaCuentaMadreUnificada,
                                codigo_bunker_cuenta_impactada: destCc.codigoBunkerDestino,
                                vecino_nombre: ped.vecino_nombre,
                                titular_normalizado: titularBanco,
                                cuit_origen: cuitOrigen,
                                cbu_origen: cbuOrigen,
                                movimiento_bancario_id: movBancoId,
                                monto_tramo: montoAplicar,
                                total_pedido: totalPedido,
                                referencia: referenciaBanco
                            })
                        ]
                    );
                    movCcFacturaId = Number(insMovCc.rows[0].id);
                    saldoResultanteCc = await helpers.recalcularSaldosCuentaMadreBunker(client, destCc.ccId);
                }
            }

            // 2. Insertar fila en nodos_pedidos_cobros_banco (omitido en Modo Prueba)
            if (!esSimulacionPed) {
                await client.query(
                    `INSERT INTO public.nodos_pedidos_cobros_banco (
                        pedido_id, nodo_id, vecino_id, movimiento_bancario_id, aviso_pago_id,
                        monto_aplicado, fecha_banco, cuit_origen, cbu_origen, titular_banco,
                        referencia_banco, movimiento_pago_cc_id, conciliado_por, created_at
                     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())`,
                    [
                        pid,
                        Number(ped.nodo_id),
                        ped.vecino_id ? Number(ped.vecino_id) : null,
                        movBancoId,
                        imp.aviso_pago_id ? Number(imp.aviso_pago_id) : null,
                        montoAplicar,
                        fechaBanco,
                        cuitOrigen,
                        cbuOrigen,
                        titularBanco,
                        referenciaBanco,
                        movCcFacturaId,
                        responsable
                    ]
                );
            }

            // 3. Actualizar metadata en fin_movimientos_bancarios para trazabilidad cruzada con Cuentas Bancarias (:3004)
            if (!esSimulacionPed && movBancoId && movBanco) {
                const metaPrev = (movBanco.metadata_adicional && typeof movBanco.metadata_adicional === 'object')
                    ? movBanco.metadata_adicional
                    : {};
                const pedsPrev = Array.isArray(metaPrev.nodos_pedidos_codigos) ? metaPrev.nodos_pedidos_codigos : [];
                if (!pedsPrev.includes(ped.codigo_pedido)) pedsPrev.push(ped.codigo_pedido);
                const metaNueva = {
                    ...metaPrev,
                    canal_nodos: true,
                    nodos_pedidos_codigos: pedsPrev
                };
                await client.query(
                    `UPDATE public.fin_movimientos_bancarios
                     SET metadata_adicional = $2::jsonb
                     WHERE id = $1`,
                    [movBancoId, JSON.stringify(metaNueva)]
                );
            }

            // 4. Aprender titular / CUIT / CBU del emisor en nodos_alias_vecinos_aprendidos (omitido en Modo Prueba)
            if (!esSimulacionPed && titularBanco) {
                const exAl = await client.query(
                    `SELECT id FROM public.nodos_alias_vecinos_aprendidos
                     WHERE nodo_id = $1 AND titular_normalizado = $2
                     LIMIT 1 FOR UPDATE`,
                    [ped.nodo_id, titularBanco]
                );
                const etiquetaBancoOrigen = movBancoId ? 'Banco Galicia (Extracto)' : 'Transferencia Bancaria';
                if (exAl.rows.length > 0) {
                    await client.query(
                        `UPDATE public.nodos_alias_vecinos_aprendidos
                         SET vecino_id = COALESCE($2, vecino_id),
                             vecino_nombre = $3,
                             cuit_cuil_origen = COALESCE($4, cuit_cuil_origen),
                             cbu_cvu_origen = COALESCE($5, cbu_cvu_origen),
                             billetera_banco_origen = $6,
                             usos_confirmados = usos_confirmados + 1,
                             updated_at = NOW()
                         WHERE id = $1`,
                        [exAl.rows[0].id, ped.vecino_id, ped.vecino_nombre, cuitOrigen, cbuOrigen, etiquetaBancoOrigen]
                    );
                } else {
                    await client.query(
                        `INSERT INTO public.nodos_alias_vecinos_aprendidos (
                            nodo_id, vecino_id, vecino_nombre, titular_normalizado,
                            cuit_cuil_origen, cbu_cvu_origen, billetera_banco_origen, usos_confirmados, updated_at
                         ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, NOW())`,
                        [ped.nodo_id, ped.vecino_id, ped.vecino_nombre, titularBanco, cuitOrigen, cbuOrigen, etiquetaBancoOrigen]
                    );
                }
            }

            // 5. Subcuenta del vecino y libro auxiliar de Nodos por el tramo acreditado
            if (ped.vecino_id && helpers.recalcularSaldoSubcuentaVecino) {
                if (!esSimulacionPed) {
                    await client.query(
                        `UPDATE public.nodos_vecinos
                         SET titular_transferencia_habitual = COALESCE($1, titular_transferencia_habitual),
                             updated_at = NOW()
                         WHERE id = $2`,
                        [titularBanco || null, ped.vecino_id]
                    );
                }
                await client.query(
                    `INSERT INTO public.nodos_vecinos_movimientos_cc (
                        nodo_id, vecino_id, pedido_vecino_id, lote_canasto_id,
                        tipo_movimiento, naturaleza, monto, saldo_resultante,
                        medio_pago, concepto, referencia_externa, es_simulacion
                     ) VALUES ($1, $2, $3, $4, 'CREDITO_TRANSFERENCIA_LAMDA', 'CREDITO', $5, 0, 'TRANSFERENCIA', $6, $7, $8)`,
                    [
                        ped.nodo_id,
                        ped.vecino_id,
                        ped.id,
                        ped.lote_canasto_id || null,
                        montoAplicar,
                        `Transferencia acreditada (${titularBanco}) — Pedido #${ped.codigo_pedido}`,
                        referenciaBanco,
                        esSimulacionPed
                    ]
                );
                await helpers.recalcularSaldoSubcuentaVecino(client, ped.vecino_id);
            }

            await client.query(
                `INSERT INTO public.nodos_movimientos_cta_cte (
                    nodo_id, lote_canasto_id, pedido_vecino_id, tipo_movimiento, signo,
                    monto, saldo_resultante, concepto, referencia_externa, es_simulacion
                 ) VALUES ($1, $2, $3, 'CREDITO_TRANSFERENCIA_VECINO', -1, $4, $5, $6, $7, $8)`,
                [
                    ped.nodo_id,
                    ped.lote_canasto_id || null,
                    ped.id,
                    montoAplicar,
                    saldoResultanteCc,
                    `Transferencia conciliada en Banco Galicia: #${ped.codigo_pedido} (${ped.vecino_nombre} · Titular: ${titularBanco})`,
                    referenciaBanco,
                    esSimulacionPed
                ]
            );

            // 6. Marcar aviso(s) asociado(s) como CONCILIADO
            if (imp.aviso_pago_id) {
                await client.query(
                    `UPDATE public.nodos_pedidos_avisos_pago
                     SET estado_aviso = 'CONCILIADO',
                         movimiento_bancario_id = COALESCE($2, movimiento_bancario_id),
                         updated_at = NOW()
                     WHERE id = $1 AND pedido_id = $3`,
                    [Number(imp.aviso_pago_id), movBancoId, pid]
                );
            } else if (quedaCompleto) {
                await client.query(
                    `UPDATE public.nodos_pedidos_avisos_pago
                     SET estado_aviso = 'CONCILIADO',
                         movimiento_bancario_id = COALESCE(movimiento_bancario_id, $2),
                         updated_at = NOW()
                     WHERE pedido_id = $1 AND estado_aviso <> 'CONCILIADO'`,
                    [pid, movBancoId]
                );
            } else {
                await client.query(
                    `UPDATE public.nodos_pedidos_avisos_pago
                     SET estado_aviso = 'CONCILIADO',
                         movimiento_bancario_id = COALESCE(movimiento_bancario_id, $2),
                         updated_at = NOW()
                     WHERE id = (
                         SELECT id FROM public.nodos_pedidos_avisos_pago
                         WHERE pedido_id = $1 AND estado_aviso <> 'CONCILIADO'
                           AND ABS(monto_informado - $3) <= 2
                         ORDER BY id ASC LIMIT 1
                     )`,
                    [pid, movBancoId, montoAplicar]
                );
            }

            // 7. Actualizar estado del pedido (liberando mercadería recién cuando quedaCompleto === true)
            await client.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET medio_pago = 'TRANSFERENCIA',
                     monto_acreditado_banco = $1,
                     estado_pago = $2,
                     titular_transferencia = COALESCE($3, titular_transferencia),
                     comprobante_referencia = $4,
                     fecha_conciliacion_pago = CASE WHEN $5 THEN NOW() ELSE fecha_conciliacion_pago END,
                     impactado_cta_cte_pago = $5,
                     reserva_stock_estado = CASE WHEN $8::boolean THEN 'SIMULADA' WHEN $5 THEN 'CONFIRMADA' ELSE reserva_stock_estado END,
                     reserva_stock_expira_at = CASE WHEN ($5 OR $8::boolean) THEN NULL ELSE reserva_stock_expira_at END,
                     ciclo_vencido_sin_pago = CASE WHEN $5 THEN false ELSE ciclo_vencido_sin_pago END,
                     movimiento_pago_cc_id = CASE WHEN $8::boolean THEN NULL ELSE COALESCE($6, movimiento_pago_cc_id) END,
                     reclamo_pago_no_recibido = false,
                     reclamo_pago_motivo = NULL,
                     updated_at = NOW()
                 WHERE id = $7`,
                [
                    nuevoAcreditado,
                    quedaCompleto ? 'CONCILIADO_BANCO_LAMDA' : 'PAGO_PARCIAL_ACREDITADO',
                    titularBanco || null,
                    referenciaBanco,
                    quedaCompleto,
                    movCcFacturaId,
                    pid,
                    esSimulacionPed
                ]
            );

            if (quedaCompleto) {
                if (!esSimulacionPed) {
                    pedidosCompletadosIds.push(pid);
                }
                await _asegurarVentanaCanastoVigenteAlConciliarVecinal(client, ped, helpers);

                if (helpers.registrarTransicionHitoPedidoVecino && Number(ped.hito_tracking_actual || 1) < 2) {
                    const modsPed = (ped.modulos_activos && typeof ped.modulos_activos === 'object') ? ped.modulos_activos : {};
                    const perfilUp = String(ped.perfil_operativo || 'VECINOS').toUpperCase();
                    const usaCanastoPed = modsPed.canasto_consolidado !== undefined
                        ? Boolean(modsPed.canasto_consolidado)
                        : !['REDES', 'ECOMMERCE_FULFILLMENT'].includes(perfilUp);
                    const esFulfillment = !ped.lote_canasto_id && (
                        Boolean(ped.envio_postal_id) ||
                        ['PAQUETERIA_DOMICILIO', 'PAQUETERIA_SUCURSAL', 'ENCOMIENDA', 'ENVIO_POSTAL'].includes(String(ped.modalidad_entrega || '').toUpperCase()) ||
                        !usaCanastoPed
                    );
                    await helpers.registrarTransicionHitoPedidoVecino(client, ped.id, 2, {
                        estadoOverride: esFulfillment ? 'EN_PREPARACION' : 'CONFIRMADO_VECINO',
                        origen: 'CONCILIACION_BANCO_GALICIA',
                        actor: responsable,
                        detalle: `Pago acreditado en Banco Galicia · Pedido #${ped.codigo_pedido} habilitado para preparación`
                    });
                }
            }
        }

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    if (helpers.sincronizarCanastosEstacionNodos) {
        await helpers.sincronizarCanastosEstacionNodos();
    } else if (helpers.sincronizarNodosConCircuitoOperativoLamda && pedidosCompletadosIds.length > 0) {
        if (pedidosCompletadosIds.length === 1) {
            await helpers.sincronizarNodosConCircuitoOperativoLamda(null, { pedidoId: pedidosCompletadosIds[0] });
        } else {
            await helpers.sincronizarNodosConCircuitoOperativoLamda();
        }
    }

    return {
        ok: true,
        pedidos_completados_ids: pedidosCompletadosIds
    };
}

/**
 * Calcula el monto total ya imputado de un movimiento bancario dentro del canal Nodos
 * (sumando imputaciones directas a pedidos y acreditaciones de saldo real a favor de vecinos).
 */
async function obtenerMontoUsadoMovimientoBancoTx(client, movBancoId) {
    const mid = Number(movBancoId || 0);
    if (!Number.isFinite(mid) || mid <= 0) return 0;
    const [cobRes, custRes] = await Promise.all([
        client.query(
            `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric(14,2) AS usado
             FROM public.nodos_pedidos_cobros_banco
             WHERE movimiento_bancario_id = $1::int`,
            [mid]
        ),
        client.query(
            `SELECT COALESCE(SUM(monto), 0)::numeric(14,2) AS usado
             FROM public.nodos_vecinos_movimientos_cc
             WHERE referencia_externa = $1
               AND tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
               AND COALESCE(estado_imputacion, 'APLICADO') = 'APLICADO'
               AND COALESCE(es_simulacion, false) = false`,
            [`GALICIA-MOV-${mid}`]
        )
    ]);
    return Number((Number(cobRes.rows[0]?.usado || 0) + Number(custRes.rows[0]?.usado || 0)).toFixed(2));
}

/**
 * Acredita un movimiento bancario real entrante como Saldo Real a Favor (`es_simulacion = false`)
 * en la custodia de LAMDA para un vecino verificado/real de un Nodo (incluso si el Nodo está en MODO_PRUEBA).
 */
async function acreditarSaldoFavorVecinoDesdeBanco(payload = {}, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const movBancoId = Number(payload.movimiento_bancario_id || 0);
    const vecinoId = Number(payload.vecino_id || 0);
    const responsable = String(payload.responsable || 'Administración LAMDA').trim().slice(0, 120);

    if (!Number.isInteger(movBancoId) || movBancoId <= 0) {
        const err = new Error('Identificador de movimiento bancario inválido.');
        err.statusCode = 400;
        throw err;
    }
    if (!Number.isInteger(vecinoId) || vecinoId <= 0) {
        const err = new Error('Identificador de cliente final (vecino) inválido.');
        err.statusCode = 400;
        throw err;
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const movRes = await client.query(
            `SELECT * FROM public.fin_movimientos_bancarios WHERE id = $1::int FOR UPDATE`,
            [movBancoId]
        );
        if (movRes.rows.length === 0) {
            const err = new Error(`Movimiento bancario #${movBancoId} no encontrado.`);
            err.statusCode = 404;
            throw err;
        }
        const movBanco = movRes.rows[0];
        if (Number(movBanco.credito || 0) <= 0.01) {
            const err = new Error('Solo se pueden acreditar créditos bancarios entrantes como saldo a favor.');
            err.statusCode = 400;
            throw err;
        }
        if (movBanco.cliente_id) {
            const err = new Error(`El movimiento bancario #${movBancoId} ya se encuentra vinculado a un cliente B2B en Cuentas Bancarias.`);
            err.statusCode = 409;
            err.code = 'MOVIMIENTO_YA_VINCULADO_B2B';
            throw err;
        }

        const yaUsado = await obtenerMontoUsadoMovimientoBancoTx(client, movBancoId);
        const dispMov = Number((Number(movBanco.credito || 0) - yaUsado).toFixed(2));
        if (dispMov <= 0.01) {
            const err = new Error(`El crédito bancario #${movBancoId} ya fue imputado en su totalidad dentro del canal Nodos.`);
            err.statusCode = 409;
            err.code = 'MOVIMIENTO_YA_VINCULADO_NODO';
            throw err;
        }

        const montoSolicitado = payload.monto_aplicado !== undefined && payload.monto_aplicado !== null && payload.monto_aplicado !== ''
            ? Number(payload.monto_aplicado)
            : dispMov;
        if (!Number.isFinite(montoSolicitado) || montoSolicitado <= 0.01 || montoSolicitado > dispMov + 0.01) {
            const err = new Error(`Monto inválido para acreditar como saldo a favor (disponible: $${dispMov.toLocaleString('es-AR')}).`);
            err.statusCode = 400;
            throw err;
        }
        const montoAplicar = Number(Math.min(montoSolicitado, dispMov).toFixed(2));

        const vecRes = await client.query(
            `SELECT nv.*,
                    nm.slug AS nodo_slug, nm.nombre_marca, nm.codigo_bunker_cliente,
                    nm.cliente_madre_bunker_id, nm.codigo_bunker_cliente_madre,
                    COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(nm.activo, true) AS nodo_activo
             FROM public.nodos_vecinos nv
             JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
             WHERE nv.id = $1::int
             FOR UPDATE OF nv`,
            [vecinoId]
        );
        if (vecRes.rows.length === 0) {
            const err = new Error('Cliente final del Nodo no encontrado.');
            err.statusCode = 404;
            throw err;
        }
        const vec = vecRes.rows[0];
        if (vec.activo === false || vec.nodo_activo === false) {
            const err = new Error('La ficha del cliente o del Nodo se encuentra archivada.');
            err.statusCode = 409;
            throw err;
        }
        if (vec.es_simulacion === true && !vec.telefono_verificado_at) {
            const err = new Error('Solo se puede acreditar dinero real a clientes verificados por OTP o fichas reales.');
            err.statusCode = 400;
            throw err;
        }
        if (vec.es_simulacion === true && vec.telefono_verificado_at) {
            await client.query(
                `UPDATE public.nodos_vecinos SET es_simulacion = false, updated_at = NOW() WHERE id = $1::int`,
                [vec.id]
            );
        }

        const ext = cuentasBancariasService.extraerDatosBancariosDeConcepto(movBanco.concepto, movBanco.cuit_extraido);
        const cuitOrigen = ext.cuit || (movBanco.cuit_extraido ? String(movBanco.cuit_extraido).replace(/\D+/g, '') : null) || null;
        const cbuOrigen = ext.cbu || movBanco.metadata_adicional?.cbu_detectado || null;
        const titularBanco = normalizarTextoComparacionBancaria(
            ext.titular || movBanco.metadata_adicional?.nombre_entidad_ia || vec.nombre_completo
        );
        const codigoVecino = vec.codigo_vecino || `VEC-${String(vec.nodo_id).padStart(2, '0')}-${String(vec.id).padStart(4, '0')}`;
        const referenciaBanco = `GALICIA-MOV-${movBancoId}`;

        // 1. Acreditar Cuenta Corriente operativa del Nodo (Cuenta Madre Unificada, 1 sola vez)
        let movCcFacturaId = null;
        let saldoResultanteCc = 0;
        let destCc = { ccId: null, usaCuentaMadreUnificada: false, codigoBunkerDestino: vec.codigo_bunker_cliente || null };
        if (helpers.resolverCuentaContableOperativaNodo && helpers.recalcularSaldosCuentaMadreBunker) {
            destCc = await helpers.resolverCuentaContableOperativaNodo(client, {
                nodo_id: vec.nodo_id,
                nombre_marca: vec.nombre_marca,
                codigo_bunker_cliente: vec.codigo_bunker_cliente,
                cliente_madre_bunker_id: vec.cliente_madre_bunker_id,
                codigo_bunker_cliente_madre: vec.codigo_bunker_cliente_madre,
                usar_cuenta_madre_unificada: vec.usar_cuenta_madre_unificada
            });
            if (destCc.ccId) {
                const descBase = `Saldo a favor Vecino ${vec.nombre_completo} (${codigoVecino} · Titular: ${titularBanco}) acreditado en Banco Galicia [MovBanco #${movBancoId}]`;
                const descCc = destCc.usaCuentaMadreUnificada
                    ? agregarReferenciaNodoADescripcion(descBase, vec.nombre_marca)
                    : descBase;
                const insMovCc = await client.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (
                        cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                        tipo_comprobante, comprobante_id, descripcion, fecha_movimiento,
                        creado_en, metadatos
                     ) VALUES ($1, 'CREDITO', $2, 0, 'SALDO_FAVOR_VECINO_NODO', NULL, $3, NOW(), NOW(), $4)
                     RETURNING id`,
                    [
                        destCc.ccId,
                        montoAplicar,
                        descCc,
                        JSON.stringify({
                            tipo: 'CUSTODIA_SALDO_FAVOR',
                            movimiento_bancario_id: movBancoId,
                            nodo_id: Number(vec.nodo_id),
                            nodo_marca: vec.nombre_marca,
                            vecino_id: Number(vec.id),
                            codigo_vecino: codigoVecino,
                            vecino_nombre: vec.nombre_completo,
                            titular_normalizado: titularBanco,
                            cuit_origen: cuitOrigen,
                            cbu_origen: cbuOrigen,
                            usa_cuenta_madre_unificada: destCc.usaCuentaMadreUnificada,
                            codigo_bunker_cuenta_impactada: destCc.codigoBunkerDestino,
                            monto_tramo: montoAplicar,
                            referencia: referenciaBanco,
                            responsable
                        })
                    ]
                );
                movCcFacturaId = Number(insMovCc.rows[0].id);
                saldoResultanteCc = await helpers.recalcularSaldosCuentaMadreBunker(client, destCc.ccId);
            }
        }

        // 2. Asiento en libro auxiliar de Nodos
        await client.query(
            `INSERT INTO public.nodos_movimientos_cta_cte (
                nodo_id, lote_canasto_id, pedido_vecino_id, tipo_movimiento, signo,
                monto, saldo_resultante, concepto, referencia_externa, es_simulacion
             ) VALUES ($1, NULL, NULL, 'CREDITO_SALDO_FAVOR_VECINO', -1, $2, $3, $4, $5, false)`,
            [
                vec.nodo_id,
                montoAplicar,
                saldoResultanteCc,
                `Saldo real a favor acreditado en Banco Galicia: ${vec.nombre_completo} (${codigoVecino} · Titular: ${titularBanco})`,
                referenciaBanco
            ]
        );

        // 3. Asiento real en Subcuenta / Custodia LAMDA del vecino
        const insVecMov = await client.query(
            `INSERT INTO public.nodos_vecinos_movimientos_cc (
                nodo_id, vecino_id, pedido_vecino_id, lote_canasto_id,
                tipo_movimiento, naturaleza, monto, saldo_resultante,
                medio_pago, custodia_origen, estado_imputacion, concepto, referencia_externa, es_simulacion
             ) VALUES ($1, $2, NULL, NULL, 'CREDITO_SALDO_FAVOR_BANCO', 'CREDITO', $3, 0, 'TRANSFERENCIA', 'LAMDA', 'APLICADO', $4, $5, false)
             RETURNING id`,
            [
                vec.nodo_id,
                vec.id,
                montoAplicar,
                `Transferencia real acreditada a favor (${titularBanco}) — Custodia LAMDA`,
                referenciaBanco
            ]
        );
        const movVecCcId = Number(insVecMov.rows[0].id);

        await client.query(
            `UPDATE public.nodos_vecinos
             SET titular_transferencia_habitual = COALESCE($1, titular_transferencia_habitual),
                 updated_at = NOW()
             WHERE id = $2::int`,
            [titularBanco || null, vec.id]
        );
        const nuevoSaldoVecino = helpers.recalcularSaldoSubcuentaVecino
            ? await helpers.recalcularSaldoSubcuentaVecino(client, vec.id)
            : 0;

        // 4. Aprendizaje automático de CUIT/CBU/Titular en nodos_alias_vecinos_aprendidos
        if (titularBanco) {
            const exAl = await client.query(
                `SELECT id FROM public.nodos_alias_vecinos_aprendidos
                 WHERE nodo_id = $1 AND titular_normalizado = $2
                 LIMIT 1 FOR UPDATE`,
                [vec.nodo_id, titularBanco]
            );
            if (exAl.rows.length > 0) {
                await client.query(
                    `UPDATE public.nodos_alias_vecinos_aprendidos
                     SET vecino_id = COALESCE($2, vecino_id),
                         vecino_nombre = $3,
                         cuit_cuil_origen = COALESCE($4, cuit_cuil_origen),
                         cbu_cvu_origen = COALESCE($5, cbu_cvu_origen),
                         billetera_banco_origen = 'Banco Galicia (Extracto)',
                         usos_confirmados = usos_confirmados + 1,
                         updated_at = NOW()
                     WHERE id = $1`,
                    [exAl.rows[0].id, vec.id, vec.nombre_completo, cuitOrigen, cbuOrigen]
                );
            } else {
                await client.query(
                    `INSERT INTO public.nodos_alias_vecinos_aprendidos (
                        nodo_id, vecino_id, vecino_nombre, titular_normalizado,
                        cuit_cuil_origen, cbu_cvu_origen, billetera_banco_origen, usos_confirmados, updated_at
                     ) VALUES ($1, $2, $3, $4, $5, $6, 'Banco Galicia (Extracto)', 1, NOW())`,
                    [vec.nodo_id, vec.id, vec.nombre_completo, titularBanco, cuitOrigen, cbuOrigen]
                );
            }
        }

        // 5. Trazabilidad en fin_movimientos_bancarios.metadata_adicional
        const metaPrev = (movBanco.metadata_adicional && typeof movBanco.metadata_adicional === 'object')
            ? movBanco.metadata_adicional
            : {};
        const custPrev = Array.isArray(metaPrev.nodos_custodia_vecinos) ? metaPrev.nodos_custodia_vecinos : [];
        custPrev.push({
            movimiento_vecino_cc_id: movVecCcId,
            movimiento_cc_factura_id: movCcFacturaId,
            vecino_id: Number(vec.id),
            codigo_vecino: codigoVecino,
            vecino_nombre: vec.nombre_completo,
            nodo_id: Number(vec.nodo_id),
            nodo_slug: vec.nodo_slug,
            nodo_marca: vec.nombre_marca,
            cuenta_madre_codigo: destCc.codigoBunkerDestino || vec.codigo_bunker_cliente_madre || vec.codigo_bunker_cliente || null,
            monto_aplicado: montoAplicar,
            fecha: new Date().toISOString()
        });
        await client.query(
            `UPDATE public.fin_movimientos_bancarios
             SET metadata_adicional = $2::jsonb
             WHERE id = $1::int`,
            [
                movBancoId,
                JSON.stringify({
                    ...metaPrev,
                    canal_nodos: true,
                    nodos_custodia_vecinos: custPrev
                })
            ]
        );

        const vecPostRes = await client.query(
            'SELECT saldo_actual, saldo_custodia_lamda FROM public.nodos_vecinos WHERE id = $1::int',
            [vec.id]
        );
        await client.query('COMMIT');

        return {
            ok: true,
            modo: 'SALDO_FAVOR',
            movimiento_bancario_id: movBancoId,
            vecino_id: Number(vec.id),
            codigo_vecino: codigoVecino,
            vecino_nombre: vec.nombre_completo,
            nodo_id: Number(vec.nodo_id),
            nodo_marca: vec.nombre_marca,
            nodo_modo_prueba: Boolean(vec.nodo_modo_prueba),
            cuenta_madre_codigo: destCc.codigoBunkerDestino || vec.codigo_bunker_cliente_madre || vec.codigo_bunker_cliente || null,
            monto_aplicado: montoAplicar,
            movimiento_vecino_cc_id: movVecCcId,
            movimiento_cc_factura_id: movCcFacturaId,
            saldo_actual_vecino: Number(vecPostRes.rows[0]?.saldo_actual ?? nuevoSaldoVecino),
            saldo_custodia_lamda: Number(vecPostRes.rows[0]?.saldo_custodia_lamda ?? montoAplicar)
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Revierte de forma transaccional y segura la vinculación de un movimiento bancario con el canal Nodos
 * (ya sea cobro a Pedido #NB-... o acreditación de Saldo Real a Favor), bloqueando con HTTP 409 si el saldo
 * ya fue consumido en compras o si el pedido ya entró en armado/despacho.
 */
async function desvincularMovimientoBancarioNodo(movimientoBancarioId, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const movBancoId = Number(movimientoBancarioId || 0);
    if (!Number.isInteger(movBancoId) || movBancoId <= 0) {
        const err = new Error('Identificador de movimiento bancario inválido.');
        err.statusCode = 400;
        throw err;
    }

    const refBanco = `GALICIA-MOV-${movBancoId}`;
    const client = await db.connect();
    let huboReversionPedido = false;
    try {
        await client.query('BEGIN');

        const movRes = await client.query(
            `SELECT * FROM public.fin_movimientos_bancarios WHERE id = $1::int FOR UPDATE`,
            [movBancoId]
        );
        if (movRes.rows.length === 0) {
            const err = new Error(`Movimiento bancario #${movBancoId} no encontrado.`);
            err.statusCode = 404;
            throw err;
        }
        const movBanco = movRes.rows[0];

        const [cobrosRes, custRes, reintRes] = await Promise.all([
            client.query(
                `SELECT cb.*, npv.codigo_pedido, npv.estado_operativo, npv.vecino_id AS ped_vecino_id,
                        npv.total_vecino, COALESCE(npv.saldo_favor_aplicado_lamda, 0)::numeric(14,2) AS saldo_favor_aplicado_lamda,
                        npv.lote_canasto_id, npv.presupuesto_id_local,
                        nm.nombre_marca, nm.codigo_bunker_cliente, nm.cliente_madre_bunker_id,
                        nm.codigo_bunker_cliente_madre, COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada
                 FROM public.nodos_pedidos_cobros_banco cb
                 JOIN public.nodos_pedidos_vecinos npv ON npv.id = cb.pedido_id
                 JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
                 WHERE cb.movimiento_bancario_id = $1::int
                 FOR UPDATE OF npv`,
                [movBancoId]
            ),
            client.query(
                `SELECT nvcc.*, nv.saldo_custodia_lamda, nv.nombre_completo,
                        nm.nombre_marca, nm.codigo_bunker_cliente, nm.cliente_madre_bunker_id,
                        nm.codigo_bunker_cliente_madre, COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada
                 FROM public.nodos_vecinos_movimientos_cc nvcc
                 JOIN public.nodos_vecinos nv ON nv.id = nvcc.vecino_id
                 JOIN public.nodos_maestro nm ON nm.id = nvcc.nodo_id
                 WHERE nvcc.referencia_externa = $1
                   AND nvcc.tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
                   AND COALESCE(nvcc.estado_imputacion, 'APLICADO') = 'APLICADO'
                   AND COALESCE(nvcc.es_simulacion, false) = false
                 FOR UPDATE OF nv`,
                [refBanco]
            ),
            client.query(
                `SELECT r.*, nv.nombre_completo,
                        nm.nombre_marca, nm.codigo_bunker_cliente, nm.cliente_madre_bunker_id,
                        nm.codigo_bunker_cliente_madre, COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada
                 FROM public.nodos_vecinos_reintegros r
                 JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
                 JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
                 WHERE r.movimiento_bancario_id = $1::int
                   AND r.estado = 'COMPLETADO'
                 FOR UPDATE OF r, nv`,
                [movBancoId]
            )
        ]);

        if (cobrosRes.rows.length === 0 && custRes.rows.length === 0 && reintRes.rows.length === 0) {
            const err = new Error(`El movimiento bancario #${movBancoId} no tiene vinculaciones activas en Tiendas Nodo.`);
            err.statusCode = 404;
            throw err;
        }

        // Guardias previas antes de modificar ninguna fila
        const sumaCustodiaMov = custRes.rows.reduce((s, r) => s + Number(r.monto || 0), 0);
        if (custRes.rows.length > 0) {
            const custodiaDisponibleVec = Number(custRes.rows[0].saldo_custodia_lamda || 0);
            if (custodiaDisponibleVec + 0.01 < sumaCustodiaMov) {
                const err = new Error(
                    `No se puede desvincular: el cliente ${custRes.rows[0].nombre_completo} ya aplicó total o parcialmente este saldo a favor ($${sumaCustodiaMov.toLocaleString('es-AR')} acreditados vs $${custodiaDisponibleVec.toLocaleString('es-AR')} disponibles).`
                );
                err.statusCode = 409;
                err.code = 'SALDO_FAVOR_YA_CONSUMIDO';
                throw err;
            }
        }

        for (const cb of cobrosRes.rows) {
            const estOp = String(cb.estado_operativo || '').toUpperCase();
            if (['ARMADO_EN_CANASTO', 'EN_PODER_GESTOR', 'EN_CAMINO_VECINO', 'ENTREGADO_VECINO'].includes(estOp)) {
                const err = new Error(
                    `No se puede desvincular: el pedido #${cb.codigo_pedido} ya avanzó en preparación/entrega (${estOp}).`
                );
                err.statusCode = 409;
                err.code = 'PEDIDO_NODO_YA_EN_DESPACHO';
                throw err;
            }
        }

        const ccsARecalcular = new Set();
        const vecinosARecalcular = new Set();

        // 1. Revertir créditos de Saldo a Favor
        if (custRes.rows.length > 0) {
            for (const cust of custRes.rows) {
                await client.query(
                    `UPDATE public.nodos_vecinos_movimientos_cc
                     SET estado_imputacion = 'REVERTIDO'
                     WHERE id = $1::int`,
                    [cust.id]
                );
                vecinosARecalcular.add(Number(cust.vecino_id));
            }
            const delCcCust = await client.query(
                `DELETE FROM public.factura_cuenta_corriente_movimientos
                 WHERE tipo_comprobante = 'SALDO_FAVOR_VECINO_NODO'
                   AND metadatos->>'movimiento_bancario_id' = $1::text
                 RETURNING cuenta_corriente_id`,
                [String(movBancoId)]
            );
            delCcCust.rows.forEach(r => { if (r.cuenta_corriente_id) ccsARecalcular.add(Number(r.cuenta_corriente_id)); });
            await client.query(
                `DELETE FROM public.nodos_movimientos_cta_cte
                 WHERE tipo_movimiento = 'CREDITO_SALDO_FAVOR_VECINO'
                   AND referencia_externa = $1`,
                [refBanco]
            );
        }

        // 2. Revertir cobros vinculados a Pedidos
        if (cobrosRes.rows.length > 0) {
            huboReversionPedido = true;
            const pedidosAfectados = new Map();
            for (const cb of cobrosRes.rows) {
                if (cb.movimiento_pago_cc_id) {
                    const delCc = await client.query(
                        `DELETE FROM public.factura_cuenta_corriente_movimientos
                         WHERE id = $1::bigint
                         RETURNING cuenta_corriente_id`,
                        [cb.movimiento_pago_cc_id]
                    );
                    delCc.rows.forEach(r => { if (r.cuenta_corriente_id) ccsARecalcular.add(Number(r.cuenta_corriente_id)); });
                }
                if (!pedidosAfectados.has(Number(cb.pedido_id))) {
                    pedidosAfectados.set(Number(cb.pedido_id), cb);
                }
            }
            const delCcFallback = await client.query(
                `DELETE FROM public.factura_cuenta_corriente_movimientos
                 WHERE tipo_comprobante = 'TRANSFERENCIA_VECINO_NODO'
                   AND metadatos->>'movimiento_bancario_id' = $1::text
                 RETURNING cuenta_corriente_id`,
                [String(movBancoId)]
            );
            delCcFallback.rows.forEach(r => { if (r.cuenta_corriente_id) ccsARecalcular.add(Number(r.cuenta_corriente_id)); });

            await client.query(`DELETE FROM public.nodos_pedidos_cobros_banco WHERE movimiento_bancario_id = $1::int`, [movBancoId]);

            for (const [pid, pedInfo] of pedidosAfectados.entries()) {
                await client.query(
                    `DELETE FROM public.nodos_movimientos_cta_cte
                     WHERE pedido_vecino_id = $1::int
                       AND tipo_movimiento = 'CREDITO_TRANSFERENCIA_VECINO'
                       AND referencia_externa = $2`,
                    [pid, refBanco]
                );
                await client.query(
                    `DELETE FROM public.nodos_vecinos_movimientos_cc
                     WHERE pedido_vecino_id = $1::int
                       AND tipo_movimiento = 'CREDITO_TRANSFERENCIA_LAMDA'
                       AND referencia_externa = $2`,
                    [pid, refBanco]
                );
                await client.query(
                    `UPDATE public.nodos_pedidos_avisos_pago
                     SET estado_aviso = 'INFORMADO',
                         movimiento_bancario_id = NULL,
                         updated_at = NOW()
                     WHERE pedido_id = $1::int AND movimiento_bancario_id = $2::int`,
                    [pid, movBancoId]
                );
                const [remCobRes, avisosActRes] = await Promise.all([
                    client.query(
                        `SELECT COALESCE(SUM(monto_aplicado), 0)::numeric(14,2) AS sum_cobros
                         FROM public.nodos_pedidos_cobros_banco
                         WHERE pedido_id = $1::int`,
                        [pid]
                    ),
                    client.query(
                        `SELECT COUNT(*)::int AS cnt
                         FROM public.nodos_pedidos_avisos_pago
                         WHERE pedido_id = $1::int AND estado_aviso <> 'OBSERVADO_NO_RECIBIDO'`,
                        [pid]
                    )
                ]);
                const nuevoAcreditado = Number((Number(pedInfo.saldo_favor_aplicado_lamda || 0) + Number(remCobRes.rows[0]?.sum_cobros || 0)).toFixed(2));
                const totalPed = Number(pedInfo.total_vecino || 0);
                const sigueCompleto = nuevoAcreditado >= totalPed - 0.50;
                const nuevoEstadoPago = sigueCompleto
                    ? 'CONCILIADO_BANCO_LAMDA'
                    : (nuevoAcreditado > 0.01
                        ? 'PAGO_PARCIAL_ACREDITADO'
                        : (Number(avisosActRes.rows[0]?.cnt || 0) > 0 ? 'PAGO_INFORMADO' : 'PENDIENTE_TRANSFERENCIA'));
                await client.query(
                    `UPDATE public.nodos_pedidos_vecinos
                     SET monto_acreditado_banco = $2,
                         estado_pago = $3,
                         impactado_cta_cte_pago = $4,
                         fecha_conciliacion_pago = CASE WHEN $4 THEN fecha_conciliacion_pago ELSE NULL END,
                         movimiento_pago_cc_id = CASE WHEN $4 THEN movimiento_pago_cc_id ELSE NULL END,
                         reserva_stock_estado = CASE WHEN $4 THEN 'CONFIRMADA' ELSE 'ACTIVA' END,
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [pid, nuevoAcreditado, nuevoEstadoPago, sigueCompleto]
                );
                if (pedInfo.ped_vecino_id) {
                    vecinosARecalcular.add(Number(pedInfo.ped_vecino_id));
                }
            }
        }

        // 2b. Revertir conciliación de débito de Reintegro a Saldo a Favor (devuelve solicitud a PENDIENTE / RESERVADO)
        if (reintRes.rows.length > 0) {
            for (const rRow of reintRes.rows) {
                if (rRow.movimiento_cc_factura_id) {
                    const delCcR = await client.query(
                        `DELETE FROM public.factura_cuenta_corriente_movimientos
                         WHERE id = $1::bigint
                         RETURNING cuenta_corriente_id`,
                        [rRow.movimiento_cc_factura_id]
                    );
                    delCcR.rows.forEach(r => { if (r.cuenta_corriente_id) ccsARecalcular.add(Number(r.cuenta_corriente_id)); });
                }
                const delCcRFallback = await client.query(
                    `DELETE FROM public.factura_cuenta_corriente_movimientos
                     WHERE tipo_comprobante = 'REINTEGRO_SALDO_FAVOR_VECINO_NODO'
                       AND metadatos->>'movimiento_bancario_id' = $1::text
                     RETURNING cuenta_corriente_id`,
                    [String(movBancoId)]
                );
                delCcRFallback.rows.forEach(r => { if (r.cuenta_corriente_id) ccsARecalcular.add(Number(r.cuenta_corriente_id)); });

                await client.query(
                    `DELETE FROM public.nodos_movimientos_cta_cte
                     WHERE tipo_movimiento = 'DEBITO_REINTEGRO_SALDO_FAVOR_VECINO'
                       AND referencia_externa = $1`,
                    [refBanco]
                );

                if (rRow.movimiento_vecino_cc_id) {
                    await client.query(
                        `UPDATE public.nodos_vecinos_movimientos_cc
                         SET estado_imputacion = 'RESERVADO',
                             referencia_externa = $2,
                             concepto = $3
                         WHERE id = $1::int`,
                        [
                            rRow.movimiento_vecino_cc_id,
                            `REINTEGRO-SOL-${rRow.id}`,
                            `Reserva por solicitud de reintegro bancario #${rRow.codigo_solicitud} (en trámite)`
                        ]
                    );
                }

                await client.query(
                    `UPDATE public.nodos_vecinos_reintegros
                     SET estado = 'PENDIENTE',
                         movimiento_bancario_id = NULL,
                         movimiento_cc_factura_id = NULL,
                         resuelto_por = NULL,
                         fecha_resolucion = NULL,
                         motivo_resolucion = NULL,
                         updated_at = NOW()
                     WHERE id = $1::int`,
                    [rRow.id]
                );
                vecinosARecalcular.add(Number(rRow.vecino_id));
            }
        }

        // 3. Recalcular cuentas corrientes Búnker y subcuentas de vecinos afectadas
        if (helpers.recalcularSaldosCuentaMadreBunker) {
            for (const ccId of ccsARecalcular) {
                await helpers.recalcularSaldosCuentaMadreBunker(client, ccId);
            }
        }
        if (helpers.recalcularSaldoSubcuentaVecino) {
            for (const vid of vecinosARecalcular) {
                await helpers.recalcularSaldoSubcuentaVecino(client, vid);
            }
        }

        // 4. Limpiar trazas en metadata_adicional
        const metaPrev = (movBanco.metadata_adicional && typeof movBanco.metadata_adicional === 'object')
            ? { ...movBanco.metadata_adicional }
            : {};
        delete metaPrev.canal_nodos;
        delete metaPrev.nodos_pedidos_codigos;
        delete metaPrev.nodos_custodia_vecinos;
        delete metaPrev.nodos_reintegros_vecinos;
        await client.query(
            `UPDATE public.fin_movimientos_bancarios
             SET metadata_adicional = $2::jsonb
             WHERE id = $1::int`,
            [movBancoId, JSON.stringify(metaPrev)]
        );

        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }

    if (huboReversionPedido && helpers.sincronizarCanastosEstacionNodos) {
        await helpers.sincronizarCanastosEstacionNodos();
    }

    return { ok: true, movimiento_bancario_id: movBancoId };
}

/**
 * Enriquecimiento bulk para `GET /facturacion/cuentas-bancarias/:id/movimientos`:
 * identifica vínculos existentes (Pedidos #NB y Saldo Real a Favor) y sugiere vinculaciones Nodos
 * para créditos entrantes aún sin imputar.
 */
async function obtenerMapaVinculosYSugerenciasNodosParaMovimientos(movimientos = []) {
    const mapaVinculos = new Map();
    const mapaSugerencias = new Map();
    if (!Array.isArray(movimientos) || movimientos.length === 0) {
        return { vinculos: mapaVinculos, sugerencias: mapaSugerencias };
    }
    await asegurarEsquemaPagosBancariosNodos();

    const movIds = movimientos.map(m => Number(m.id)).filter(n => Number.isInteger(n) && n > 0);
    if (movIds.length === 0) {
        return { vinculos: mapaVinculos, sugerencias: mapaSugerencias };
    }
    const refsCustodia = movIds.map(id => `GALICIA-MOV-${id}`);

    const [cobrosRes, custRes, reintVinRes] = await Promise.all([
        db.query(
            `SELECT cb.id, cb.movimiento_bancario_id, cb.pedido_id, cb.nodo_id, cb.vecino_id, cb.monto_aplicado,
                    npv.codigo_pedido, npv.vecino_nombre, npv.estado_operativo,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.codigo_vecino
             FROM public.nodos_pedidos_cobros_banco cb
             JOIN public.nodos_pedidos_vecinos npv ON npv.id = cb.pedido_id
             JOIN public.nodos_maestro nm ON nm.id = cb.nodo_id
             LEFT JOIN public.nodos_vecinos nv ON nv.id = cb.vecino_id
             WHERE cb.movimiento_bancario_id = ANY($1::int[])
             ORDER BY cb.id ASC`,
            [movIds]
        ),
        db.query(
            `SELECT nvcc.id, nvcc.referencia_externa, nvcc.nodo_id, nvcc.vecino_id, nvcc.monto,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre, nv.saldo_custodia_lamda,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_vecinos_movimientos_cc nvcc
             JOIN public.nodos_vecinos nv ON nv.id = nvcc.vecino_id
             JOIN public.nodos_maestro nm ON nm.id = nvcc.nodo_id
             WHERE nvcc.referencia_externa = ANY($1::varchar[])
               AND nvcc.tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
               AND COALESCE(nvcc.estado_imputacion, 'APLICADO') = 'APLICADO'
               AND COALESCE(nvcc.es_simulacion, false) = false
             ORDER BY nvcc.id ASC`,
            [refsCustodia]
        ),
        db.query(
            `SELECT r.id AS reintegro_id, r.codigo_solicitud, r.movimiento_bancario_id, r.nodo_id, r.vecino_id,
                    r.monto_solicitado, r.titular_cuenta_destino,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_vecinos_reintegros r
             JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
             JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
             WHERE r.movimiento_bancario_id = ANY($1::int[])
               AND r.estado = 'COMPLETADO'
             ORDER BY r.id ASC`,
            [movIds]
        )
    ]);

    for (const cb of cobrosRes.rows) {
        const mid = Number(cb.movimiento_bancario_id);
        const estOp = String(cb.estado_operativo || '').toUpperCase();
        const puedeDesv = !['ARMADO_EN_CANASTO', 'EN_PODER_GESTOR', 'EN_CAMINO_VECINO', 'ENTREGADO_VECINO'].includes(estOp);
        const prev = mapaVinculos.get(mid);
        if (prev && prev.tipo === 'PEDIDO') {
            prev.pedidos.push({ pedido_id: Number(cb.pedido_id), codigo_pedido: cb.codigo_pedido, monto_aplicado: Number(cb.monto_aplicado || 0) });
            prev.monto_aplicado = Number((prev.monto_aplicado + Number(cb.monto_aplicado || 0)).toFixed(2));
            prev.puede_desvincular = prev.puede_desvincular && puedeDesv;
        } else {
            mapaVinculos.set(mid, {
                tipo: 'PEDIDO',
                nodo_id: Number(cb.nodo_id),
                nodo_slug: cb.nodo_slug,
                nodo_marca: cb.nodo_marca,
                cuenta_madre_codigo: cb.cuenta_madre_codigo || null,
                vecino_id: cb.vecino_id ? Number(cb.vecino_id) : null,
                codigo_vecino: cb.codigo_vecino || null,
                vecino_nombre: cb.vecino_nombre || 'Comprador',
                pedido_id: Number(cb.pedido_id),
                codigo_pedido: cb.codigo_pedido,
                monto_aplicado: Number(cb.monto_aplicado || 0),
                puede_desvincular: puedeDesv,
                pedidos: [{ pedido_id: Number(cb.pedido_id), codigo_pedido: cb.codigo_pedido, monto_aplicado: Number(cb.monto_aplicado || 0) }]
            });
        }
    }

    for (const cs of custRes.rows) {
        const m = String(cs.referencia_externa || '').match(/^GALICIA-MOV-(\d+)$/);
        if (!m) continue;
        const mid = Number(m[1]);
        const saldoDisp = Number(cs.saldo_custodia_lamda || 0);
        const montoCred = Number(cs.monto || 0);
        mapaVinculos.set(mid, {
            tipo: 'SALDO_FAVOR',
            nodo_id: Number(cs.nodo_id),
            nodo_slug: cs.nodo_slug,
            nodo_marca: cs.nodo_marca,
            cuenta_madre_codigo: cs.cuenta_madre_codigo || null,
            vecino_id: Number(cs.vecino_id),
            codigo_vecino: cs.codigo_vecino || null,
            vecino_nombre: cs.vecino_nombre || 'Comprador',
            pedido_id: null,
            codigo_pedido: null,
            monto_aplicado: montoCred,
            puede_desvincular: (saldoDisp + 0.01) >= montoCred
        });
    }

    for (const rv of reintVinRes.rows) {
        const mid = Number(rv.movimiento_bancario_id);
        mapaVinculos.set(mid, {
            tipo: 'REINTEGRO_VECINO',
            reintegro_id: Number(rv.reintegro_id),
            codigo_solicitud: rv.codigo_solicitud,
            nodo_id: Number(rv.nodo_id),
            nodo_slug: rv.nodo_slug,
            nodo_marca: rv.nodo_marca,
            cuenta_madre_codigo: rv.cuenta_madre_codigo || null,
            vecino_id: Number(rv.vecino_id),
            codigo_vecino: rv.codigo_vecino || null,
            vecino_nombre: rv.vecino_nombre || 'Comprador',
            titular_cuenta_destino: rv.titular_cuenta_destino || '',
            monto_aplicado: Number(rv.monto_solicitado || 0),
            puede_desvincular: true
        });
    }

    const candidatosSug = movimientos.filter(m =>
        !m.cliente_id &&
        !mapaVinculos.has(Number(m.id)) &&
        Number(m.credito || 0) > 0.01
    );
    const candidatosSugDebito = movimientos.filter(m =>
        !m.cliente_id &&
        !mapaVinculos.has(Number(m.id)) &&
        Number(m.debito || 0) > 0.01 &&
        Number(m.credito || 0) <= 0.01
    );
    if (candidatosSugDebito.length > 0) {
        const reintPendRes = await db.query(
            `SELECT r.*, nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre, nv.dni_cuil
             FROM public.nodos_vecinos_reintegros r
             JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
             JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
             WHERE r.estado = 'PENDIENTE'
               AND COALESCE(nm.activo, true) = true
             ORDER BY r.created_at ASC`
        );
        if (reintPendRes.rows.length > 0) {
            for (const mov of candidatosSugDebito) {
                const mid = Number(mov.id);
                const debito = Number(mov.debito || 0);
                const ext = cuentasBancariasService.extraerDatosBancariosDeConcepto(mov.concepto, mov.cuit_extraido);
                const cleanCuit = ext.cuit || (mov.cuit_extraido ? String(mov.cuit_extraido).replace(/\D+/g, '') : '');
                const cleanCbu = ext.cbu || mov.metadata_adicional?.cbu_detectado || '';
                const titular = ext.titular || mov.metadata_adicional?.nombre_entidad_ia || '';

                let bestR = null;
                let bestScore = 0;
                let bestMotivo = '';
                for (const r of reintPendRes.rows) {
                    const montoR = Number(r.monto_solicitado || 0);
                    if (Math.abs(debito - montoR) > 0.50) continue;
                    let score = 58;
                    const motivos = [`Importe exacto reintegro $${montoR.toLocaleString('es-AR')}`];
                    const cbuDest = String(r.cbu_cvu_destino || '').replace(/\D+/g, '');
                    const cuitDest = String(r.cuit_cuil_titular || r.cuit_origen_conocido || '').replace(/\D+/g, '');
                    const dniVec = String(r.dni_cuil || '').replace(/\D+/g, '');
                    if (cleanCbu && cbuDest && cleanCbu === cbuDest) {
                        score += 45;
                        motivos.push('CBU coincide');
                    }
                    if (cleanCuit && ((cuitDest && cleanCuit === cuitDest) || (dniVec.length >= 7 && cleanCuit.includes(dniVec)))) {
                        score += 40;
                        motivos.push('CUIT/DNI coincide');
                    }
                    const sim = Math.max(
                        calcularSimilitudNombresBancarios(titular, r.titular_cuenta_destino),
                        calcularSimilitudNombresBancarios(titular, r.vecino_nombre)
                    );
                    if (sim >= 0.65) {
                        score += 30;
                        motivos.push(`Titular coincide (${titular})`);
                    }
                    if (score > bestScore) {
                        bestR = r;
                        bestScore = score;
                        bestMotivo = motivos.join(' · ');
                    }
                }
                if (bestR && bestScore >= 58) {
                    mapaSugerencias.set(mid, {
                        modo: 'REINTEGRO_VECINO',
                        reintegro_id: Number(bestR.id),
                        codigo_solicitud: bestR.codigo_solicitud,
                        nodo_id: Number(bestR.nodo_id),
                        nodo_slug: bestR.nodo_slug,
                        nodo_marca: bestR.nodo_marca,
                        nodo_modo_prueba: Boolean(bestR.nodo_modo_prueba),
                        cuenta_madre_codigo: bestR.cuenta_madre_codigo || null,
                        vecino_id: Number(bestR.vecino_id),
                        codigo_vecino: bestR.codigo_vecino || null,
                        vecino_nombre: bestR.vecino_nombre,
                        titular_cuenta_destino: bestR.titular_cuenta_destino,
                        cbu_cvu_destino: bestR.cbu_cvu_destino || null,
                        alias_destino: bestR.alias_destino || null,
                        monto_solicitado: Number(bestR.monto_solicitado || 0),
                        puntaje: bestScore,
                        motivo: bestMotivo
                    });
                }
            }
        }
    }
    if (candidatosSug.length === 0) {
        return { vinculos: mapaVinculos, sugerencias: mapaSugerencias };
    }

    const [pedidosRes, avisosRes, aliasRes, vecinosRes] = await Promise.all([
        db.query(
            `SELECT npv.id, npv.codigo_pedido, npv.nodo_id, npv.vecino_id, npv.vecino_nombre,
                    npv.total_vecino, npv.monto_acreditado_banco, npv.created_at,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.dni_cuil AS vecino_dni_cuil, nv.titular_transferencia_habitual
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
             LEFT JOIN public.nodos_vecinos nv ON nv.id = npv.vecino_id
             WHERE COALESCE(nm.activo, true) = true
               AND COALESCE(npv.es_simulacion, false) = false
               AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
               AND COALESCE(npv.impactado_cta_cte_pago, false) = false
               AND UPPER(COALESCE(npv.medio_pago, 'TRANSFERENCIA')) <> 'EFECTIVO'
               AND UPPER(COALESCE(npv.estado_pago, '')) NOT IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA')
             ORDER BY npv.id DESC`
        ),
        db.query(
            `SELECT av.id, av.pedido_id, av.monto_informado, av.titular_emisor, av.estado_aviso
             FROM public.nodos_pedidos_avisos_pago av
             JOIN public.nodos_pedidos_vecinos npv ON npv.id = av.pedido_id
             WHERE COALESCE(npv.es_simulacion, false) = false
               AND COALESCE(npv.impactado_cta_cte_pago, false) = false
               AND av.estado_aviso <> 'OBSERVADO_NO_RECIBIDO'`
        ),
        db.query(
            `SELECT a.*, nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.codigo_vecino
             FROM public.nodos_alias_vecinos_aprendidos a
             JOIN public.nodos_maestro nm ON nm.id = a.nodo_id
             LEFT JOIN public.nodos_vecinos nv ON nv.id = a.vecino_id
             WHERE COALESCE(nm.activo, true) = true
             ORDER BY a.usos_confirmados DESC, a.updated_at DESC`
        ),
        db.query(
            `SELECT nv.id AS vecino_id, nv.nodo_id, nv.codigo_vecino, nv.nombre_completo, nv.dni_cuil,
                    nv.titular_transferencia_habitual, nv.telefono_verificado_at,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_vecinos nv
             JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
             WHERE COALESCE(nv.activo, true) = true
               AND COALESCE(nm.activo, true) = true
               AND (COALESCE(nv.es_simulacion, false) = false OR nv.telefono_verificado_at IS NOT NULL)`
        )
    ]);

    const avisosPorPed = new Map();
    for (const av of avisosRes.rows) {
        const pid = Number(av.pedido_id);
        if (!avisosPorPed.has(pid)) avisosPorPed.set(pid, []);
        avisosPorPed.get(pid).push(av);
    }

    const aliasPorCuit = new Map();
    const aliasPorCbu = new Map();
    for (const a of aliasRes.rows) {
        const cuit = String(a.cuit_cuil_origen || '').replace(/\D+/g, '');
        const cbu = String(a.cbu_cvu_origen || '').replace(/\D+/g, '');
        if (cuit && !aliasPorCuit.has(cuit)) aliasPorCuit.set(cuit, a);
        if (cbu && !aliasPorCbu.has(cbu)) aliasPorCbu.set(cbu, a);
    }

    const pedidosAbiertos = pedidosRes.rows.map(p => ({
        ...p,
        id: Number(p.id),
        nodo_id: Number(p.nodo_id),
        vecino_id: p.vecino_id ? Number(p.vecino_id) : null,
        saldo_pendiente: Math.max(0, Number((Number(p.total_vecino || 0) - Number(p.monto_acreditado_banco || 0)).toFixed(2))),
        avisos: avisosPorPed.get(Number(p.id)) || []
    })).filter(p => p.saldo_pendiente > 0.5);

    for (const mov of candidatosSug) {
        const mid = Number(mov.id);
        const credito = Number(mov.credito || 0);
        const ext = cuentasBancariasService.extraerDatosBancariosDeConcepto(mov.concepto, mov.cuit_extraido);
        const cleanCuit = ext.cuit || (mov.cuit_extraido ? String(mov.cuit_extraido).replace(/\D+/g, '') : '');
        const cleanCbu = ext.cbu || mov.metadata_adicional?.cbu_detectado || '';
        const titular = ext.titular || mov.metadata_adicional?.nombre_entidad_ia || '';

        const aliasHit = (cleanCuit && aliasPorCuit.get(cleanCuit)) || (cleanCbu && aliasPorCbu.get(cleanCbu)) || null;

        // 1. Buscar mejor pedido real pendiente
        let mejorPed = null;
        let mejorPedScore = 0;
        let mejorPedMotivo = '';
        for (const p of pedidosAbiertos) {
            let score = 0;
            const motivos = [];
            const diffMonto = Math.abs(credito - p.saldo_pendiente);
            if (diffMonto <= 2) {
                score += 45;
                motivos.push(`Importe exacto $${p.saldo_pendiente.toLocaleString('es-AR')}`);
            }
            if (aliasHit && p.vecino_id && Number(aliasHit.vecino_id) === p.vecino_id) {
                score += 50;
                motivos.push('CUIT/CBU aprendido en tienda');
            }
            const dni = String(p.vecino_dni_cuil || '').replace(/\D+/g, '');
            if (cleanCuit && dni.length >= 7 && cleanCuit.includes(dni)) {
                score += 48;
                motivos.push('DNI dentro del CUIT');
            }
            const sim = Math.max(
                calcularSimilitudNombresBancarios(titular, p.vecino_nombre),
                calcularSimilitudNombresBancarios(titular, p.titular_transferencia_habitual)
            );
            if (sim >= 0.75) {
                score += 40;
                motivos.push(`Titular coincide (${titular})`);
            } else if (sim >= 0.55) {
                score += 22;
            }
            for (const av of p.avisos) {
                const simAv = calcularSimilitudNombresBancarios(titular, av.titular_emisor);
                if (Math.abs(credito - Number(av.monto_informado || 0)) <= 2 && (simAv >= 0.5 || sim >= 0.5)) {
                    score += 35;
                    motivos.push('Coincide con aviso de pago');
                    break;
                }
            }
            if (score >= 65 && score > mejorPedScore) {
                mejorPed = p;
                mejorPedScore = score;
                mejorPedMotivo = motivos.join(' · ');
            }
        }

        if (mejorPed) {
            mapaSugerencias.set(mid, {
                modo: 'PEDIDO',
                nodo_id: mejorPed.nodo_id,
                nodo_slug: mejorPed.nodo_slug,
                nodo_marca: mejorPed.nodo_marca,
                cuenta_madre_codigo: mejorPed.cuenta_madre_codigo || null,
                pedido_id: mejorPed.id,
                codigo_pedido: mejorPed.codigo_pedido,
                vecino_id: mejorPed.vecino_id,
                vecino_nombre: mejorPed.vecino_nombre,
                monto_pendiente: mejorPed.saldo_pendiente,
                puntaje: mejorPedScore,
                motivo: mejorPedMotivo
            });
            continue;
        }

        // 2. Buscar vecino real / OTP verificado para sugerir Saldo Real a Favor
        if (aliasHit && aliasHit.vecino_id) {
            mapaSugerencias.set(mid, {
                modo: 'SALDO_FAVOR',
                nodo_id: Number(aliasHit.nodo_id),
                nodo_slug: aliasHit.nodo_slug,
                nodo_marca: aliasHit.nodo_marca,
                nodo_modo_prueba: Boolean(aliasHit.nodo_modo_prueba),
                cuenta_madre_codigo: aliasHit.cuenta_madre_codigo || null,
                vecino_id: Number(aliasHit.vecino_id),
                codigo_vecino: aliasHit.codigo_vecino || null,
                vecino_nombre: aliasHit.vecino_nombre,
                puntaje: 88,
                motivo: 'CUIT/CBU ya vinculado previamente a cliente de Tienda Nodo'
            });
            continue;
        }

        let mejorVec = null;
        let mejorVecScore = 0;
        let mejorVecMotivo = '';
        for (const v of vecinosRes.rows) {
            let score = 0;
            const motivos = [];
            const dni = String(v.dni_cuil || '').replace(/\D+/g, '');
            if (cleanCuit && dni.length >= 7 && cleanCuit.includes(dni)) {
                score = 90;
                motivos.push(`CUIT bancario (${cleanCuit}) coincide con DNI`);
            } else {
                const sim = Math.max(
                    calcularSimilitudNombresBancarios(titular, v.nombre_completo),
                    calcularSimilitudNombresBancarios(titular, v.titular_transferencia_habitual)
                );
                if (sim >= 0.75) {
                    score = Math.round(70 + sim * 20);
                    motivos.push(`Titular "${titular}" coincide con cliente verificado (${v.nombre_completo})`);
                }
            }
            if (score > mejorVecScore) {
                mejorVec = v;
                mejorVecScore = score;
                mejorVecMotivo = motivos.join(' · ');
            }
        }
        if (mejorVec) {
            mapaSugerencias.set(mid, {
                modo: 'SALDO_FAVOR',
                nodo_id: Number(mejorVec.nodo_id),
                nodo_slug: mejorVec.nodo_slug,
                nodo_marca: mejorVec.nodo_marca,
                nodo_modo_prueba: Boolean(mejorVec.nodo_modo_prueba),
                cuenta_madre_codigo: mejorVec.cuenta_madre_codigo || null,
                vecino_id: Number(mejorVec.vecino_id),
                codigo_vecino: mejorVec.codigo_vecino || null,
                vecino_nombre: mejorVec.nombre_completo,
                puntaje: mejorVecScore,
                motivo: mejorVecMotivo
            });
        }
    }

    return { vinculos: mapaVinculos, sugerencias: mapaSugerencias };
}

/**
 * Obtiene la cuenta bancaria origen aprendida más reciente de un vecino dentro de un Nodo
 * (para prellenar y auditar solicitudes de reintegro de saldo real a favor).
 */
async function obtenerCuentaOrigenSugeridaVecinoTx(client, vecinoId, nodoId) {
    const vid = Number(vecinoId || 0);
    const nid = Number(nodoId || 0);
    if (!Number.isInteger(vid) || vid <= 0) {
        return { cbu_origen: '', cuit_origen: '', titular_origen: '' };
    }

    const aliasRes = await client.query(
        `SELECT cuit_cuil_origen, cbu_cvu_origen, titular_normalizado
         FROM public.nodos_alias_vecinos_aprendidos
         WHERE vecino_id = $1::int
           AND ($2::int <= 0 OR nodo_id = $2::int)
         ORDER BY usos_confirmados DESC, updated_at DESC, id DESC
         LIMIT 1`,
        [vid, nid]
    );
    let cbuOrigen = String(aliasRes.rows[0]?.cbu_cvu_origen || '').replace(/\D+/g, '');
    let cuitOrigen = String(aliasRes.rows[0]?.cuit_cuil_origen || '').replace(/\D+/g, '');
    let titularOrigen = String(aliasRes.rows[0]?.titular_normalizado || '').trim();

    if (!cbuOrigen || !cuitOrigen) {
        const movCredRes = await client.query(
            `SELECT referencia_externa
             FROM public.nodos_vecinos_movimientos_cc
             WHERE vecino_id = $1::int
               AND tipo_movimiento = 'CREDITO_SALDO_FAVOR_BANCO'
               AND COALESCE(estado_imputacion, 'APLICADO') = 'APLICADO'
               AND COALESCE(es_simulacion, false) = false
               AND referencia_externa ~ '^GALICIA-MOV-[0-9]+$'
             ORDER BY id DESC
             LIMIT 1`,
            [vid]
        );
        const mRef = String(movCredRes.rows[0]?.referencia_externa || '').match(/^GALICIA-MOV-(\d+)$/);
        if (mRef) {
            const movBancoRes = await client.query(
                `SELECT concepto, cuit_extraido, metadata_adicional
                 FROM public.fin_movimientos_bancarios
                 WHERE id = $1::int
                 LIMIT 1`,
                [Number(mRef[1])]
            );
            if (movBancoRes.rows.length > 0) {
                const mb = movBancoRes.rows[0];
                const ext = cuentasBancariasService.extraerDatosBancariosDeConcepto(mb.concepto, mb.cuit_extraido);
                if (!cuitOrigen) {
                    cuitOrigen = String(ext.cuit || mb.cuit_extraido || '').replace(/\D+/g, '');
                }
                if (!cbuOrigen) {
                    cbuOrigen = String(ext.cbu || mb.metadata_adicional?.cbu_detectado || '').replace(/\D+/g, '');
                }
                if (!titularOrigen) {
                    titularOrigen = normalizarTextoComparacionBancaria(ext.titular || mb.metadata_adicional?.nombre_entidad_ia || '');
                }
            }
        }
    }

    return {
        cbu_origen: cbuOrigen || '',
        cuit_origen: cuitOrigen || '',
        titular_origen: titularOrigen || ''
    };
}

function _evaluarCoincidenciaCuentaOrigenReintegro(dest = {}, orig = {}) {
    const cbuDest = String(dest.cbu || '').replace(/\D+/g, '');
    const cuitDest = String(dest.cuit || '').replace(/\D+/g, '');
    const cbuOrig = String(orig.cbu_origen || '').replace(/\D+/g, '');
    const cuitOrig = String(orig.cuit_origen || '').replace(/\D+/g, '');
    if (cbuOrig.length === 22 && cbuDest.length === 22 && cbuOrig === cbuDest) return true;
    if (cuitOrig.length === 11 && cuitDest.length === 11 && cuitOrig === cuitDest) return true;
    return false;
}

/**
 * Permite al cliente final autenticado solicitar el reintegro bancario del 100% de su Saldo Real a Favor,
 * reservando de inmediato el monto (`RESERVADO`) para impedir doble gasto en Checkout sin debitar aún Cuenta Madre.
 */
async function solicitarReintegroSaldoFavorVecino(payload = {}, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const vecinoId = Number(payload.vecino_id || 0);
    const nodoId = Number(payload.nodo_id || 0);
    if (!Number.isInteger(vecinoId) || vecinoId <= 0) {
        const err = new Error('Identificador de cliente inválido.');
        err.statusCode = 400;
        throw err;
    }

    const cbuRaw = String(payload.cbu_cvu_destino || '').replace(/\D+/g, '');
    const aliasRaw = String(payload.alias_destino || '').trim();
    const cuitRaw = String(payload.cuit_cuil_titular || '').replace(/\D+/g, '');
    const titularRaw = String(payload.titular_cuenta_destino || '').trim().replace(/\s+/g, ' ').slice(0, 180);

    if (!cbuRaw && !aliasRaw) {
        const err = new Error('Ingresá tu CBU/CVU (22 dígitos) o tu Alias bancario destino.');
        err.statusCode = 400;
        throw err;
    }
    if (cbuRaw && cbuRaw.length !== 22) {
        const err = new Error('El CBU/CVU debe tener exactamente 22 dígitos numéricos.');
        err.statusCode = 400;
        throw err;
    }
    if (aliasRaw && !/^[a-zA-Z0-9.\-]{6,40}$/.test(aliasRaw)) {
        const err = new Error('El Alias bancario debe tener entre 6 y 40 caracteres válidos (letras, números, punto o guion).');
        err.statusCode = 400;
        throw err;
    }
    if (cuitRaw && cuitRaw.length !== 11) {
        const err = new Error('El CUIT/CUIL debe tener exactamente 11 dígitos numéricos.');
        err.statusCode = 400;
        throw err;
    }
    if (!titularRaw || titularRaw.length < 3) {
        const err = new Error('Indicá el nombre completo del titular de la cuenta destino.');
        err.statusCode = 400;
        throw err;
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const vecRes = await client.query(
            `SELECT nv.*, nm.nombre_marca, nm.slug AS nodo_slug, COALESCE(nm.activo, true) AS nodo_activo
             FROM public.nodos_vecinos nv
             JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
             WHERE nv.id = $1::int
               AND ($2::int <= 0 OR nv.nodo_id = $2::int)
             FOR UPDATE OF nv`,
            [vecinoId, nodoId]
        );
        if (vecRes.rows.length === 0) {
            const err = new Error('Cuenta vecinal no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        const vec = vecRes.rows[0];
        if (vec.activo === false || vec.nodo_activo === false) {
            const err = new Error('La cuenta o la tienda no se encuentra activa.');
            err.statusCode = 409;
            throw err;
        }
        if (!vec.telefono_verificado_at) {
            const err = new Error('Validá tu WhatsApp con el código OTP antes de solicitar un reintegro bancario.');
            err.statusCode = 403;
            err.code = 'OTP_REQUERIDO';
            throw err;
        }

        const pendRes = await client.query(
            `SELECT id, codigo_solicitud FROM public.nodos_vecinos_reintegros
             WHERE vecino_id = $1::int AND estado = 'PENDIENTE'
             LIMIT 1 FOR UPDATE`,
            [vec.id]
        );
        if (pendRes.rows.length > 0) {
            const err = new Error(`Ya tenés una solicitud de reintegro en trámite (${pendRes.rows[0].codigo_solicitud}).`);
            err.statusCode = 409;
            err.code = 'REINTEGRO_YA_PENDIENTE';
            throw err;
        }

        if (helpers.recalcularSaldoSubcuentaVecino) {
            await helpers.recalcularSaldoSubcuentaVecino(client, vec.id);
        }
        const vecPostRec = await client.query(
            'SELECT COALESCE(saldo_custodia_lamda, 0)::numeric(14,2) AS saldo_custodia_lamda FROM public.nodos_vecinos WHERE id = $1::int',
            [vec.id]
        );
        const montoReint = Number(vecPostRec.rows[0]?.saldo_custodia_lamda || 0);
        if (!Number.isFinite(montoReint) || montoReint <= 0.01) {
            const err = new Error('No tenés saldo real disponible para solicitar un reintegro.');
            err.statusCode = 400;
            err.code = 'SIN_SALDO_REINTEGRABLE';
            throw err;
        }

        const origSug = await obtenerCuentaOrigenSugeridaVecinoTx(client, vec.id, vec.nodo_id);
        const coincideOrigen = _evaluarCoincidenciaCuentaOrigenReintegro(
            { cbu: cbuRaw, cuit: cuitRaw },
            origSug
        );

        const insMovVec = await client.query(
            `INSERT INTO public.nodos_vecinos_movimientos_cc (
                nodo_id, vecino_id, pedido_vecino_id, lote_canasto_id,
                tipo_movimiento, naturaleza, monto, saldo_resultante,
                medio_pago, custodia_origen, estado_imputacion, concepto, referencia_externa, es_simulacion
             ) VALUES ($1, $2, NULL, NULL, 'DEBITO_REINTEGRO_SALDO_FAVOR_BANCO', 'DEBITO', $3, 0, 'TRANSFERENCIA', 'LAMDA', 'RESERVADO', $4, NULL, false)
             RETURNING id`,
            [
                vec.nodo_id,
                vec.id,
                montoReint,
                `Reserva por solicitud de reintegro bancario (${titularRaw})`
            ]
        );
        const movVecCcId = Number(insMovVec.rows[0].id);

        const codTemp = `REINT-TMP-${vec.id}-${Date.now()}`;
        const insReint = await client.query(
            `INSERT INTO public.nodos_vecinos_reintegros (
                codigo_solicitud, nodo_id, vecino_id, monto_solicitado,
                cbu_cvu_destino, alias_destino, cuit_cuil_titular, titular_cuenta_destino,
                cbu_origen_conocido, cuit_origen_conocido, titular_origen_conocido, coincide_cuenta_origen,
                estado, movimiento_vecino_cc_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDIENTE', $13)
             RETURNING *`,
            [
                codTemp,
                vec.nodo_id,
                vec.id,
                montoReint,
                cbuRaw || null,
                aliasRaw || null,
                cuitRaw || null,
                titularRaw,
                origSug.cbu_origen || null,
                origSug.cuit_origen || null,
                origSug.titular_origen || null,
                coincideOrigen,
                movVecCcId
            ]
        );
        const reintId = Number(insReint.rows[0].id);
        const codigoSolicitud = `REINT-${1000 + reintId}`;

        const reintUpd = await client.query(
            `UPDATE public.nodos_vecinos_reintegros
             SET codigo_solicitud = $2, updated_at = NOW()
             WHERE id = $1::int
             RETURNING *`,
            [reintId, codigoSolicitud]
        );
        await client.query(
            `UPDATE public.nodos_vecinos_movimientos_cc
             SET referencia_externa = $2,
                 concepto = $3
             WHERE id = $1::int`,
            [
                movVecCcId,
                `REINTEGRO-SOL-${reintId}`,
                `Reserva por solicitud de reintegro bancario #${codigoSolicitud}`
            ]
        );

        let saldoActualPost = Number(vec.saldo_actual || 0);
        if (helpers.recalcularSaldoSubcuentaVecino) {
            saldoActualPost = await helpers.recalcularSaldoSubcuentaVecino(client, vec.id);
        }

        await client.query('COMMIT');
        return {
            ok: true,
            solicitud: {
                ...reintUpd.rows[0],
                id: reintId,
                nodo_id: Number(vec.nodo_id),
                vecino_id: Number(vec.id),
                monto_solicitado: montoReint,
                coincide_cuenta_origen: coincideOrigen
            },
            saldo_custodia_lamda: 0,
            saldo_actual: Number(saldoActualPost || 0)
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Permite al cliente cancelar su solicitud de reintegro mientras siga PENDIENTE,
 * liberando de inmediato los fondos reservados hacia `saldo_custodia_lamda`.
 */
async function cancelarSolicitudReintegroVecino(reintegroId, vecinoId, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const rid = Number(reintegroId || 0);
    const vid = Number(vecinoId || 0);
    if (!Number.isInteger(rid) || rid <= 0 || !Number.isInteger(vid) || vid <= 0) {
        const err = new Error('Solicitud de reintegro inválida.');
        err.statusCode = 400;
        throw err;
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const reintRes = await client.query(
            `SELECT * FROM public.nodos_vecinos_reintegros
             WHERE id = $1::int AND vecino_id = $2::int
             FOR UPDATE`,
            [rid, vid]
        );
        if (reintRes.rows.length === 0) {
            const err = new Error('Solicitud de reintegro no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        const reint = reintRes.rows[0];
        if (String(reint.estado || '').toUpperCase() !== 'PENDIENTE') {
            const err = new Error(`No podés cancelar una solicitud en estado ${reint.estado}.`);
            err.statusCode = 409;
            err.code = 'REINTEGRO_NO_CANCELABLE';
            throw err;
        }

        await client.query(
            `UPDATE public.nodos_vecinos_reintegros
             SET estado = 'CANCELADO',
                 motivo_resolucion = 'Cancelado por el cliente antes de la transferencia',
                 resuelto_por = 'Cliente Final',
                 fecha_resolucion = NOW(),
                 updated_at = NOW()
             WHERE id = $1::int`,
            [rid]
        );
        if (reint.movimiento_vecino_cc_id) {
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET estado_imputacion = 'REVERTIDO'
                 WHERE id = $1::int`,
                [reint.movimiento_vecino_cc_id]
            );
        }

        if (helpers.recalcularSaldoSubcuentaVecino) {
            await helpers.recalcularSaldoSubcuentaVecino(client, vid);
        }
        const vecRes = await client.query(
            'SELECT COALESCE(saldo_custodia_lamda, 0)::numeric(14,2) AS saldo_custodia_lamda, COALESCE(saldo_actual, 0)::numeric(14,2) AS saldo_actual FROM public.nodos_vecinos WHERE id = $1::int',
            [vid]
        );
        await client.query('COMMIT');

        return {
            ok: true,
            reintegro_id: rid,
            codigo_solicitud: reint.codigo_solicitud,
            estado: 'CANCELADO',
            saldo_custodia_lamda: Number(vecRes.rows[0]?.saldo_custodia_lamda || 0),
            saldo_actual: Number(vecRes.rows[0]?.saldo_actual || 0)
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Listado de solicitudes de reintegro para Administración (`/clientes-nodos`).
 */
async function listarSolicitudesReintegroAdmin(filtros = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const estadoFiltro = String(filtros.estado || 'PENDIENTE').trim().toUpperCase();
    const nodoIdFiltro = Number(filtros.nodo_id || 0);
    const params = [];
    const conds = ['COALESCE(nm.activo, true) = true'];
    if (estadoFiltro && estadoFiltro !== 'TODAS' && estadoFiltro !== 'ALL') {
        params.push(estadoFiltro);
        conds.push(`r.estado = $${params.length}`);
    }
    if (Number.isInteger(nodoIdFiltro) && nodoIdFiltro > 0) {
        params.push(nodoIdFiltro);
        conds.push(`r.nodo_id = $${params.length}::int`);
    }

    const [itemsRes, statsRes] = await Promise.all([
        db.query(
            `SELECT r.*,
                    nm.slug AS nodo_slug, nm.nombre_marca AS nodo_marca,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre,
                    nv.telefono_whatsapp AS vecino_telefono, nv.dni_cuil AS vecino_dni_cuil,
                    COALESCE(nv.saldo_actual, 0)::numeric(14,2) AS saldo_actual_vecino,
                    COALESCE(nv.saldo_custodia_lamda, 0)::numeric(14,2) AS saldo_custodia_lamda
             FROM public.nodos_vecinos_reintegros r
             JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
             JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
             WHERE ${conds.join(' AND ')}
             ORDER BY CASE WHEN r.estado = 'PENDIENTE' THEN 0 ELSE 1 END, r.created_at ASC, r.id ASC
             LIMIT 250`,
            params
        ),
        db.query(
            `SELECT
                COUNT(*) FILTER (WHERE estado = 'PENDIENTE')::int AS pendientes,
                COUNT(*) FILTER (WHERE estado = 'COMPLETADO')::int AS completados,
                COUNT(*) FILTER (WHERE estado = 'RECHAZADO')::int AS rechazados,
                COUNT(*) FILTER (WHERE estado = 'CANCELADO')::int AS cancelados,
                COALESCE(SUM(monto_solicitado) FILTER (WHERE estado = 'PENDIENTE'), 0)::numeric(14,2) AS total_monto_pendiente,
                COUNT(*) FILTER (WHERE estado = 'PENDIENTE' AND coincide_cuenta_origen = false)::int AS alertas_cuenta_distinta
             FROM public.nodos_vecinos_reintegros`
        )
    ]);

    const s = statsRes.rows[0] || {};
    return {
        ok: true,
        items: itemsRes.rows.map(r => ({
            ...r,
            id: Number(r.id),
            nodo_id: Number(r.nodo_id),
            vecino_id: Number(r.vecino_id),
            monto_solicitado: Number(r.monto_solicitado || 0),
            saldo_actual_vecino: Number(r.saldo_actual_vecino || 0),
            saldo_custodia_lamda: Number(r.saldo_custodia_lamda || 0),
            nodo_modo_prueba: Boolean(r.nodo_modo_prueba),
            coincide_cuenta_origen: Boolean(r.coincide_cuenta_origen)
        })),
        resumen: {
            pendientes: Number(s.pendientes || 0),
            completados: Number(s.completados || 0),
            rechazados: Number(s.rechazados || 0),
            cancelados: Number(s.cancelados || 0),
            total_monto_pendiente: Number(s.total_monto_pendiente || 0),
            alertas_cuenta_distinta: Number(s.alertas_cuenta_distinta || 0)
        }
    };
}

/**
 * Rechazo administrativo de una solicitud de reintegro PENDIENTE: revierte la reserva y devuelve el saldo disponible al cliente.
 */
async function rechazarSolicitudReintegroAdmin(reintegroId, payload = {}, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const rid = Number(reintegroId || 0);
    const motivo = String(payload.motivo || payload.motivo_resolucion || '').trim();
    const responsable = String(payload.responsable || 'Administración LAMDA').trim().slice(0, 120);
    if (!Number.isInteger(rid) || rid <= 0) {
        const err = new Error('Solicitud de reintegro inválida.');
        err.statusCode = 400;
        throw err;
    }
    if (motivo.length < 4) {
        const err = new Error('Indicá un motivo claro del rechazo (mínimo 4 caracteres).');
        err.statusCode = 400;
        throw err;
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const reintRes = await client.query(
            `SELECT * FROM public.nodos_vecinos_reintegros WHERE id = $1::int FOR UPDATE`,
            [rid]
        );
        if (reintRes.rows.length === 0) {
            const err = new Error('Solicitud de reintegro no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        const reint = reintRes.rows[0];
        if (String(reint.estado || '').toUpperCase() !== 'PENDIENTE') {
            const err = new Error(`La solicitud ${reint.codigo_solicitud} ya se encuentra en estado ${reint.estado}.`);
            err.statusCode = 409;
            err.code = 'REINTEGRO_NO_PENDIENTE';
            throw err;
        }

        await client.query(
            `UPDATE public.nodos_vecinos_reintegros
             SET estado = 'RECHAZADO',
                 motivo_resolucion = $2,
                 resuelto_por = $3,
                 fecha_resolucion = NOW(),
                 updated_at = NOW()
             WHERE id = $1::int`,
            [rid, motivo, responsable]
        );
        if (reint.movimiento_vecino_cc_id) {
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET estado_imputacion = 'REVERTIDO'
                 WHERE id = $1::int`,
                [reint.movimiento_vecino_cc_id]
            );
        }

        if (helpers.recalcularSaldoSubcuentaVecino) {
            await helpers.recalcularSaldoSubcuentaVecino(client, reint.vecino_id);
        }
        const vecRes = await client.query(
            'SELECT COALESCE(saldo_custodia_lamda, 0)::numeric(14,2) AS saldo_custodia_lamda, COALESCE(saldo_actual, 0)::numeric(14,2) AS saldo_actual FROM public.nodos_vecinos WHERE id = $1::int',
            [reint.vecino_id]
        );

        await client.query('COMMIT');
        return {
            ok: true,
            reintegro_id: rid,
            codigo_solicitud: reint.codigo_solicitud,
            estado: 'RECHAZADO',
            motivo_resolucion: motivo,
            saldo_custodia_lamda: Number(vecRes.rows[0]?.saldo_custodia_lamda || 0),
            saldo_actual: Number(vecRes.rows[0]?.saldo_actual || 0)
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Concilia un movimiento bancario de DEBITO / EGRESO (`debito > 0`) contra una solicitud de reintegro PENDIENTE:
 * impacta DEBITO en Cuenta Madre unificada (neteando el CREDITO original a $0,00), asienta libro de Nodos,
 * confirma el movimiento de subcuenta del vecino (RESERVADO -> APLICADO) y marca la solicitud COMPLETADO.
 */
async function conciliarDebitoBancarioAReintegroVecino(payload = {}, helpers = {}) {
    await asegurarEsquemaPagosBancariosNodos();

    const movBancoId = Number(payload.movimiento_bancario_id || 0);
    const reintegroId = Number(payload.reintegro_id || 0);
    const responsable = String(payload.responsable || 'Cuentas Bancarias LAMDA').trim().slice(0, 120);

    if (!Number.isInteger(movBancoId) || movBancoId <= 0) {
        const err = new Error('Identificador de movimiento bancario inválido.');
        err.statusCode = 400;
        throw err;
    }
    if (!Number.isInteger(reintegroId) || reintegroId <= 0) {
        const err = new Error('Indicá la solicitud de reintegro a conciliar.');
        err.statusCode = 400;
        throw err;
    }

    const client = await db.connect();
    try {
        await client.query('BEGIN');

        const movRes = await client.query(
            `SELECT * FROM public.fin_movimientos_bancarios WHERE id = $1::int FOR UPDATE`,
            [movBancoId]
        );
        if (movRes.rows.length === 0) {
            const err = new Error(`Movimiento bancario #${movBancoId} no encontrado.`);
            err.statusCode = 404;
            throw err;
        }
        const movBanco = movRes.rows[0];
        const debitoMov = Number(movBanco.debito || 0);
        const creditoMov = Number(movBanco.credito || 0);
        if (debitoMov <= 0.01 || creditoMov > 0.01) {
            const err = new Error('Solo se pueden conciliar egresos/débitos bancarios (`debito > 0`) contra reintegros.');
            err.statusCode = 400;
            throw err;
        }
        if (movBanco.cliente_id) {
            const err = new Error(`El movimiento bancario #${movBancoId} ya se encuentra vinculado a un cliente B2B en Cuentas Bancarias.`);
            err.statusCode = 409;
            err.code = 'MOVIMIENTO_YA_VINCULADO_B2B';
            throw err;
        }

        const yaUsadoReintRes = await client.query(
            `SELECT id, codigo_solicitud FROM public.nodos_vecinos_reintegros
             WHERE movimiento_bancario_id = $1::int AND estado = 'COMPLETADO'
             LIMIT 1`,
            [movBancoId]
        );
        if (yaUsadoReintRes.rows.length > 0) {
            const err = new Error(`Este débito bancario ya fue vinculado al reintegro ${yaUsadoReintRes.rows[0].codigo_solicitud}.`);
            err.statusCode = 409;
            err.code = 'MOVIMIENTO_YA_VINCULADO_NODO';
            throw err;
        }

        const reintRes = await client.query(
            `SELECT r.*,
                    nm.slug AS nodo_slug, nm.nombre_marca, nm.codigo_bunker_cliente,
                    nm.cliente_madre_bunker_id, nm.codigo_bunker_cliente_madre,
                    COALESCE(nm.usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre
             FROM public.nodos_vecinos_reintegros r
             JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
             JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
             WHERE r.id = $1::int
             FOR UPDATE OF r, nv`,
            [reintegroId]
        );
        if (reintRes.rows.length === 0) {
            const err = new Error('Solicitud de reintegro no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        const reint = reintRes.rows[0];
        if (String(reint.estado || '').toUpperCase() !== 'PENDIENTE') {
            const err = new Error(`La solicitud ${reint.codigo_solicitud} ya fue procesada (${reint.estado}).`);
            err.statusCode = 409;
            err.code = 'REINTEGRO_NO_PENDIENTE';
            throw err;
        }

        const montoReint = Number(reint.monto_solicitado || 0);
        if (Math.abs(debitoMov - montoReint) > 0.50) {
            const err = new Error(
                `El importe del débito bancario ($${debitoMov.toLocaleString('es-AR')}) no coincide 1:1 con el reintegro solicitado ($${montoReint.toLocaleString('es-AR')}).`
            );
            err.statusCode = 400;
            err.code = 'MONTO_REINTEGRO_NO_COINCIDE';
            throw err;
        }

        const codigoVecino = reint.codigo_vecino || `VEC-${String(reint.nodo_id).padStart(2, '0')}-${String(reint.vecino_id).padStart(4, '0')}`;
        const referenciaBanco = `GALICIA-MOV-${movBancoId}`;

        // 1. Impactar DEBITO en Cuenta Madre Unificada (o subcuenta operativa del Nodo) neteando el CREDITO previo
        let movCcFacturaId = null;
        let saldoResultanteCc = 0;
        let destCc = { ccId: null, usaCuentaMadreUnificada: false, codigoBunkerDestino: reint.codigo_bunker_cliente || null };
        if (helpers.resolverCuentaContableOperativaNodo && helpers.recalcularSaldosCuentaMadreBunker) {
            destCc = await helpers.resolverCuentaContableOperativaNodo(client, {
                nodo_id: reint.nodo_id,
                nombre_marca: reint.nombre_marca,
                codigo_bunker_cliente: reint.codigo_bunker_cliente,
                cliente_madre_bunker_id: reint.cliente_madre_bunker_id,
                codigo_bunker_cliente_madre: reint.codigo_bunker_cliente_madre,
                usar_cuenta_madre_unificada: reint.usar_cuenta_madre_unificada
            });
            if (destCc.ccId) {
                const descBase = `Reintegro Saldo a Favor ${reint.codigo_solicitud} a ${reint.vecino_nombre} (${codigoVecino} · Titular: ${reint.titular_cuenta_destino}) [MovBanco #${movBancoId}]`;
                const descCc = destCc.usaCuentaMadreUnificada
                    ? agregarReferenciaNodoADescripcion(descBase, reint.nombre_marca)
                    : descBase;
                const insMovCc = await client.query(
                    `INSERT INTO public.factura_cuenta_corriente_movimientos (
                        cuenta_corriente_id, tipo_movimiento, monto, saldo_resultante,
                        tipo_comprobante, comprobante_id, descripcion, fecha_movimiento,
                        creado_en, metadatos
                     ) VALUES ($1, 'DEBITO', $2, 0, 'REINTEGRO_SALDO_FAVOR_VECINO_NODO', NULL, $3, NOW(), NOW(), $4)
                     RETURNING id`,
                    [
                        destCc.ccId,
                        montoReint,
                        descCc,
                        JSON.stringify({
                            tipo: 'REINTEGRO_SALDO_FAVOR_VECINO',
                            reintegro_id: Number(reint.id),
                            codigo_solicitud: reint.codigo_solicitud,
                            movimiento_bancario_id: movBancoId,
                            nodo_id: Number(reint.nodo_id),
                            nodo_marca: reint.nombre_marca,
                            vecino_id: Number(reint.vecino_id),
                            codigo_vecino: codigoVecino,
                            vecino_nombre: reint.vecino_nombre,
                            titular_cuenta_destino: reint.titular_cuenta_destino,
                            cbu_cvu_destino: reint.cbu_cvu_destino || null,
                            alias_destino: reint.alias_destino || null,
                            usa_cuenta_madre_unificada: destCc.usaCuentaMadreUnificada,
                            codigo_bunker_cuenta_impactada: destCc.codigoBunkerDestino,
                            monto_tramo: montoReint,
                            referencia: referenciaBanco,
                            responsable
                        })
                    ]
                );
                movCcFacturaId = Number(insMovCc.rows[0].id);
                saldoResultanteCc = await helpers.recalcularSaldosCuentaMadreBunker(client, destCc.ccId);
            }
        }

        // 2. Asiento en libro auxiliar de Nodos (DEBITO signo = +1)
        await client.query(
            `INSERT INTO public.nodos_movimientos_cta_cte (
                nodo_id, lote_canasto_id, pedido_vecino_id, tipo_movimiento, signo,
                monto, saldo_resultante, concepto, referencia_externa, es_simulacion
             ) VALUES ($1, NULL, NULL, 'DEBITO_REINTEGRO_SALDO_FAVOR_VECINO', 1, $2, $3, $4, $5, false)`,
            [
                reint.nodo_id,
                montoReint,
                saldoResultanteCc,
                `Reintegro bancario ${reint.codigo_solicitud} emitido a ${reint.vecino_nombre} (${codigoVecino})`,
                referenciaBanco
            ]
        );

        // 3. Confirmar reserva en subcuenta del vecino (`RESERVADO -> APLICADO`)
        if (reint.movimiento_vecino_cc_id) {
            await client.query(
                `UPDATE public.nodos_vecinos_movimientos_cc
                 SET estado_imputacion = 'APLICADO',
                     referencia_externa = $2,
                     concepto = $3
                 WHERE id = $1::int`,
                [
                    reint.movimiento_vecino_cc_id,
                    referenciaBanco,
                    `Reintegro bancario transferido (${reint.codigo_solicitud} · ${reint.titular_cuenta_destino})`
                ]
            );
        } else {
            await client.query(
                `INSERT INTO public.nodos_vecinos_movimientos_cc (
                    nodo_id, vecino_id, pedido_vecino_id, lote_canasto_id,
                    tipo_movimiento, naturaleza, monto, saldo_resultante,
                    medio_pago, custodia_origen, estado_imputacion, concepto, referencia_externa, es_simulacion
                 ) VALUES ($1, $2, NULL, NULL, 'DEBITO_REINTEGRO_SALDO_FAVOR_BANCO', 'DEBITO', $3, 0, 'TRANSFERENCIA', 'LAMDA', 'APLICADO', $4, $5, false)`,
                [
                    reint.nodo_id,
                    reint.vecino_id,
                    montoReint,
                    `Reintegro bancario transferido (${reint.codigo_solicitud})`,
                    referenciaBanco
                ]
            );
        }

        let saldoActualPost = 0;
        if (helpers.recalcularSaldoSubcuentaVecino) {
            saldoActualPost = await helpers.recalcularSaldoSubcuentaVecino(client, reint.vecino_id);
        }

        await client.query(
            `UPDATE public.nodos_vecinos_reintegros
             SET estado = 'COMPLETADO',
                 movimiento_bancario_id = $2,
                 movimiento_cc_factura_id = $3,
                 resuelto_por = $4,
                 motivo_resolucion = COALESCE(motivo_resolucion, 'Transferencia bancaria conciliada desde Cuentas Bancarias'),
                 fecha_resolucion = NOW(),
                 updated_at = NOW()
             WHERE id = $1::int`,
            [reint.id, movBancoId, movCcFacturaId, responsable]
        );

        const metaPrev = (movBanco.metadata_adicional && typeof movBanco.metadata_adicional === 'object')
            ? { ...movBanco.metadata_adicional }
            : {};
        metaPrev.canal_nodos = true;
        const arrReint = Array.isArray(metaPrev.nodos_reintegros_vecinos) ? metaPrev.nodos_reintegros_vecinos : [];
        arrReint.push({
            reintegro_id: Number(reint.id),
            codigo_solicitud: reint.codigo_solicitud,
            vecino_id: Number(reint.vecino_id),
            nodo_id: Number(reint.nodo_id),
            monto: montoReint
        });
        metaPrev.nodos_reintegros_vecinos = arrReint;

        await client.query(
            `UPDATE public.fin_movimientos_bancarios
             SET metadata_adicional = $2::jsonb
             WHERE id = $1::int`,
            [movBancoId, JSON.stringify(metaPrev)]
        );

        await client.query('COMMIT');
        return {
            ok: true,
            modo: 'REINTEGRO_VECINO',
            movimiento_bancario_id: movBancoId,
            reintegro_id: Number(reint.id),
            codigo_solicitud: reint.codigo_solicitud,
            vecino_id: Number(reint.vecino_id),
            codigo_vecino: codigoVecino,
            vecino_nombre: reint.vecino_nombre,
            nodo_id: Number(reint.nodo_id),
            nodo_marca: reint.nombre_marca,
            cuenta_madre_codigo: destCc.codigoBunkerDestino || reint.codigo_bunker_cliente_madre || reint.codigo_bunker_cliente || null,
            monto_aplicado: montoReint,
            movimiento_cc_factura_id: movCcFacturaId,
            saldo_actual_vecino: Number(saldoActualPost || 0),
            saldo_custodia_lamda: 0
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

/**
 * Opciones vigentes para alimentar la Solapa 2 ("Compra de Tienda Nodo") del modal Vincular en Cuentas Bancarias.
 */
async function listarOpcionesVinculacionNodosParaBanco() {
    await asegurarEsquemaPagosBancariosNodos();

    const [nodosRes, pedidosRes, vecinosRes, reintegrosPendRes] = await Promise.all([
        db.query(
            `SELECT id, slug, codigo_nodo, nombre_marca, COALESCE(modo_prueba, false) AS modo_prueba,
                    codigo_bunker_cliente, cliente_madre_bunker_id, codigo_bunker_cliente_madre,
                    COALESCE(usar_cuenta_madre_unificada, false) AS usar_cuenta_madre_unificada,
                    COALESCE(NULLIF(TRIM(codigo_bunker_cliente_madre), ''), codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_maestro
             WHERE COALESCE(activo, true) = true
             ORDER BY nombre_marca ASC, id ASC`
        ),
        db.query(
            `SELECT npv.id, npv.codigo_pedido, npv.nodo_id, npv.vecino_id, npv.vecino_nombre,
                    npv.vecino_telefono, npv.total_vecino, npv.monto_acreditado_banco, npv.estado_pago, npv.created_at,
                    nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_pedidos_vecinos npv
             JOIN public.nodos_maestro nm ON nm.id = npv.nodo_id
             WHERE COALESCE(nm.activo, true) = true
               AND COALESCE(npv.es_simulacion, false) = false
               AND COALESCE(npv.estado_operativo, '') NOT IN ('ANULADO', 'DEVUELTO_SIN_ENTREGAR')
               AND COALESCE(npv.impactado_cta_cte_pago, false) = false
               AND UPPER(COALESCE(npv.medio_pago, 'TRANSFERENCIA')) <> 'EFECTIVO'
               AND UPPER(COALESCE(npv.estado_pago, '')) NOT IN ('CONCILIADO_BANCO_LAMDA', 'COBRADO_EFECTIVO_GESTOR', 'CORTESIA_BONIFICADA')
             ORDER BY npv.id DESC
             LIMIT 250`
        ),
        db.query(
            `SELECT nv.id AS vecino_id, nv.nodo_id,
                    COALESCE(NULLIF(TRIM(nv.codigo_vecino), ''), 'VEC-' || LPAD(nv.nodo_id::text, 2, '0') || '-' || LPAD(nv.id::text, 4, '0')) AS codigo_vecino,
                    nv.nombre_completo, nv.telefono_whatsapp, nv.dni_cuil, nv.email_contacto,
                    COALESCE(nv.saldo_actual, 0)::numeric(14,2) AS saldo_actual,
                    COALESCE(nv.saldo_custodia_lamda, 0)::numeric(14,2) AS saldo_custodia_lamda,
                    nv.telefono_verificado_at,
                    COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    nm.nombre_marca AS nodo_marca,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo
             FROM public.nodos_vecinos nv
             JOIN public.nodos_maestro nm ON nm.id = nv.nodo_id
             WHERE COALESCE(nv.activo, true) = true
               AND COALESCE(nm.activo, true) = true
               AND (COALESCE(nv.es_simulacion, false) = false OR nv.telefono_verificado_at IS NOT NULL)
             ORDER BY nv.updated_at DESC, nv.id DESC
             LIMIT 500`
        ),
        db.query(
            `SELECT r.id AS reintegro_id, r.codigo_solicitud, r.nodo_id, r.vecino_id,
                    r.monto_solicitado, r.cbu_cvu_destino, r.alias_destino, r.cuit_cuil_titular,
                    r.titular_cuenta_destino, r.coincide_cuenta_origen, r.created_at,
                    nm.nombre_marca AS nodo_marca, COALESCE(nm.modo_prueba, false) AS nodo_modo_prueba,
                    COALESCE(NULLIF(TRIM(nm.codigo_bunker_cliente_madre), ''), nm.codigo_bunker_cliente) AS cuenta_madre_codigo,
                    nv.codigo_vecino, nv.nombre_completo AS vecino_nombre, nv.telefono_whatsapp AS vecino_telefono
             FROM public.nodos_vecinos_reintegros r
             JOIN public.nodos_maestro nm ON nm.id = r.nodo_id
             JOIN public.nodos_vecinos nv ON nv.id = r.vecino_id
             WHERE r.estado = 'PENDIENTE'
               AND COALESCE(nm.activo, true) = true
             ORDER BY r.created_at ASC, r.id ASC
             LIMIT 250`
        )
    ]);

    return {
        ok: true,
        nodos: nodosRes.rows.map(n => ({
            ...n,
            id: Number(n.id),
            modo_prueba: Boolean(n.modo_prueba)
        })),
        pedidos_pendientes: pedidosRes.rows.map(p => ({
            id: Number(p.id),
            codigo_pedido: p.codigo_pedido,
            nodo_id: Number(p.nodo_id),
            nodo_marca: p.nodo_marca,
            cuenta_madre_codigo: p.cuenta_madre_codigo || null,
            vecino_id: p.vecino_id ? Number(p.vecino_id) : null,
            vecino_nombre: p.vecino_nombre,
            vecino_telefono: p.vecino_telefono || '',
            total_vecino: Number(p.total_vecino || 0),
            monto_acreditado_banco: Number(p.monto_acreditado_banco || 0),
            saldo_pendiente: Math.max(0, Number((Number(p.total_vecino || 0) - Number(p.monto_acreditado_banco || 0)).toFixed(2))),
            estado_pago: p.estado_pago,
            created_at: p.created_at
        })).filter(p => p.saldo_pendiente > 0.01),
        vecinos: vecinosRes.rows.map(v => ({
            vecino_id: Number(v.vecino_id),
            nodo_id: Number(v.nodo_id),
            codigo_vecino: v.codigo_vecino,
            nombre_completo: v.nombre_completo,
            telefono_whatsapp: v.telefono_whatsapp || '',
            dni_cuil: v.dni_cuil || '',
            email_contacto: v.email_contacto || '',
            saldo_actual: Number(v.saldo_actual || 0),
            saldo_custodia_lamda: Number(v.saldo_custodia_lamda || 0),
            telefono_verificado: Boolean(v.telefono_verificado_at),
            nodo_modo_prueba: Boolean(v.nodo_modo_prueba),
            nodo_marca: v.nodo_marca,
            cuenta_madre_codigo: v.cuenta_madre_codigo || null
        })),
        reintegros_pendientes: (reintegrosPendRes?.rows || []).map(r => ({
            reintegro_id: Number(r.reintegro_id),
            codigo_solicitud: r.codigo_solicitud,
            nodo_id: Number(r.nodo_id),
            nodo_marca: r.nodo_marca,
            nodo_modo_prueba: Boolean(r.nodo_modo_prueba),
            cuenta_madre_codigo: r.cuenta_madre_codigo || null,
            vecino_id: Number(r.vecino_id),
            codigo_vecino: r.codigo_vecino || '',
            vecino_nombre: r.vecino_nombre || '',
            vecino_telefono: r.vecino_telefono || '',
            monto_solicitado: Number(r.monto_solicitado || 0),
            cbu_cvu_destino: r.cbu_cvu_destino || '',
            alias_destino: r.alias_destino || '',
            cuit_cuil_titular: r.cuit_cuil_titular || '',
            titular_cuenta_destino: r.titular_cuenta_destino || '',
            coincide_cuenta_origen: Boolean(r.coincide_cuenta_origen),
            created_at: r.created_at
        }))
    };
}

module.exports = {
    CUENTA_OFICIAL_GALICIA_DEFAULT,
    CUENTA_SIMULADA_MODO_PRUEBA,
    resolverDatosBancariosSegurosTienda,
    MAX_COMPROBANTE_BYTES,
    esModoLaboratorioPagosNodos,
    obtenerDirectorioComprobantesNodos,
    validarBufferComprobantePago,
    esPedidoPagoConfirmadoNodos,
    esPedidoHabilitadoArmadoDepositoNodos,
    ejecutarMigracionPagosBancariosNodos,
    marcarEsquemaPagosListo,
    asegurarEsquemaPagosBancariosNodos,
    obtenerConfiguracionBancariaCanalNodos,
    obtenerResumenPagosPorPedidosIds,
    enriquecerPedidoConResumenPago,
    obtenerEstadoPagoPublicoPedido,
    registrarAvisoPagoComprador,
    registrarTransferenciaEnPuertaPorGestor,
    obtenerArchivoComprobanteAvisoPago,
    marcarPagoNoRecibidoYSolicitarComprobante,
    obtenerTableroConciliadorGaliciaNodos,
    ingestarExtractoGaliciaParaNodos,
    conciliarCreditosBancariosNodos,
    obtenerMontoUsadoMovimientoBancoTx,
    acreditarSaldoFavorVecinoDesdeBanco,
    desvincularMovimientoBancarioNodo,
    obtenerMapaVinculosYSugerenciasNodosParaMovimientos,
    listarOpcionesVinculacionNodosParaBanco,
    obtenerCuentaOrigenSugeridaVecinoTx,
    solicitarReintegroSaldoFavorVecino,
    cancelarSolicitudReintegroVecino,
    listarSolicitudesReintegroAdmin,
    rechazarSolicitudReintegroAdmin,
    conciliarDebitoBancarioAReintegroVecino
};
