'use strict';

/**
 * Controlador Interno (Torre de Control LAMDA) para Pool Mayorista B2B.
 * Protegido 100% por lamdaCloudAuthGuard.
 */

const fs = require('fs');
const os = require('os');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');

const { pool } = require('../config/database');
const { consultarPadron } = require('../services/arcaService');
const { guardarArchivoPool } = require('../services/poolMediaStorageService');
const { crearTokenAcceso, revocarTokenAcceso, esModoLaboratorioPool } = require('../services/poolAuthService');
const { imprimirRotulosCajasZebra, generarPdfRotulosOrden } = require('../services/poolZebraRotulosService');
const PoolSvc = require('../services/poolMayoristaService');
const PoolV2 = require('../services/poolMayoristaV2Service');
const PoolOla1 = require('../services/poolOla1Service');
const PoolCompulsa = require('../services/poolCompulsaTransporteService');
const PoolRadar = require('../services/poolRadarTransportesService');
const PoolBridge = require('../services/poolProveedoresBridgeService');
const PoolLiqSvc = require('../services/poolLiquidacionService');
const PoolModo = require('../services/poolModoService');

const uploadTempDisk = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => cb(null, os.tmpdir()),
        filename: (_req, file, cb) => {
            const ext = path.extname(String(file.originalname || '')).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10) || '.bin';
            cb(null, `lamda_pool_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`);
        }
    }),
    limits: { fileSize: 35 * 1024 * 1024, files: 1 }
});

const middlewareUploadUnico = uploadTempDisk.single('archivo');

async function limpiarArchivoTemporal(file) {
    if (file && file.path) {
        await fs.promises.unlink(file.path).catch(() => {});
    }
}

function getActorUsuario(req) {
    const u = req.lamdaUser || req.user || {};
    return {
        id: u.id ? Number(u.id) : 1,
        usuario: u.usuario || u.nombre || 'Operador LAMDA'
    };
}

function handleError(res, err, contexto = 'POOL-ADMIN') {
    const status = Number(err.statusCode) || 500;
    if (status >= 500) {
        console.error(`[${contexto}] ❌`, err);
    }
    return res.status(status).json({
        success: false,
        ok: false,
        error: err.message || 'Error interno en Pool Mayorista',
        code: err.code || undefined
    });
}

// ---------------------------------------------------------------------------
// Maestros: Productores, Transportistas, ARCA A5, Clientes Búnker
// ---------------------------------------------------------------------------

exports.listarProductores = async (req, res) => {
    try {
        const incluirPruebas = String(req.query?.incluir_pruebas || '') === '1';
        const data = await PoolSvc.listarProductores(pool, { incluirPruebas });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearProductor = async (req, res) => {
    try {
        const data = await PoolSvc.crearProductor(pool, req.body || {});
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarTransportistas = async (req, res) => {
    try {
        const incluirPruebas = String(req.query?.incluir_pruebas || '') === '1';
        const data = await PoolSvc.listarTransportistas(pool, { incluirPruebas });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearTransportista = async (req, res) => {
    try {
        const data = await PoolSvc.crearTransportista(pool, req.body || {});
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.radarTransportesPublico = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolRadar.relevarTransportesPublicosCorredor(pool, {
            localidad: b.localidad || '',
            provincia: b.provincia || '',
            tipoBusqueda: b.tipo_busqueda || 'CORREDOR_ORIGEN',
            destinoLocalidad: b.destino_localidad || 'La Plata',
            usarIa: b.usar_ia !== false
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RADAR-TRANSP');
    }
};

exports.incorporarCandidatosRadar = async (req, res) => {
    try {
        const data = await PoolRadar.incorporarCandidatosRadarAlPadron(pool, {
            candidatos: Array.isArray(req.body?.candidatos) ? req.body.candidatos : []
        }, getActorUsuario(req));
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RADAR-INC');
    }
};

exports.validarAporteContactoTransporte = async (req, res) => {
    try {
        const data = await PoolRadar.resolverAporteContactoLamda(pool, req.params.transportistaId, {
            accion: req.body?.accion || 'APROBAR',
            notas: req.body?.notas || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RADAR-APORTE');
    }
};

exports.lookupArcaCuit = async (req, res) => {
    try {
        const cuit = PoolSvc.limpiarCuit(req.params.cuit);
        if (cuit.length !== 11) {
            return res.status(400).json({ success: false, error: 'CUIT inválido (11 dígitos).' });
        }
        const pad = await consultarPadron(cuit).catch((e) => ({ error: e.message }));
        return res.json({ success: true, cuit, arca: pad });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.listarClientesBunkerResumen = async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        const params = [];
        let where = `WHERE UPPER(COALESCE(codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'`;
        if (q) {
            params.push(`%${q}%`);
            where += ` AND (cliente_nombre ILIKE $1 OR razon_social ILIKE $1 OR codigo_bunker_cliente ILIKE $1 OR cuit_cuil ILIKE $1)`;
        }
        const r = await pool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil, condicion_iva,
                    whatsapp_facturas, email_facturas, email_portal
             FROM public.bunker_clientes
             ${where}
             ORDER BY cliente_nombre ASC
             LIMIT 40`,
            params
        );
        return res.json({ success: true, data: r.rows });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// V2: Acuerdo Marco, Portal Único Productor, Alertas, Kill-Switch, Cupos, Consultas y Remanentes
// ---------------------------------------------------------------------------

exports.actualizarAcuerdoMarco = async (req, res) => {
    try {
        const data = await PoolV2.actualizarAcuerdoMarcoProductor(pool, req.params.productorId, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ACUERDO');
    }
};

exports.generarTokenPortalProductor = async (req, res) => {
    try {
        const portLog = Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005);
        const rawBase = String(req.body?.base_url || '').trim();
        const hostSinPuerto = String(req.hostname || 'localhost').trim() || 'localhost';
        const labFallbackBase = `${req.protocol}://${hostSinPuerto}:${portLog}`;
        const baseUrl = esModoLaboratorioPool()
            ? (/^https?:\/\/[a-z0-9.:-]+$/i.test(rawBase) ? rawBase.replace(/\/+$/, '') : labFallbackBase)
            : '';
        const data = await PoolV2.emitirPortalProductorToken(pool, req.params.productorId, {
            baseUrlOverride: baseUrl,
            expiresDays: req.body?.expires_days ? parseInt(req.body.expires_days, 10) : 180,
            regenerar: Boolean(req.body?.regenerar),
            usuario: getActorUsuario(req)
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-PORTAL-TOKEN');
    }
};

exports.listarAlertasMonitoreo = async (_req, res) => {
    try {
        const data = await PoolV2.listarAlertasMonitoreoLamda(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ALERTAS');
    }
};

exports.pausarOReanudarCampana = async (req, res) => {
    try {
        const b = req.body || {};
        const pausar = b.pausar !== undefined ? Boolean(b.pausar) : true;
        const data = await PoolV2.pausarOReanudarCampanaLamda(pool, req.params.id, {
            pausar,
            motivo: b.motivo || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-KILLSWITCH');
    }
};

exports.ampliarCupoCampana = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolV2.ampliarCupoViajeProductor(pool, req.params.id, null, {
            cantidadCajasAdicionales: b.cantidad_cajas_adicionales,
            descripcionTramo: b.descripcion_tramo || 'Ampliación de cupo / pallet adicional',
            diferenciaFlete: b.diferencia_flete || 0
        }, { tipo: 'LAMDA_ADMIN', nombre: getActorUsuario(req).usuario });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-CUPO-AMPLIAR');
    }
};

exports.derivarRemanenteCompras = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolBridge.derivarRemanenteAComprasLamda(pool, {
            campanaId: req.params.id,
            cajasSobrantes: b.cajas_sobrantes !== undefined && b.cajas_sobrantes !== '' ? parseInt(b.cajas_sobrantes, 10) : null,
            costoUnitarioNeto: b.costo_unitario_neto !== undefined && b.costo_unitario_neto !== '' ? Number(b.costo_unitario_neto) : null,
            modalidadPago: b.modalidad_pago || 'CONSIGNACION_A_ROTACION',
            numeroRemito: b.numero_remito || null,
            notas: b.notas || '',
            actorUsuarioId: u.id,
            actorNombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-REMANENTE-BRIDGE');
    }
};

exports.moderarConsulta = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolV2.moderarConsultaLamda(pool, {
            consultaId: req.params.consultaId,
            visiblePublico: b.visible_publico !== undefined ? Boolean(b.visible_publico) : false,
            motivo: b.motivo || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODERAR-CONSULTA');
    }
};

exports.responderConsultaAdmin = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolV2.responderConsultaPublica(pool, {
            consultaId: req.params.consultaId,
            autorTipo: 'LAMDA_ADMIN',
            autorLabel: `Equipo LAMDA (${u.usuario})`,
            textoRespuesta: b.texto_respuesta || '',
            mediaArchivosIds: Array.isArray(b.media_archivos_ids) ? b.media_archivos_ids : []
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RESPONDER-CONSULTA-ADMIN');
    }
};

exports.simularTresEscalones = async (req, res) => {
    try {
        const b = req.body || {};
        const data = PoolV2.calcularEstructuraTresEscalones({
            precioProdAnticipadoNeto: b.precio_prod_anticipado_neto ?? b.precio_productor_neto_caja,
            precioProdSenaNeto: b.precio_prod_sena_neto,
            precioProdArriboNeto: b.precio_prod_arribo_neto,
            recargoSenaPorcentaje: b.recargo_sena_porcentaje ?? 4,
            recargoArriboPorcentaje: b.recargo_arribo_porcentaje ?? 8,
            pesoNetoCajaKg: b.peso_neto_caja_kg,
            alicuotaIvaProducto: b.alicuota_iva_producto ?? 21,
            fleteTotalNeto: b.flete_total_neto ?? 0,
            cupoTotalCajas: b.cupo_total_cajas ?? b.cupo_maximo_cajas ?? 10,
            comisionPorcentaje: b.comision_porcentaje ?? 8,
            comisionMinimaPorCaja: b.comision_minima_por_caja ?? 0
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-SIMULAR-V2');
    }
};

exports.obtenerConfiguracionModo = async (_req, res) => {
    try {
        const data = await PoolModo.obtenerConfiguracionModoPool(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODO-GET');
    }
};

exports.actualizarConfiguracionModo = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolModo.actualizarModoOperacionPool(pool, {
            modoOperacion: b.modo_operacion,
            usuarioId: u.id,
            usuarioNombre: u.usuario,
            nota: b.nota || ''
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODO-PUT');
    }
};

exports.actualizarConfiguracionOperativa = async (req, res) => {
    try {
        const data = await PoolModo.actualizarConfiguracionOperativaPool(pool, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-CONFIG-OP-PUT');
    }
};

exports.obtenerTermometroInteres = async (req, res) => {
    try {
        const data = await PoolModo.obtenerTermometroInteres(pool, {
            filtro: req.query.filtro || 'TODOS',
            busqueda: req.query.q || ''
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-TERMOMETRO');
    }
};

function sondearViteActivoHttp(port = 5173, timeoutMs = 600) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (ok) => {
            if (settled) return;
            settled = true;
            resolve(Boolean(ok));
        };
        const req = http.get(
            { host: '127.0.0.1', port: Number(port), path: '/@vite/client' },
            (res) => {
                const ct = String(res.headers['content-type'] || '').toLowerCase();
                let body = '';
                res.on('data', (chunk) => {
                    if (body.length < 512) body += chunk.toString('utf8');
                });
                res.on('end', () => {
                    const ok = res.statusCode === 200 && (
                        ct.includes('javascript') ||
                        body.includes('vite') ||
                        body.includes('createHotContext')
                    );
                    finish(ok);
                });
            }
        );
        req.setTimeout(timeoutMs, () => {
            try { req.destroy(); } catch (_) {}
            finish(false);
        });
        req.on('error', () => finish(false));
    });
}

function detectarInterfacesRedLocales() {
    const nets = os.networkInterfaces();
    const encontrados = [];
    for (const [iface, addrs] of Object.entries(nets || {})) {
        for (const a of (addrs || [])) {
            if (a.family !== 'IPv4' || a.internal) continue;
            const ip = String(a.address || '').trim();
            if (!ip) continue;
            let tipo = 'LAN';
            let icono = '📱';
            if (ip.startsWith('100.')) {
                tipo = 'TAILSCALE';
                icono = '🌐';
            } else if (/tailscale/i.test(iface)) {
                tipo = 'TAILSCALE';
                icono = '🌐';
            } else if (ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) {
                tipo = 'LAN';
                icono = '📶';
            }
            encontrados.push({
                ip,
                tipo,
                iface,
                label: `${icono} ${tipo === 'TAILSCALE' ? 'Tailscale' : 'Wi-Fi / LAN'} (${iface}): ${ip}`
            });
        }
    }
    // Priorizar LAN primero, luego Tailscale, luego localhost
    encontrados.sort((a, b) => {
        const score = (x) => (x.tipo === 'LAN' ? 0 : (x.tipo === 'TAILSCALE' ? 1 : 2));
        return score(a) - score(b);
    });
    encontrados.push({
        ip: 'localhost',
        tipo: 'LOCALHOST',
        iface: 'loopback',
        label: '💻 Solo esta PC: localhost'
    });
    return encontrados;
}

exports.obtenerLabNetworkInfo = async (_req, res) => {
    try {
        const esLab = esModoLaboratorioPool();
        const hosts = detectarInterfacesRedLocales();
        const hostMovilPref = hosts.find(h => h.tipo === 'LAN') || hosts.find(h => h.tipo === 'TAILSCALE') || hosts[0];
        const viteActivo = esLab ? await sondearViteActivoHttp(5173, 600) : false;
        const distPath = path.resolve(__dirname, '../../../b2b-portal/dist/index.html');
        const distDisponible = fs.existsSync(distPath);

        const cliRes = await pool.query(
            `SELECT bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva,
                    EXISTS (SELECT 1 FROM public.pool_ordenes po WHERE po.bunker_cliente_id = bc.id) AS participo_pool
             FROM public.bunker_clientes bc
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente, '')) NOT LIKE 'CB-NODO-%'
             ORDER BY participo_pool DESC, bc.id ASC
             LIMIT 25`
        );

        return res.json({
            success: true,
            data: {
                es_laboratorio: esLab,
                vite_activo: viteActivo,
                dist_disponible: distDisponible,
                puerto_logistica: Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005),
                puerto_vite: 5173,
                hosts,
                host_recomendado_movil: hostMovilPref?.ip || 'localhost',
                clientes_b2b_preview: cliRes.rows
            }
        });
    } catch (err) {
        return handleError(res, err, 'POOL-LAB-NET');
    }
};

// ---------------------------------------------------------------------------
// OLA 1: Piloto Controlado, Contactos Omnicanal, Vidriera, Multi-Tramo,
//        Economía Dual (Modo A/B) y Garantías Simétricas
// ---------------------------------------------------------------------------

exports.listarClientesPiloto = async (_req, res) => {
    try {
        const data = await PoolModo.listarClientesPilotoPool(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-PILOTO-LIST');
    }
};

exports.toggleClientePiloto = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolModo.toggleClientePilotoPool(pool, {
            bunkerClienteId: b.bunker_cliente_id,
            habilitado: b.habilitado !== undefined ? Boolean(b.habilitado) : true,
            origen: b.origen || 'MANUAL',
            nota: b.nota || '',
            usuarioId: u.id,
            usuarioNombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-PILOTO-TOGGLE');
    }
};

exports.obtenerContactosOmnicanal = async (req, res) => {
    try {
        const data = await PoolOla1.obtenerContactosOmnicanalCliente(pool, req.params.bunkerClienteId);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-CONTACTOS-OMNI');
    }
};

exports.actualizarVidrieraProductor = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const data = await PoolOla1.actualizarVidrieraProductor(pool, req.params.productorId, req.body || {}, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-VIDRIERA-PATCH');
    }
};

exports.subirArchivoVidrieraProductor = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const productorId = Number(req.params.productorId);
            const cat = String(req.body?.categoria || 'FOTO_PLANTA_PRODUCTOR').toUpperCase();
            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: cat,
                productorId,
                campanaId: null,
                actorTipo: 'LAMDA_ADMIN',
                actorLabel: usuario.usuario
            });
            return res.status(201).json({ success: true, data: arch });
        } catch (err) {
            return handleError(res, err, 'POOL-VIDRIERA-UPLOAD');
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.guardarTramosFlete = async (req, res) => {
    try {
        const tramos = Array.isArray(req.body?.tramos) ? req.body.tramos : [];
        const data = await PoolOla1.guardarTramosFleteCampana(pool, req.params.id, tramos, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-TRAMOS-FLETE');
    }
};

exports.simularEconomiaOla1 = async (req, res) => {
    try {
        const b = req.body || {};
        const tramos = Array.isArray(b.tramos_flete)
            ? b.tramos_flete
            : await PoolOla1.listarTramosFleteCampana(pool, req.params.id);
        const data = PoolOla1.calcularEstructuraEconomicaOla1({
            precioProdAnticipadoNeto: b.precio_prod_anticipado_neto ?? b.precio_productor_neto_caja,
            precioProdSenaNeto: b.precio_prod_sena_neto,
            precioProdArriboNeto: b.precio_prod_arribo_neto,
            recargoSenaPorcentaje: b.recargo_sena_porcentaje ?? 4,
            recargoArriboPorcentaje: b.recargo_arribo_porcentaje ?? 8,
            pesoNetoCajaKg: b.peso_neto_caja_kg ?? 10,
            alicuotaIvaProducto: b.alicuota_iva_producto ?? 10.5,
            tramosFlete: tramos,
            fleteTotalNeto: b.flete_total_neto ?? 0,
            alicuotaIvaFleteDefault: b.alicuota_iva_flete_default ?? 21,
            cupoBaseProrrateoCajas: b.cupo_base_prorrateo_cajas ?? b.cupo_minimo_cajas ?? 10,
            comisionPorcentaje: b.comision_porcentaje ?? b.comision_valor ?? 8,
            comisionMinimaPorCaja: b.comision_minima_por_caja ?? 0,
            modoFacturacion: b.modo_facturacion_pool || 'MODO_A_FACTURA_UNICA_PRODUCTOR',
            habilitarAnticipado: b.habilitar_escalon_anticipo !== false,
            habilitarSena: b.habilitar_escalon_sena !== false,
            habilitarArribo: b.habilitar_escalon_arribo !== false,
            usarEscalaComisionLamda: Boolean(b.usar_escala_comision_lamda),
            escalaComisionLamda: b.escala_comision_lamda_json,
            atencionProdAnticipadoPct: b.atencion_prod_anticipado_pct ?? 0,
            atencionProdVolumen: b.atencion_prod_volumen_json
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ECO-OLA1-SIM');
    }
};

exports.guardarEconomiaOla1 = async (req, res) => {
    try {
        const data = await PoolOla1.guardarConfiguracionEconomicaOla1(pool, req.params.id, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ECO-OLA1-SAVE');
    }
};

exports.activarVentanaSenas = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolOla1.activarVentanaSenasConAbsorcionLamda(pool, req.params.id, {
            absorberCajasFaltantes: Boolean(b.absorber_cajas_faltantes),
            nota: b.nota || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ACTIVAR-SENAS');
    }
};

exports.preauditarHitoPago = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolOla1.preauditarHitoPagoLamda(pool, {
            hitoId: req.params.hitoId,
            nota: b.nota || '',
            acreditarDirecto: Boolean(b.acreditar_directo)
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-PREAUDITAR-HITO');
    }
};

exports.autorizarDespachoGarantizado = async (req, res) => {
    try {
        const data = await PoolOla1.autorizarDespachoGarantizadoLamda(pool, req.params.id, {
            nota: req.body?.nota || '',
            fechaRetiroConfirmada: req.body?.fecha_retiro_confirmada || null,
            franjaRetiroConfirmada: req.body?.franja_retiro_confirmada || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-LUZ-VERDE');
    }
};

// ---------------------------------------------------------------------------
// Campañas 360° y Snapshot
// ---------------------------------------------------------------------------

exports.listarCampanas = async (req, res) => {
    try {
        const incluirDescartadas = req.query.incluir_descartadas === '1' || req.query.incluir_descartadas === 'true';
        const data = await PoolSvc.listarCampanasAdmin(pool, { incluirDescartadas });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.crearCampana = async (req, res) => {
    try {
        const data = await PoolSvc.crearCampana(pool, req.body || {}, getActorUsuario(req));
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerCampanaDetalle = async (req, res) => {
    try {
        const data = await PoolSvc.obtenerCampanaDetalle360(pool, req.params.id);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.subirFotoCampanaAdmin = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            const cat = String(req.body?.categoria || 'FOTO_LOTE').toUpperCase();
            const arch = await guardarArchivoPool({
                db: pool,
                file: req.file,
                categoria: cat,
                campanaId: campId,
                actorTipo: 'LAMDA_ADMIN',
                actorLabel: usuario.usuario
            });
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: campId,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario.id,
                actorNombre: usuario.usuario,
                tipoEvento: 'ARCHIVO_CARGADO_ADMIN',
                entidadAfectada: 'CAMPANA',
                archivoId: arch.id,
                payload: { categoria: cat, archivo_uid: arch.archivo_uid }
            });
            return res.status(201).json({ success: true, data: arch });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.editarFichaAsistida = async (req, res) => {
    try {
        const campId = Number(req.params.id);
        const usuario = getActorUsuario(req);
        const cRes = await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const c = cRes.rows[0];
        if (c.snapshot_congelado_at) {
            return res.status(409).json({ success: false, error: 'Snapshot congelado: ya no se pueden editar especificaciones técnicas.' });
        }
        const b = req.body || {};
        const upd = await pool.query(
            `UPDATE public.pool_campanas
             SET titulo_comercial = COALESCE(NULLIF($2,''), titulo_comercial),
                 producto_nombre = COALESCE(NULLIF($3,''), producto_nombre),
                 calibre_categoria = COALESCE($4, calibre_categoria),
                 cosecha = COALESCE($5, cosecha),
                 tipo_envase = COALESCE(NULLIF($6,''), tipo_envase),
                 peso_neto_caja_kg = COALESCE($7, peso_neto_caja_kg),
                 condiciones_estiba = COALESCE($8, condiciones_estiba),
                 notas_tecnicas = COALESCE($9, notas_tecnicas),
                 precio_productor_neto_caja = COALESCE($10, precio_productor_neto_caja),
                 alicuota_iva_producto = COALESCE($11, alicuota_iva_producto),
                 updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [
                campId,
                b.titulo_comercial ?? '',
                b.producto_nombre ?? '',
                b.calibre_categoria !== undefined ? b.calibre_categoria : null,
                b.cosecha !== undefined ? b.cosecha : null,
                b.tipo_envase ?? '',
                b.peso_neto_caja_kg ? Number(b.peso_neto_caja_kg) : null,
                b.condiciones_estiba !== undefined ? b.condiciones_estiba : null,
                b.notas_tecnicas !== undefined ? b.notas_tecnicas : null,
                b.precio_productor_neto_caja !== undefined && b.precio_productor_neto_caja !== '' ? Number(b.precio_productor_neto_caja) : null,
                b.alicuota_iva_producto !== undefined ? Number(b.alicuota_iva_producto) : null
            ]
        );
        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: campId,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario.id,
            actorNombre: usuario.usuario,
            tipoEvento: 'FICHA_ASISTIDA_ACTUALIZADA',
            entidadAfectada: 'CAMPANA',
            payload: b
        });
        return res.json({ success: true, data: upd.rows[0] });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Tokens y Despacho Omnicanal (Cero wa.me / mailto:)
// ---------------------------------------------------------------------------

exports.listarCampanasInvitables = async (req, res) => {
    try {
        const incluirEnsayo = req.query.incluir_ensayo === '1' || req.query.incluir_ensayo === 'true';
        const r = await pool.query(
            `SELECT c.id, c.codigo, c.slug, c.titulo_comercial, c.producto_nombre,
                    c.estado, c.visibilidad_campana, c.cupo_minimo_cajas, c.cupo_maximo_cajas,
                    c.cajas_reservadas_activas, c.peso_neto_caja_kg, c.fecha_llegada_estimada,
                    c.precio_anticipado_final_caja, c.precio_sena_final_caja, c.precio_plano_final_caja,
                    p.nombre_marca AS productor_marca, p.localidad AS productor_localidad
             FROM public.pool_campanas c
             INNER JOIN public.pool_productores p ON p.id = c.productor_id
             WHERE c.estado IN ('PUBLICADA','CUPO_ALCANZADO_ABIERTA','PUBLICADA_PREVENTA','CUPO_CONFIRMADO_INTEGRANDO_SENAS','EN_TRANSITO','EN_TRANSITO_ORIGEN','CERRADA_PREVENTA_EN_TRANSITO')
               AND COALESCE(c.pausada_por_lamda, FALSE) = FALSE
               AND ($1::boolean = TRUE OR COALESCE(c.visibilidad_campana, 'GENERAL') <> 'ENSAYO_PRIVADO')
             ORDER BY c.fecha_llegada_estimada ASC NULLS LAST, c.id DESC`,
            [incluirEnsayo]
        );
        const esLab = esModoLaboratorioPool();
        const hosts = esLab ? detectarInterfacesRedLocales() : [];
        const hostMovilPref = hosts.find(h => h.tipo === 'LAN') || hosts.find(h => h.tipo === 'TAILSCALE') || hosts[0];
        return res.json({
            success: true,
            data: r.rows,
            red: {
                es_laboratorio: esLab,
                host_recomendado_movil: hostMovilPref?.ip || 'localhost',
                puerto_logistica: Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005)
            }
        });
    } catch (err) {
        return handleError(res, err, 'POOL-INVITABLES');
    }
};

exports.formalizarOrdenEnBunker = async (req, res) => {
    try {
        const data = await PoolOla1.formalizarCompradorOrdenEnBunker(pool, req.params.ordenId, {
            listaPrecioId: req.body?.lista_precio_id || 5,
            usuario: getActorUsuario(req)
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-FORMALIZAR-BUNKER');
    }
};

exports.generarFacturaModoBOrden = async (req, res) => {
    try {
        const data = await PoolOla1.generarBorradorFacturaModoBComprador(pool, req.params.ordenId, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-FACTURA-MODO-B');
    }
};

exports.generarTokenActor = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const campId = Number(req.params.id);
        const cRes = await pool.query(`SELECT id, slug, codigo FROM public.pool_campanas WHERE id = $1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const camp = cRes.rows[0];
        const b = req.body || {};

        let bunkerClienteId = b.bunker_cliente_id ? Number(b.bunker_cliente_id) : null;
        let prospectoId = b.prospecto_id ? Number(b.prospecto_id) : null;
        let labelFinal = String(b.destinatario_label || '').trim();
        let contactoFinal = String(b.destinatario_contacto || '').trim();
        let clienteResumen = null;
        let prospectoResumen = null;
        let contactosOmni = { telefonos: [], emails: [] };

        // Si el prospecto ya fue convertido a cliente Búnker, emitir Pase Nominal automáticamente
        if (!bunkerClienteId && prospectoId) {
            const pRes = await pool.query(
                `SELECT id, nombre_fantasia, telefono_whatsapp, email, convertido_cliente_id
                 FROM public.bunker_prospectos WHERE id = $1 LIMIT 1`,
                [prospectoId]
            );
            const pr = pRes.rows[0] || null;
            if (pr?.convertido_cliente_id) {
                bunkerClienteId = Number(pr.convertido_cliente_id);
                prospectoId = null;
            } else if (pr) {
                prospectoResumen = pr;
                if (!labelFinal) labelFinal = pr.nombre_fantasia || '';
                if (!contactoFinal) contactoFinal = pr.telefono_whatsapp || '';
                if (pr.telefono_whatsapp) contactosOmni.telefonos.push({ valor: pr.telefono_whatsapp, label: 'WhatsApp Prospecto' });
                if (pr.email) contactosOmni.emails.push({ valor: pr.email, label: 'Email Prospecto' });
            }
        }

        if (bunkerClienteId) {
            const cliRes = await pool.query(
                `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil
                 FROM public.bunker_clientes WHERE id = $1 LIMIT 1`,
                [bunkerClienteId]
            );
            if (cliRes.rowCount > 0) {
                clienteResumen = cliRes.rows[0];
                contactosOmni = await PoolOla1.obtenerContactosOmnicanalCliente(pool, bunkerClienteId).catch(() => ({ telefonos: [], emails: [] }));
                if (!labelFinal) labelFinal = clienteResumen.cliente_nombre || clienteResumen.razon_social || '';
                if (!contactoFinal) contactoFinal = contactosOmni.telefonos?.[0]?.valor || '';
            } else {
                bunkerClienteId = null;
            }
        }

        const tokenInfo = await crearTokenAcceso(pool, {
            rol: b.rol,
            campanaId: camp.id,
            cotizacionId: b.cotizacion_id || null,
            ordenId: b.orden_id || null,
            prospectoId,
            bunkerClienteId,
            slug: camp.slug,
            baseUrlOverride: b.base_url || '',
            destinatarioLabel: labelFinal,
            destinatarioContacto: contactoFinal,
            permisos: b.permisos || [],
            expiresDays: b.expires_days || 45,
            createdByUsuarioId: usuario.id
        });
        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: camp.id,
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario.id,
            actorNombre: usuario.usuario,
            tipoEvento: 'TOKEN_ACCESO_GENERADO',
            entidadAfectada: 'TOKEN',
            payload: {
                rol: tokenInfo.rol,
                token_prefix: tokenInfo.token_prefix,
                destinatario: tokenInfo.destinatario_label,
                bunker_cliente_id: bunkerClienteId,
                prospecto_id: prospectoId
            }
        });
        return res.status(201).json({
            success: true,
            data: {
                ...tokenInfo,
                es_pase_nominal_cliente: Boolean(bunkerClienteId),
                cliente: clienteResumen,
                prospecto: prospectoResumen,
                contactos_omnicanal: contactosOmni
            }
        });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.revocarToken = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const row = await revocarTokenAcceso(pool, req.params.tokenId, usuario.id);
        if (row.campana_id) {
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: row.campana_id,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario.id,
                actorNombre: usuario.usuario,
                tipoEvento: 'TOKEN_ACCESO_REVOCADO',
                entidadAfectada: 'TOKEN',
                payload: { token_id: row.id, rol: row.rol, prefix: row.token_prefix }
            });
        }
        return res.json({ success: true, data: row });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.despacharOmnicanal = async (req, res) => {
    try {
        const campId = Number(req.params.id || req.body?.campana_id || 0) || null;
        const usuario = getActorUsuario(req);
        const {
            canales = {},
            destinatarios_whatsapp = [],
            destinatarios_email = [],
            asunto_email = '',
            mensaje_whatsapp = '',
            mensaje_email = '',
            url_enlace = '',
            adjuntar_qr_wa = false,
            contexto_actor = 'ACTOR'
        } = req.body || {};

        const usarWa = Boolean(canales.whatsapp);
        const usarEmail = Boolean(canales.email);
        if (!usarWa && !usarEmail) {
            return res.status(400).json({ success: false, error: 'Seleccioná WhatsApp y/o Email.' });
        }

        const waList = (Array.isArray(destinatarios_whatsapp) ? destinatarios_whatsapp : String(destinatarios_whatsapp || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.replace(/\D/g, '').length >= 8);
        const emailList = (Array.isArray(destinatarios_email) ? destinatarios_email : String(destinatarios_email || '').split(','))
            .map(v => String(v || '').trim())
            .filter(v => v.includes('@'));

        if (usarWa && waList.length === 0) {
            return res.status(400).json({ success: false, error: 'Ingresá al menos un número de WhatsApp válido.' });
        }
        if (usarEmail && emailList.length === 0) {
            return res.status(400).json({ success: false, error: 'Ingresá al menos un Email válido.' });
        }

        const resultados = { whatsapp: null, email: null };

        if (usarWa) {
            const factBase = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
            try {
                let resp;
                if (adjuntar_qr_wa && url_enlace) {
                    const qrDataUrl = await QRCode.toDataURL(url_enlace, { margin: 2, width: 320 });
                    const base64Clean = qrDataUrl.replace(/^data:image\/png;base64,/, '');
                    resp = await fetch(`${factBase}/facturacion/whatsapp/enviar-imagen`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            destinatarios: waList.join(','),
                            imagenBase64: base64Clean,
                            caption: mensaje_whatsapp || url_enlace
                        }),
                        signal: AbortSignal.timeout(8000)
                    });
                } else {
                    resp = await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            destinatarios: waList.join(','),
                            mensajeTexto: mensaje_whatsapp || url_enlace
                        }),
                        signal: AbortSignal.timeout(8000)
                    });
                }
                const j = await resp.json().catch(() => ({}));
                resultados.whatsapp = {
                    success: Boolean(resp.ok && j.success),
                    simulated: Boolean(j.simulated || esModoLaboratorioPool()),
                    destinatarios: waList,
                    detalle: j
                };
            } catch (waErr) {
                resultados.whatsapp = { success: false, destinatarios: waList, error: waErr.message };
            }
        }

        if (usarEmail) {
            try {
                const emailService = require('../../facturacion/services/emailService');
                const cuerpoHtml = String(mensaje_email || mensaje_whatsapp || '')
                    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
                const attachments = [];
                if (url_enlace) {
                    const qrPng = await QRCode.toBuffer(url_enlace, { margin: 2, width: 260 });
                    attachments.push({ filename: 'acceso-pool-lamda.png', content: qrPng, cid: 'pool_qr_inline' });
                }
                const htmlBody = `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">${cuerpoHtml}${url_enlace ? `<p style="margin-top:16px;"><a href="${url_enlace}" style="background:#7c3aed;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:bold;">Abrir Enlace Directo</a></p><p><img src="cid:pool_qr_inline" alt="QR" style="width:160px;height:160px;"/></p>` : ''}</div>`;
                const eRes = await emailService.enviarEmail({
                    to: emailList.join(', '),
                    subject: asunto_email || 'LAMDA · Pool Mayorista B2B',
                    htmlBody,
                    attachments
                });
                resultados.email = { success: true, destinatarios: emailList, simulated: Boolean(eRes.simulated), messageId: eRes.messageId || null };
            } catch (emErr) {
                resultados.email = { success: false, destinatarios: emailList, error: emErr.message };
            }
        }

        if (campId) {
            await PoolSvc.registrarEventoAuditoria(pool, {
                campanaId: campId,
                actorTipo: 'LAMDA_ADMIN',
                actorId: usuario.id,
                actorNombre: usuario.usuario,
                tipoEvento: 'COMUNICACION_OMNICANAL_ENVIADA',
                entidadAfectada: 'COMUNICACION',
                payload: { contexto_actor, resultados }
            });
        }

        return res.json({ success: true, resultados });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Fletes, Precio Plano y Ciclo de Vida Campaña
// ---------------------------------------------------------------------------

exports.solicitarCotizacionFlete = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolSvc.solicitarCotizacionFlete(pool, req.params.id, {
            transportistaId: b.transportista_id || null,
            nombreTransporte: b.nombre_transporte || '',
            destinoDireccion: b.destino_direccion || 'Depósito LAMDA La Plata, Buenos Aires',
            notas: b.notas || '',
            baseUrlOverride: b.base_url || ''
        }, getActorUsuario(req));
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cargarCotizacionFleteManual = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            let evidenciaId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'COTIZACION_FLETE_ADJUNTO',
                    campanaId: campId,
                    actorTipo: 'LAMDA_ADMIN',
                    actorLabel: usuario.usuario
                });
                evidenciaId = arch.id;
            }
            const data = await PoolSvc.cargarCotizacionFleteManualAsistida(pool, campId, req.body || {}, evidenciaId, usuario);
            return res.status(201).json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.aprobarCotizacionFlete = async (req, res) => {
    try {
        const data = await PoolSvc.aprobarCotizacionFlete(pool, req.params.id, req.params.cotId, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.simularPrecioPlano = async (req, res) => {
    try {
        const b = req.body || {};
        const calc = PoolSvc.calcularPrecioPlano({
            precioProductorNetoCaja: b.precio_productor_neto_caja,
            pesoNetoCajaKg: b.peso_neto_caja_kg,
            alicuotaIvaProducto: b.alicuota_iva_producto,
            fleteTotalNeto: b.flete_total_neto,
            cupoMinimoCajas: b.cupo_minimo_cajas,
            cupoMaximoCajas: b.cupo_maximo_cajas,
            pagadorFlete: b.pagador_flete,
            comisionTipo: b.comision_tipo,
            comisionValor: b.comision_valor
        });
        return res.json({ success: true, data: calc });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.guardarPrecioPlano = async (req, res) => {
    try {
        const data = await PoolSvc.guardarConstructorPrecioPlano(pool, req.params.id, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.publicarCampana = async (req, res) => {
    try {
        const data = await PoolSvc.publicarYCongelarCampana(pool, req.params.id, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cerrarRondaACobro = async (req, res) => {
    try {
        const data = await PoolSvc.cerrarRondaACobro(pool, req.params.id, {
            motivoExcepcion: req.body?.motivo_excepcion || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

async function despacharAvisoMasivoOmnicanal(campanaId, {
    tipoEvento = 'AVISO_OMNICANAL_POOL',
    asunto = 'LAMDA · Pool Mayorista B2B',
    mensaje = '',
    canales = { whatsapp: true, email: true },
    contactos = null,
    usuario = {}
}) {
    const dest = contactos || await PoolSvc.obtenerContactosReservantesCampana(pool, campanaId);
    const usarWa = Boolean(canales?.whatsapp) && dest.whatsapps.length > 0;
    const usarEmail = Boolean(canales?.email) && dest.emails.length > 0;
    const resultados = { whatsapp: null, email: null, destinatarios: dest };

    if (usarWa && mensaje) {
        const factBase = String(process.env.FACTURACION_API_URL || `http://127.0.0.1:${process.env.FACTURACION_PORT || 3004}`).replace(/\/+$/, '');
        try {
            const resp = await fetch(`${factBase}/facturacion/whatsapp/enviar-mensaje`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: dest.whatsapps.join(','),
                    mensajeTexto: mensaje
                }),
                signal: AbortSignal.timeout(8000)
            });
            const j = await resp.json().catch(() => ({}));
            resultados.whatsapp = {
                success: Boolean(resp.ok && j.success),
                simulated: Boolean(j.simulated || esModoLaboratorioPool()),
                destinatarios: dest.whatsapps,
                detalle: j
            };
        } catch (errWa) {
            resultados.whatsapp = { success: false, destinatarios: dest.whatsapps, error: errWa.message };
        }
    }

    if (usarEmail && mensaje) {
        try {
            const emailService = require('../../facturacion/services/emailService');
            const cuerpoHtml = String(mensaje)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
            const eRes = await emailService.enviarEmail({
                to: dest.emails.join(', '),
                subject: asunto,
                htmlBody: `<div style="font-family:Arial,sans-serif;line-height:1.5;color:#0f172a;">${cuerpoHtml}</div>`
            });
            resultados.email = {
                success: true,
                simulated: Boolean(eRes.simulated),
                destinatarios: dest.emails,
                messageId: eRes.messageId || null
            };
        } catch (errEm) {
            resultados.email = { success: false, destinatarios: dest.emails, error: errEm.message };
        }
    }

    if (usarWa || usarEmail) {
        await PoolSvc.registrarEventoAuditoria(pool, {
            campanaId: Number(campanaId),
            actorTipo: 'LAMDA_ADMIN',
            actorId: usuario?.id || 1,
            actorNombre: usuario?.usuario || 'Operador LAMDA',
            tipoEvento,
            entidadAfectada: 'COMUNICACION',
            payload: resultados
        });
    }

    return resultados;
}

exports.prorrogarCampana = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const b = req.body || {};
        const data = await PoolSvc.prorrogarCampana(pool, req.params.id, {
            nuevaFechaCorte: b.nueva_fecha_corte,
            motivo: b.motivo || ''
        }, usuario);

        let aviso = null;
        if (b.notificar_reservantes) {
            const fechaTxt = new Date(data.fecha_corte_efectiva).toLocaleDateString('es-AR');
            const msg = String(b.mensaje_personalizado || '').trim()
                || `Hola! Te informamos que la ronda del Pool Mayorista "${data.titulo_comercial}" (${data.codigo}) fue prorrogada hasta el ${fechaTxt}.${b.motivo ? ` Motivo: ${b.motivo}.` : ''} Tu reserva sigue vigente.`;
            aviso = await despacharAvisoMasivoOmnicanal(data.id, {
                tipoEvento: 'AVISO_PRORROGA_ENVIADO',
                asunto: `Prórroga Pool Mayorista · ${data.titulo_comercial}`,
                mensaje: msg,
                canales: b.canales || { whatsapp: true, email: true },
                usuario
            });
        }
        return res.json({ success: true, data, aviso_omnicanal: aviso });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cancelarCampana = async (req, res) => {
    try {
        const usuario = getActorUsuario(req);
        const b = req.body || {};
        const contactosPrevios = b.notificar_reservantes
            ? await PoolSvc.obtenerContactosReservantesCampana(pool, req.params.id)
            : null;

        const data = await PoolSvc.cancelarCampanaSinCupo(pool, req.params.id, {
            motivo: b.motivo || 'Cancelada desde Torre de Control',
            tipo: b.tipo || 'CANCELADA_SIN_CUPO'
        }, usuario);

        let aviso = null;
        if (b.notificar_reservantes && contactosPrevios) {
            const msg = String(b.mensaje_personalizado || '').trim()
                || `Hola! La ronda del Pool Mayorista "${data.titulo_comercial}" (${data.codigo}) cerró sin alcanzar el cupo mínimo (${b.motivo || 'sin cargo'}). Tu reserva fue anulada limpiamente sin compromiso de pago.`;
            aviso = await despacharAvisoMasivoOmnicanal(data.id, {
                tipoEvento: 'AVISO_CANCELACION_ENVIADO',
                asunto: `Cierre sin cupo Pool Mayorista · ${data.titulo_comercial}`,
                mensaje: msg,
                canales: b.canales || { whatsapp: true, email: true },
                contactos: contactosPrevios,
                usuario
            });
        }
        return res.json({ success: true, data, aviso_omnicanal: aviso });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.cancelarOrdenFaltaPago = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolSvc.cancelarOrdenPorFaltaDePago(pool, req.params.ordenId, {
            motivo: b.motivo || '',
            reabrirCupo: Boolean(b.reabrir_cupo),
            nuevaFechaCorteReapertura: b.nueva_fecha_corte_reapertura || null
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// Órdenes: Liberación Asistida, Recepción, QC Parcial, Zebra, Entrega y Liquidación
// ---------------------------------------------------------------------------

exports.liberarOrdenAsistido = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const ordenId = Number(req.params.ordenId);
            const ordRes = await pool.query(`SELECT campana_id FROM public.pool_ordenes WHERE id = $1 LIMIT 1`, [ordenId]);
            if (ordRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Orden no encontrada.' });

            let archivoId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'LIBERACION_ASISTIDA_ADJUNTO',
                    campanaId: ordRes.rows[0].campana_id,
                    ordenId,
                    actorTipo: 'LAMDA_ADMIN',
                    actorLabel: usuario.usuario
                });
                archivoId = arch.id;
            }

            const data = await PoolSvc.liberarOrdenAsistidoPorLamda(pool, ordenId, {
                motivo: req.body?.motivo || '',
                tipoConfirmacion: req.body?.tipo_confirmacion || 'PAGO_ACREDITADO',
                archivoId
            }, usuario);
            return res.json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.registrarRecepcion = [
    middlewareUploadUnico,
    async (req, res) => {
        try {
            const usuario = getActorUsuario(req);
            const campId = Number(req.params.id);
            let fotoArchivoId = null;
            if (req.file) {
                const arch = await guardarArchivoPool({
                    db: pool,
                    file: req.file,
                    categoria: 'FOTO_RECEPCION_GALPON',
                    campanaId: campId,
                    actorTipo: 'LAMDA_DEPOSITO',
                    actorLabel: usuario.usuario
                });
                fotoArchivoId = arch.id;
            }
            const data = await PoolSvc.registrarRecepcionDeposito(pool, campId, {
                cajasRecibidas: req.body?.cajas_recibidas,
                montoFleteRealFinal: req.body?.monto_flete_real_final,
                observaciones: req.body?.observaciones || '',
                fotoArchivoId
            }, usuario);
            return res.json({ success: true, data });
        } catch (err) {
            return handleError(res, err);
        } finally {
            await limpiarArchivoTemporal(req.file);
        }
    }
];

exports.registrarQcCajas = async (req, res) => {
    try {
        const cajas = Array.isArray(req.body?.cajas) ? req.body.cajas : [];
        const data = await PoolSvc.registrarQcParcialOrden(pool, req.params.ordenId, cajas, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.rotulosZebraOrden = async (req, res) => {
    try {
        const soloPreview = Boolean(req.body?.solo_preview);
        const cajaIds = Array.isArray(req.body?.caja_ids) ? req.body.caja_ids : null;
        const data = await imprimirRotulosCajasZebra(pool, {
            ordenId: req.params.ordenId,
            cajaIds,
            soloPreview
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.rotulosPdfOrden = async (req, res) => {
    try {
        const { buffer, filename } = await generarPdfRotulosOrden(pool, req.params.ordenId);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        return res.send(buffer);
    } catch (err) {
        return handleError(res, err);
    }
};

exports.confirmarEntregaMvp = async (req, res) => {
    try {
        const data = await PoolSvc.confirmarEntregaLocalMvp(pool, req.params.ordenId, {
            cajasAEntregar: req.body?.cajas_a_entregar || null,
            receptorNombre: req.body?.receptor_nombre || '',
            receptorDni: req.body?.receptor_dni || '',
            observaciones: req.body?.observaciones || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.obtenerLiquidacion = async (req, res) => {
    try {
        const data = await PoolSvc.calcularYGuardarLiquidacion(pool, req.params.id, {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.actualizarLiquidacion = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolSvc.calcularYGuardarLiquidacion(pool, req.params.id, {
            montoFleteRealFinal: b.monto_flete_real_final,
            destinoDiferenciaFlete: b.destino_diferencia_flete || 'PRODUCTOR',
            ajusteDiferenciaFleteLamda: b.ajuste_diferencia_flete_lamda,
            observaciones: b.observaciones || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err);
    }
};

exports.generarFacturaComisionBorrador = async (req, res) => {
    try {
        const data = await PoolLiqSvc.generarBorradorFacturaComision(pool, req.params.id, {
            incluirAjusteFlete: Boolean(req.body?.incluir_ajuste_flete)
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-LIQ-FACTURA');
    }
};

exports.descargarPdfLiquidacion = async (req, res) => {
    try {
        const { buffer, filename } = await PoolLiqSvc.generarPdfResumenLiquidacion(pool, req.params.id);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        return res.send(buffer);
    } catch (err) {
        return handleError(res, err, 'POOL-LIQ-PDF');
    }
};

exports.listarEventosCampana = async (req, res) => {
    try {
        const campId = Number(req.params.id);
        const actor = String(req.query.actor || '').trim();
        const ordenId = req.query.orden_id ? Number(req.query.orden_id) : null;
        const params = [campId];
        let where = `WHERE e.campana_id = $1`;
        if (actor) {
            params.push(actor);
            where += ` AND e.actor_tipo = $${params.length}`;
        }
        if (ordenId) {
            params.push(ordenId);
            where += ` AND e.orden_id = $${params.length}`;
        }
        const r = await pool.query(
            `SELECT e.*, a.archivo_uid
             FROM public.pool_eventos_auditoria e
             LEFT JOIN public.pool_archivos a ON a.id = e.archivo_id
             ${where}
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT 250`,
            params
        );
        return res.json({ success: true, data: r.rows });
    } catch (err) {
        return handleError(res, err);
    }
};

// ---------------------------------------------------------------------------
// V2: Acuerdo Marco, Portal Único Productor, Alertas, Kill-Switch, Cupos, Consultas y Remanentes
// ---------------------------------------------------------------------------

exports.actualizarAcuerdoMarco = async (req, res) => {
    try {
        const data = await PoolV2.actualizarAcuerdoMarcoProductor(pool, req.params.productorId, req.body || {}, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ACUERDO');
    }
};

exports.generarTokenPortalProductor = async (req, res) => {
    try {
        const portLog = Number(process.env.LOGISTICA_PORT || process.env.PORT_LOGISTICA || 3005);
        const rawBase = String(req.body?.base_url || '').trim();
        const hostSinPuerto = String(req.hostname || 'localhost').trim() || 'localhost';
        const labFallbackBase = `${req.protocol}://${hostSinPuerto}:${portLog}`;
        const baseUrl = esModoLaboratorioPool()
            ? (/^https?:\/\/[a-z0-9.:-]+$/i.test(rawBase) ? rawBase.replace(/\/+$/, '') : labFallbackBase)
            : '';
        const data = await PoolV2.emitirPortalProductorToken(pool, req.params.productorId, {
            baseUrlOverride: baseUrl,
            expiresDays: req.body?.expires_days ? parseInt(req.body.expires_days, 10) : 180,
            regenerar: Boolean(req.body?.regenerar),
            usuario: getActorUsuario(req)
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-PORTAL-TOKEN');
    }
};

exports.listarAlertasMonitoreo = async (_req, res) => {
    try {
        const data = await PoolV2.listarAlertasMonitoreoLamda(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-ALERTAS');
    }
};

exports.pausarOReanudarCampana = async (req, res) => {
    try {
        const b = req.body || {};
        const pausar = b.pausar !== undefined ? Boolean(b.pausar) : true;
        const data = await PoolV2.pausarOReanudarCampanaLamda(pool, req.params.id, {
            pausar,
            motivo: b.motivo || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-KILLSWITCH');
    }
};

exports.ampliarCupoCampana = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolV2.ampliarCupoViajeProductor(pool, req.params.id, null, {
            cantidadCajasAdicionales: b.cantidad_cajas_adicionales,
            descripcionTramo: b.descripcion_tramo || 'Ampliación de cupo / pallet adicional',
            diferenciaFlete: b.diferencia_flete || 0
        }, { tipo: 'LAMDA_ADMIN', nombre: getActorUsuario(req).usuario });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-CUPO-AMPLIAR');
    }
};

exports.derivarRemanenteCompras = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolBridge.derivarRemanenteAComprasLamda(pool, {
            campanaId: req.params.id,
            cajasSobrantes: b.cajas_sobrantes !== undefined && b.cajas_sobrantes !== '' ? parseInt(b.cajas_sobrantes, 10) : null,
            costoUnitarioNeto: b.costo_unitario_neto !== undefined && b.costo_unitario_neto !== '' ? Number(b.costo_unitario_neto) : null,
            modalidadPago: b.modalidad_pago || 'CONSIGNACION_A_ROTACION',
            numeroRemito: b.numero_remito || null,
            notas: b.notas || '',
            actorUsuarioId: u.id,
            actorNombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-REMANENTE-BRIDGE');
    }
};

exports.moderarConsulta = async (req, res) => {
    try {
        const b = req.body || {};
        const data = await PoolV2.moderarConsultaLamda(pool, {
            consultaId: req.params.consultaId,
            visiblePublico: b.visible_publico !== undefined ? Boolean(b.visible_publico) : false,
            motivo: b.motivo || ''
        }, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODERAR-CONSULTA');
    }
};

exports.responderConsultaAdmin = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolV2.responderConsultaPublica(pool, {
            consultaId: req.params.consultaId,
            autorTipo: 'LAMDA_ADMIN',
            autorLabel: `Equipo LAMDA (${u.usuario})`,
            textoRespuesta: b.texto_respuesta || '',
            mediaArchivosIds: Array.isArray(b.media_archivos_ids) ? b.media_archivos_ids : []
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RESPONDER-CONSULTA-ADMIN');
    }
};

exports.simularTresEscalones = async (req, res) => {
    try {
        const b = req.body || {};
        const data = PoolV2.calcularEstructuraTresEscalones({
            precioProdAnticipadoNeto: b.precio_prod_anticipado_neto ?? b.precio_productor_neto_caja,
            precioProdSenaNeto: b.precio_prod_sena_neto,
            precioProdArriboNeto: b.precio_prod_arribo_neto,
            recargoSenaPorcentaje: b.recargo_sena_porcentaje ?? 4,
            recargoArriboPorcentaje: b.recargo_arribo_porcentaje ?? 8,
            pesoNetoCajaKg: b.peso_neto_caja_kg,
            alicuotaIvaProducto: b.alicuota_iva_producto ?? 21,
            fleteTotalNeto: b.flete_total_neto ?? 0,
            cupoTotalCajas: b.cupo_total_cajas ?? b.cupo_maximo_cajas ?? 10,
            comisionPorcentaje: b.comision_porcentaje ?? 8,
            comisionMinimaPorCaja: b.comision_minima_por_caja ?? 0
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-SIMULAR-V2');
    }
};

exports.obtenerConfiguracionModo = async (_req, res) => {
    try {
        const data = await PoolModo.obtenerConfiguracionModoPool(pool);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODO-GET');
    }
};

exports.actualizarConfiguracionModo = async (req, res) => {
    try {
        const b = req.body || {};
        const u = getActorUsuario(req);
        const data = await PoolModo.actualizarModoOperacionPool(pool, {
            modoOperacion: b.modo_operacion,
            usuarioId: u.id,
            usuarioNombre: u.usuario,
            nota: b.nota || ''
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-MODO-PUT');
    }
};

exports.obtenerTermometroInteres = async (req, res) => {
    try {
        const data = await PoolModo.obtenerTermometroInteres(pool, {
            filtro: req.query.filtro || 'TODOS',
            busqueda: req.query.q || ''
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-TERMOMETRO');
    }
};

// ---------------------------------------------------------------------------
// Ola 2 Logística: Compulsa / Pool de Cotizaciones Multi-Transporte
// ---------------------------------------------------------------------------

exports.listarCompulsas = async (req, res) => {
    try {
        const data = await PoolCompulsa.listarCompulsas(pool, {
            productorId: req.query.productor_id ? Number(req.query.productor_id) : null,
            campanaId: req.query.campana_id ? Number(req.query.campana_id) : null,
            soloIndependientes: req.query.independientes === '1' || req.query.independientes === 'true'
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-LIST');
    }
};

exports.crearOAbrirCompulsa = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const comp = await PoolCompulsa.crearOAbrirCompulsaFlete(pool, req.body || {}, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        const detalle = await PoolCompulsa.obtenerDetalleCompulsaComparativa(pool, comp.id);
        return res.status(201).json({ success: true, data: detalle });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-CREATE');
    }
};

exports.obtenerCompulsaDetalle = async (req, res) => {
    try {
        const data = await PoolCompulsa.obtenerDetalleCompulsaComparativa(pool, req.params.compulsaId);
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-DETAIL');
    }
};

exports.invitarTransportistasCompulsa = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const b = req.body || {};
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const data = await PoolCompulsa.invitarTransportistasCompulsa(pool, req.params.compulsaId, {
            transportistas: Array.isArray(b.transportistas) ? b.transportistas : [],
            tramoCotizado: b.tramo_cotizado || 'RUTA_COMPLETA',
            notas: b.notas || '',
            baseUrlOverride: esModoLaboratorioPool() ? baseUrl : ''
        }, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-INVITAR');
    }
};

exports.cargarOfertaManualCompulsa = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const data = await PoolCompulsa.cargarOfertaManualEnCompulsa(pool, req.params.compulsaId, req.body || {}, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        return res.status(201).json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-OFERTA-MANUAL');
    }
};

exports.adjudicarCompulsa = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const data = await PoolCompulsa.adjudicarCompulsaFlete(pool, req.params.compulsaId, req.body || {}, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-COMPULSAS-ADJUDICAR');
    }
};

exports.descartarBorradorOEnsayoAdmin = async (req, res) => {
    try {
        const u = getActorUsuario(req);
        const data = await PoolV2.descartarBorradorOEnsayo(pool, {
            campanaId: req.params.id,
            motivo: req.body?.motivo || 'Descartado desde Torre de Control LAMDA'
        }, {
            tipo: 'LAMDA_ADMIN',
            id: u.id,
            nombre: u.usuario
        });
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-DESCARTAR-ENSAYO');
    }
};

exports.reabrirEnsayoCampana = async (req, res) => {
    try {
        const data = await PoolV2.reabrirCampanaEnsayoPrivado(pool, req.params.id, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-REABRIR-ENSAYO');
    }
};

exports.cambiarVisibilidadCampana = async (req, res) => {
    try {
        const data = await PoolV2.cambiarVisibilidadCampanaCongelada(
            pool,
            req.params.id,
            req.body?.visibilidad_campana,
            getActorUsuario(req)
        );
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-VISIBILIDAD');
    }
};

exports.resetearProductorEstadoCeroLab = async (req, res) => {
    try {
        const data = await PoolV2.resetearProductorAEstadoCeroLab(pool, req.params.productorId, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-RESET-ESTADO-CERO-LAB');
    }
};

exports.limpiarEnsayosPrivadosProductor = async (req, res) => {
    try {
        const data = await PoolV2.limpiarEnsayosPrivadosProductor(pool, req.params.productorId, getActorUsuario(req));
        return res.json({ success: true, data });
    } catch (err) {
        return handleError(res, err, 'POOL-LIMPIAR-ENSAYOS');
    }
};

exports.exportarPlantillaVideoProductor = async (req, res) => {
    try {
        const pId = Number(req.params.productorId);
        const pRes = await pool.query(`SELECT * FROM public.pool_productores WHERE id = $1 LIMIT 1`, [pId]);
        if (pRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Productor no encontrado.' });
        const prod = pRes.rows[0];

        const [cfgRes, trRes, tokRes] = await Promise.all([
            pool.query(`SELECT deposito_lamda_direccion, deposito_lamda_horario_recepcion FROM public.pool_configuracion WHERE id = 1 LIMIT 1`).catch(() => ({ rows: [] })),
            pool.query(`SELECT * FROM public.pool_transportistas WHERE activo = TRUE AND COALESCE(es_prueba_automatizada, FALSE) = FALSE ORDER BY nombre_comercial ASC`),
            pool.query(`SELECT token_prefix FROM public.pool_tokens_acceso WHERE productor_id = $1 AND rol = 'PRODUCTOR_PORTAL' AND activo = TRUE ORDER BY id DESC LIMIT 1`, [pId]).catch(() => ({ rows: [] }))
        ]);
        const cfgDep = cfgRes.rows[0] || {};
        const clasif = PoolRadar.clasificarTransportistasPorCorredor(trRes.rows, {
            provincia: prod.provincia || '',
            localidad: prod.localidad || ''
        });
        const expresosEjemplo = (clasif.sugeridos_corredor || []).slice(0, 4).map(t => ({
            nombre: t.nombre_comercial,
            rol: t.rol_ruta === 'DIRECTO_A_LA_PLATA'
                ? 'Directo a La Plata'
                : (t.rol_ruta === 'TRONCAL_HASTA_CABECERA_CABA'
                    ? (t.direccion_cabecera_intermedia ? `Hasta ${t.direccion_cabecera_intermedia}` : 'Hasta Cabecera CABA')
                    : (t.rol_ruta === 'MULTIRUTA_NACIONAL' ? 'Red Nacional → La Plata' : 'Corredor origen'))
        }));

        const slugBase = String(prod.nombre_marca || prod.razon_social || `productor-${pId}`)
            .toLowerCase()
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `productor-${pId}`;
        const marcaClean = String(prod.nombre_marca || prod.razon_social || 'Productor').trim();
        const destNombre = String(prod.contacto_nombre || '').trim().split(/\s+/)[0] || marcaClean;
        const ubicacion = [prod.localidad, prod.provincia].filter(Boolean).join(', ') || 'Origen';
        const depDir = cfgDep.deposito_lamda_direccion || 'Av. 19 N° 406, La Plata';
        const depHorario = cfgDep.deposito_lamda_horario_recepcion || 'Lun a Vie 08:00 a 15:00 hs';
        const fileSlug = `${slugBase}`;

        const plantilla = {
            slug: fileSlug,
            marca: marcaClean,
            marca_pronunciacion: marcaClean.replace(/['’]/g, ''),
            destinatario_nombre: destNombre,
            razon_social: prod.razon_social,
            ubicacion,
            portal_token: tokRes.rows[0]?.token_prefix ? `<REEMPLAZAR_POR_TOKEN_COMPLETO_${tokRes.rows[0].token_prefix}>` : '<REEMPLAZAR_POR_TOKEN_PORTAL>',
            productor_codigo: prod.codigo,
            deposito_lamda_dir: depDir,
            deposito_lamda_horario: depHorario,
            ejemplo: {
                es_ilustrativo: true,
                nota_disclaimer: 'Ejemplo ilustrativo · Vos definís cajas, seña y precio neto en cada lote',
                producto_nombre: '<COMPLETAR_PRODUCTO_EJEMPLO>',
                producto_corto: '<PRODUCTO_CORTO>',
                calibre_categoria: 'Cosecha 2026',
                envase: 'Caja 10 kg',
                cajas: 10,
                peso_caja_kg: 10,
                precio_neto_caja: 100000,
                precio_neto_kg: 10000,
                alicuota_iva: 10.5,
                sena_pct: 50,
                saldo_pct: 50,
                flete_referencia_total_neto: 85000,
                comision_lamda_pct_referencia: Number(prod.comision_default_porcentaje || 8)
            },
            expresos_ejemplo: expresosEjemplo,
            voz: {
                modelos: ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts', 'gemini-3.8-flash-tts'],
                voice_name: 'Orus',
                style_prompt: `Leé el siguiente texto en español argentino rioplatense natural, pausado, cálido, sobrio y profesional, como un dueño de taller hablándole de par a par a un productor amigo. Sin tono publicitario exagerado ni apuro. Hacé pausas claras entre oraciones. Pronunciá 'Lánda' suave y naturalmente como marca de una sola fluidez, '${marcaClean.replace(/['’]/g, '')}' con naturalidad, 'cuit' como cuit y 'iva' como iva.`
            },
            output_rel: `reports/LAMDA_Pool_Productores_${fileSlug}.mp4`,
            poster_rel: `reports/LAMDA_Pool_Productores_${fileSlug}_poster.webp`,
            escenas: [
                {
                    id: 'apertura',
                    etiqueta: 'POOL MAYORISTA',
                    titulo: 'Venta directa a comercios, sin carga administrativa',
                    subtitulos: [
                        `Hola ${destNombre}, te armamos este resumen breve para llegar con todo claro a la charla.`,
                        `La idea es conectar directo a ${marcaClean} con comercios reales de La Plata.`,
                        'Sin exigir pallet cerrado completo ni perseguir diez chats por WhatsApp.'
                    ],
                    tts_text: `Hola ${destNombre}, te armamos este resumen breve para que llegues con todo claro a nuestra charla. La idea es simple: conectar directo a ${marcaClean.replace(/['’]/g, '')} con comercios reales de La Plata, sin exigir un pallet cerrado completo ni cargarte diez chats sueltos por WhatsApp.`
                },
                {
                    id: 'roles',
                    etiqueta: 'LOS 3 ROLES',
                    titulo: 'Cada uno hace lo que sabe hacer',
                    subtitulos: [
                        'Vos producís en origen, fijás tu precio neto y facturás directo al comprador.',
                        'LAMDA verifica comercios con CUIT, ordena el flete y audita cada transferencia.',
                        'Recibimos la carga en La Plata y liberamos solo contra saldo 100% acreditado.'
                    ],
                    tts_text: 'El esquema tiene tres roles bien claros. Vos producís en origen, definís tu precio neto en planta y facturás directo al comprador. Lánda verifica a los comercios con cuit, coordina el flete, audita las transferencias y recibe la carga en La Plata. Y los comercios reservan directo dentro de un lote consolidado.'
                },
                {
                    id: 'garantia_cobro',
                    etiqueta: 'TU PLATA Y TU CARGA',
                    titulo: 'Cuándo cobrás cada peso (y por qué nunca despachás a ciegas)',
                    mostrar_badge_ejemplo: true,
                    subtitulos: [
                        'Los valores de este video son solo un ejemplo ilustrativo: vos definís cajas, seña y tu neto en cada lote.',
                        '1. Primero se suman reservas firmes con CUIT. Todavía no movés una sola caja.',
                        '2. Al completar el cupo, se acredita la seña en tu cuenta antes de despachar.',
                        `3. Recién ahí sale el flete hacia nuestro depósito en ${depDir}.`,
                        '4. Ninguna caja se entrega sin el saldo restante acreditado y tu factura emitida.'
                    ],
                    tts_text: `Vayamos al eje más importante: tu plata y tu carga. Aclaración clave: los valores de ejemplo son solo ilustrativos; vos definís la cantidad de cajas, el porcentaje de seña y tu neto en cada partida. Paso uno: primero se suman reservas firmes con cuit; hasta completar el cupo no movés una sola caja. Paso dos: recién cuando se acredita la seña en tu cuenta se autoriza la salida desde planta. Paso tres: el transporte consolida la entrega en nuestro depósito de ${depDir}. Y paso cuatro: ninguna caja se entrega sin el saldo restante acreditado y tu factura emitida.`
                },
                {
                    id: 'pantalla_propuesta',
                    etiqueta: 'TU PORTAL · PASO 1',
                    titulo: 'Tu vidriera y tu oferta, en lenguaje simple',
                    mostrar_badge_ejemplo: true,
                    subtitulos: [
                        'Así vas a ver tu espacio desde el celular: tu planta, habilitaciones y un único precio neto por caja.',
                        'Flete y gestión LAMDA se suman aparte sin tocar tu neto.',
                        expresosEjemplo.length > 0
                            ? `Ya tenés precargados ${expresosEjemplo.length} expresos reales de tu zona para pedir presupuestos.`
                            : 'Podés elegir tu expreso habitual o dejarnos la logística a nosotros.'
                    ],
                    tts_text: `Así se ve tu propio portal desde el celular. Tenés tu presentación de planta y tus certificaciones, y armás un lote cargando un único precio neto en mano por caja. Flete y gestión de Lánda se suman arriba sin tocar nunca lo que te queda limpio.`
                },
                {
                    id: 'pantalla_pallet_cobros',
                    etiqueta: 'TU PORTAL · EN VIVO',
                    titulo: 'Pallet en vivo y cobros listos para facturar',
                    mostrar_badge_ejemplo: true,
                    subtitulos: [
                        'En vivo ves qué cajas ya están reservadas, por qué razón social y con qué CUIT.',
                        'Conciliás señas en 1 clic subiendo el extracto de tu Home Banking.',
                        'Facturás todo el lote en ARCA en 1 clic (sin dar Clave Fiscal) o bajás el Excel contable.'
                    ],
                    tts_text: 'Una vez publicado el lote, seguís todo desde pantallas muy limpias. En el mapa del pallet ves en tiempo real qué cajas se reservaron, con razón social y cuit de cada comercio. Para las señas, subís el extracto de tu Home Banking y conciliás en un clic. Y para facturar, bajás el Excel listo para tu contador o emitís todas las facturas en Arca en un solo clic por delegación oficial, sin entregarnos jamás tu clave fiscal.'
                },
                {
                    id: 'cierre',
                    etiqueta: 'MODO PRUEBA PRIVADO',
                    titulo: 'Ya está listo para recorrer juntos en la reunión',
                    subtitulos: [
                        'Tu espacio hoy está en Modo Prueba Privado: solo lo vemos vos y LAMDA.',
                        'En la charla lo revisamos juntos y ajustamos cajas, seña y precio real.',
                        `Recién cuando vos confirmes, sale a comercios piloto. ¡Nos vemos pronto, ${destNombre}!`
                    ],
                    tts_text: `Para que estés totalmente tranquilo: tu espacio hoy está en modo prueba privado, solo lo vemos vos y Lánda. En la reunión lo recorremos juntos en quince minutos, ajustamos tus valores reales de cajas, seña y precio neto, y recién cuando vos des el visto bueno sale a comercios piloto. Nos vemos pronto, ${destNombre}.`
                }
            ]
        };

        if (String(req.query?.download || '') === '1') {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Content-Disposition', `attachment; filename="${fileSlug}.json"`);
            return res.send(JSON.stringify(plantilla, null, 2));
        }
        return res.json({ success: true, data: plantilla });
    } catch (err) {
        return handleError(res, err, 'POOL-VIDEO-CONFIG');
    }
};

exports.simularReservasDemoLab = async (req, res) => {
    try {
        if (!esModoLaboratorioPool()) {
            return res.status(403).json({ success: false, error: 'La simulación de reservas de demo solo está habilitada en Modo Laboratorio.' });
        }
        const dbCheck = await pool.query(`SELECT current_database() AS db`);
        if (String(dbCheck.rows[0]?.db || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
            return res.status(403).json({ success: false, error: 'Bloqueado: solo permitido sobre la base etiquetas_pruebas.' });
        }

        const campId = Number(req.params.id);
        const cRes = await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        let camp = cRes.rows[0];

        // Asegurar al menos 1 foto real (sintética) y 1 tramo de flete antes de congelar
        const fotoCnt = await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM public.pool_archivos WHERE campana_id = $1 AND activo = TRUE AND categoria IN ('FOTO_LOTE','CERTIFICADO_LOTE')`,
            [camp.id]
        );
        if ((fotoCnt.rows[0]?.cnt || 0) === 0) {
            const sharp = require('sharp');
            const { guardarPngOWeBpBufferEnPool } = require('../services/poolMediaStorageService');
            const buf = await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: 120, g: 53, b: 15 } } }).webp().toBuffer();
            await guardarPngOWeBpBufferEnPool({
                db: pool, buffer: buf, nombreOriginal: 'demo-lab-lote.webp',
                categoria: 'FOTO_LOTE', campanaId: camp.id, actorTipo: 'LAMDA_ADMIN', actorLabel: 'Kit Demo Lab'
            });
        }

        const trCnt = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public.pool_flete_tramos WHERE campana_id = $1`, [camp.id]);
        if ((trCnt.rows[0]?.cnt || 0) === 0) {
            const trM = await pool.query(
                `SELECT id, nombre_comercial FROM public.pool_transportistas WHERE activo = TRUE AND COALESCE(es_prueba_automatizada, FALSE) = FALSE ORDER BY CASE WHEN nombre_normalizado='mostto' THEN 0 ELSE 1 END, id ASC LIMIT 1`
            );
            const tr = trM.rows[0] || { id: null, nombre_comercial: 'Expreso Demo Lab' };
            await PoolOla1.guardarTramosFleteCampana(pool, camp.id, [{
                orden_tramo: 1,
                nombre_tramo: 'Origen → Depósito LAMDA La Plata',
                modalidad_operativa: 'EXPRESO_TERCERO',
                transportista_id: tr.id,
                nombre_transporte: tr.nombre_comercial,
                origen_texto: camp.origen_texto || 'Origen',
                destino_texto: 'Av. 19 N° 406, La Plata',
                contratante_pagador: 'PRODUCTOR',
                monto_neto: 85000,
                alicuota_iva: 21,
                seguro_valor_declarado_neto: 0
            }], getActorUsuario(req));
        }

        if (!camp.snapshot_congelado_at) {
            await PoolOla1.guardarConfiguracionEconomicaOla1(pool, camp.id, {
                visibilidad_campana: 'ENSAYO_PRIVADO',
                modo_facturacion_pool: camp.modo_facturacion_pool || 'MODO_A_FACTURA_UNICA_PRODUCTOR',
                regla_activacion_sena: 'AL_COMPLETAR_CUPO',
                porcentaje_sena: Number(camp.porcentaje_sena || 50),
                precio_prod_anticipado_neto: Number(camp.precio_productor_neto_caja || 100000),
                alicuota_iva_producto: Number(camp.alicuota_iva_producto || 10.5),
                comision_porcentaje: Number(camp.comision_valor || 8),
                comision_minima_por_caja: Number(camp.comision_minima_por_caja || 0),
                cupo_minimo_cajas: Number(camp.cupo_minimo_cajas || 10),
                cupo_maximo_cajas: Number(camp.cupo_maximo_cajas || 10)
            }, getActorUsuario(req));
            camp = (await PoolSvc.publicarYCongelarCampana(pool, camp.id, getActorUsuario(req)))?.campana || camp;
        }

        // Completar con hasta 3 clientes B2B reales distintos de etiquetas_pruebas
        const freshC = (await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1`, [camp.id])).rows[0];
        const cupoObjetivo = Math.max(1, Number(freshC.cupo_minimo_cajas || freshC.cupo_maximo_cajas || 10));
        let faltan = Math.max(0, cupoObjetivo - Number(freshC.cajas_reservadas_activas || 0));

        const cliRes = await pool.query(
            `SELECT bc.id, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva,
                    d.id AS dom_id, d.direccion, d.localidad
             FROM public.bunker_clientes bc
             LEFT JOIN LATERAL (
                 SELECT id, direccion, localidad FROM public.clientes_domicilios
                 WHERE bunker_cliente_id = bc.id AND COALESCE(activo, TRUE) = TRUE
                 ORDER BY es_predeterminado DESC, id ASC LIMIT 1
             ) d ON TRUE
             WHERE UPPER(COALESCE(bc.codigo_bunker_cliente,'')) NOT LIKE 'CB-NODO-%'
               AND regexp_replace(COALESCE(bc.cuit_cuil,''), '[^0-9]', '', 'g') ~ '^[0-9]{11}$'
               AND NOT EXISTS (
                   SELECT 1 FROM public.pool_ordenes o
                   WHERE o.campana_id = $1 AND o.bunker_cliente_id = bc.id
                     AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
               )
             ORDER BY bc.id ASC LIMIT 3`,
            [camp.id]
        );

        const ordenesCreadas = [];
        const clientesDisp = cliRes.rows;
        for (let i = 0; i < clientesDisp.length && faltan > 0; i++) {
            const c = clientesDisp[i];
            const quedanCli = clientesDisp.length - i;
            const cant = (i === clientesDisp.length - 1) ? faltan : Math.max(1, Math.round(faltan / quedanCli));
            const cantFinal = Math.min(faltan, cant);
            const ordOut = await PoolSvc.crearReservaOrden(pool, {
                campanaSlugOrId: camp.id,
                tipoComprador: 'CLIENTE_B2B',
                bunkerClienteId: c.id,
                domicilioId: c.dom_id || null,
                compradorRazonSocial: c.razon_social || c.cliente_nombre,
                compradorNombreFantasia: c.cliente_nombre,
                compradorCuit: c.cuit_cuil,
                compradorCondicionIva: c.condicion_iva || 'Responsable Inscripto',
                contactoNombre: c.cliente_nombre,
                contactoWhatsapp: '2216615746',
                entregaDireccion: c.direccion || 'La Plata',
                entregaLocalidad: c.localidad || 'La Plata',
                cantidadCajas: cantFinal,
                modalidadPago: 'RESERVA_CON_SENA'
            });
            ordenesCreadas.push(ordOut.orden);
            faltan -= cantFinal;
        }

        // Activar ventana de señas (si Ola 1 no la auto-activó al completar cupo) y preauditar señas
        let ventanaActivada = false;
        let hitosPreauditados = 0;
        const postC = (await pool.query(`SELECT * FROM public.pool_campanas WHERE id = $1`, [camp.id])).rows[0];
        if (postC.estado === 'CUPO_CONFIRMADO_INTEGRANDO_SENAS') {
            ventanaActivada = true;
        } else if (['PUBLICADA','PUBLICADA_PREVENTA','CUPO_ALCANZADO_ABIERTA'].includes(postC.estado) && Number(postC.cajas_reservadas_activas || 0) >= cupoObjetivo) {
            await PoolOla1.activarVentanaSenasConAbsorcionLamda(pool, camp.id, {
                absorberCajasFaltantes: true,
                nota: 'Activación automática Kit Demo Lab'
            }, getActorUsuario(req));
            ventanaActivada = true;
        }
        if (ventanaActivada) {
            const hRes = await pool.query(`SELECT id FROM public.pool_orden_pagos WHERE campana_id = $1 AND tipo_hito = 'SENA' AND estado IN ('EXIGIBLE','COMPROBANTE_SUBIDO')`, [camp.id]);
            for (const h of hRes.rows) {
                await pool.query(
                    `UPDATE public.pool_orden_pagos SET estado = 'PREAUDITADO_LAMDA', preauditado_lamda = TRUE, preauditado_lamda_at = NOW(), updated_at = NOW() WHERE id = $1`,
                    [h.id]
                );
                hitosPreauditados++;
            }
        }

        return res.status(201).json({
            success: true,
            data: {
                campana_id: camp.id,
                ordenes_creadas: ordenesCreadas.length,
                ventana_senas_activada: ventanaActivada,
                hitos_preauditados: hitosPreauditados
            }
        });
    } catch (err) {
        return handleError(res, err, 'POOL-SIMULAR-DEMO-LAB');
    }
};

exports.descargarExtractoMuestraLab = async (req, res) => {
    try {
        if (!esModoLaboratorioPool()) {
            return res.status(403).json({ success: false, error: 'El extracto bancario de muestra solo está disponible en Modo Laboratorio.' });
        }
        const dbCheck = await pool.query(`SELECT current_database() AS db`);
        if (String(dbCheck.rows[0]?.db || '').trim().toLowerCase() !== 'etiquetas_pruebas') {
            return res.status(403).json({ success: false, error: 'Bloqueado: solo permitido sobre la base etiquetas_pruebas.' });
        }

        const campId = Number(req.params.id);
        const cRes = await pool.query(`SELECT id, codigo FROM public.pool_campanas WHERE id = $1 LIMIT 1`, [campId]);
        if (cRes.rowCount === 0) return res.status(404).json({ success: false, error: 'Campaña no encontrada.' });
        const camp = cRes.rows[0];

        const hRes = await pool.query(
            `SELECT hp.id, hp.tipo_hito, hp.monto_final, hp.estado,
                    o.codigo_orden, o.comprador_cuit, o.comprador_razon_social
             FROM public.pool_orden_pagos hp
             JOIN public.pool_ordenes o ON o.id = hp.orden_id
             WHERE hp.campana_id = $1
               AND hp.tipo_hito IN ('SENA', 'SALDO')
               AND hp.estado NOT IN ('ACREDITADO', 'CTA_CTE_AUTORIZADA')
               AND o.estado NOT IN ('CANCELADA_POR_CLIENTE','CANCELADA_POOL_NO_COMPLETADO','CANCELADA_FALTA_DE_PAGO')
             ORDER BY hp.id ASC`,
            [camp.id]
        );
        if (hRes.rowCount === 0) {
            return res.status(409).json({
                success: false,
                error: 'No hay hitos de seña o saldo pendientes en este lote. Primero cargá las reservas demo.'
            });
        }

        const XLSX = require('xlsx');
        const hoyFmt = new Date().toLocaleDateString('es-AR');
        const rows = hRes.rows.map(h => ({
            Fecha: hoyFmt,
            Concepto: `TRANSF COELSA CUIT ${String(h.comprador_cuit || '').replace(/\D+/g, '')} ${h.codigo_orden}`,
            Debito: 0,
            Credito: Number(h.monto_final || 0)
        }));
        const wb = XLSX.utils.book_new();
        const ws = XLSX.utils.json_to_sheet(rows);
        ws['!cols'] = [{ wch: 14 }, { wch: 46 }, { wch: 12 }, { wch: 16 }];
        XLSX.utils.book_append_sheet(wb, ws, 'Movimientos');
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="Extracto_Muestra_${camp.codigo}.xlsx"`);
        return res.send(buf);
    } catch (err) {
        return handleError(res, err, 'POOL-EXTRACTO-MUESTRA-LAB');
    }
};
