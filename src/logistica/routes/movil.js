/**
 * Rutas Móvil
 * Endpoints para la app móvil de choferes
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();

// Importar modelos y controladores del escritorio (Dashboard Gerencial)
const { obtenerPresupuestosDisponibles } = require('../models/presupuestosModel.js');
const { crearRuta, asignarPresupuestos, eliminarRuta } = require('../controllers/rutasController.js');
const { obtenerClienteUnificado, resolverDestinatariosAlertaEntrega } = require('../services/clienteResolver.js');
const {
    obtenerDestinatariosInicioRuta,
    obtenerDestinatariosYResumenInicioRuta,
    persistirVentanasInicioRuta,
    despacharNotificacionesInicioRuta
} = require('../services/notificacionInicioRutaService.js');
const {
    guardarFotoEntregaNodo,
    eliminarFotoEntregaNodoPorUrl
} = require('../services/entregaFotoStorageService.js');
const PagosEfectivoService = require('../services/pagosEfectivoService.js');
const { emitirCookieSesionCloud } = require('../../shared/lamdaCloudAuthGuard');
const { extraerChoferIdDeRequest } = require('../middleware/auth.js');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const {
    esIdNodoLocal,
    parsearIdNodoLocal,
    obtenerNodosLocalesPorRuta,
    obtenerDetallesItemsNodoLocal,
    marcarNodosLocalesEnCamino,
    revertirNodosLocalesAAsignado,
    liberarNodosLocalesNoEntregadosDeRuta,
    confirmarEntregaNodoLocal,
    registrarIncidenciaAusenteNodoLocal,
    actualizarUbicacionNodoLocal,
    construirMensajeEntregaNodoLocal,
    despacharWhatsAppMarcaBlancaNodoLocal
} = require('../services/nodosLocalesHelper');
const {
    esIdPoolOrden,
    parsearIdPoolOrden,
    obtenerPoolOrdenesPorRuta,
    obtenerDetallesItemsPoolOrden,
    marcarPoolOrdenesEnCamino,
    revertirPoolOrdenesAAsignado,
    liberarPoolOrdenesNoEntregadasDeRuta,
    confirmarEntregaPoolOrden,
    registrarIncidenciaAusentePoolOrden
} = require('../services/poolEntregasHelper');
const { guardarArchivoPool } = require('../services/poolMediaStorageService');
const {
    geocodificarDireccionArgentina
} = require('../services/geocoderArService');
const {
    validarDatosEtiqueta,
    vincularContactoRetiroEnClienteBunker
} = require('../services/retirosCheckinService');
const { eliminarEvidenciasDeOrden } = require('../services/retirosEvidenciasService');
const { marcarRetiroCanceladoEnSupabaseB2B } = require('../../actualizaPrecios/syncB2BRetiros');
const {
    filtrarDomiciliosAlternativosReales,
    sincronizarParadasFisicasEnRuta
} = require('../services/paradasFisicasHelper');
const {
    enviarAvisoWhatsAppRetiroTratamiento,
    enviarAvisoWhatsAppOrdenRetiroComercial
} = require('../services/retirosNotificacionService');
const {
    construirUrlPublicaSobre,
    obtenerSobresPendientesCliente,
    acoplarSobresPreparadosARutasActivas,
    listarSobresDisponiblesParaLevantarEnRuta,
    vincularYRetirarSobreEnRuta
} = require('../services/sobresRutaHelper');

/**
 * Helper: envía un aviso corto por WhatsApp al cliente confirmando que su sobre fue retirado por el chofer.
 * Solo menciona el número de sobre (#SOB-XXXX), nunca el importe.
 */
async function enviarAvisoWhatsAppSobreRetirado(dbPool, sobre) {
    try {
        if (!sobre || !sobre.codigo_sobre) {
            return { enviado: false, destinatarios: [], errores: ['Sobre inválido'] };
        }

        const contactInfo = await obtenerClienteUnificado(dbPool, sobre.cliente_id);
        const destinatariosObjetos = contactInfo ? resolverDestinatariosAlertaEntrega(contactInfo) : [];
        let whatsappDestinatarios = destinatariosObjetos.map(d => d.numero).filter(Boolean);

        if (whatsappDestinatarios.length === 0 && sobre.colaborador_telefono) {
            const digits = String(sobre.colaborador_telefono).replace(/\D/g, '');
            if (digits.length >= 8) {
                whatsappDestinatarios.push(digits);
            }
        }

        if (whatsappDestinatarios.length === 0) {
            return { enviado: false, destinatarios: [], errores: ['El cliente no tiene número de WhatsApp configurado'] };
        }

        const mensajeTexto = whatsappMensajesService.construirMensajeSobreRetirado({
            codigoSobre: sobre.codigo_sobre
        });

        const facturacionUrl = process.env.FACTURACION_API_URL || 'http://localhost:3004';
        let enviados = 0;
        const errores = [];

        for (const whatsappDestino of whatsappDestinatarios) {
            try {
                const resMsg = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-mensaje`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destinatarios: whatsappDestino,
                        mensajeTexto
                    })
                });
                const dataMsg = await resMsg.json().catch(() => ({}));
                if (resMsg.ok && dataMsg.success) {
                    enviados++;
                    console.log(`[MOVIL-SOBRE-WA] ✅ Aviso de sobre retirado #${sobre.codigo_sobre} enviado a ${whatsappDestino}`);
                } else {
                    errores.push(dataMsg.error || dataMsg.message || `Error HTTP ${resMsg.status}`);
                }
            } catch (errWa) {
                errores.push(errWa.message);
            }
        }

        return {
            enviado: enviados > 0,
            enviados,
            destinatarios: whatsappDestinatarios,
            errores
        };
    } catch (err) {
        console.error('[MOVIL-SOBRE-WA] ❌ Error enviando aviso de sobre retirado:', err.message);
        return { enviado: false, destinatarios: [], errores: [err.message] };
    }
}

console.log('🔍 [MOVIL] Configurando rutas del módulo móvil...');

// 🛠️ MODO LABORATORIO: Auto-inyección de token de Administrador (Martin Ignacio Serrano, id: 2) si no viene en headers
router.use((req, res, next) => {
    const isLab = String(process.env.MODO_LABORATORIO).toLowerCase() === 'true' || process.env.DB_NAME === 'etiquetas_pruebas';
    if (isLab && (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer '))) {
        req.headers.authorization = 'Bearer ' + Buffer.from(`2:${Date.now()}`).toString('base64');
    }
    next();
});

/**
 * @route GET /api/logistica/public-qr-resolve/:token
 * @desc Resolver cualquier token de QR (UUID, token corto msf... o ID local entero) a su UUID de Supabase B2B.
 * @access Público (Sin autenticación para lectura de QR B2B)
 */
async function resolverQrPublicoHandler(req, res) {
    try {
        const token = String(req.params.token || '').trim();
        if (!token) {
            return res.status(400).json({ success: false, error: 'Token no especificado' });
        }

        // Si ya es un UUID válido de 36 caracteres, devolverlo directamente
        const esUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token);
        if (esUUID) {
            return res.json({ success: true, supabase_pedido_id: token });
        }

        const pool = req.db || (req.app && req.app.get && req.app.get('db'));
        if (!pool) {
            return res.status(500).json({ success: false, error: 'Base de datos no disponible' });
        }

        const queryFind = `
            SELECT m.supabase_pedido_id 
            FROM public.presupuestos p
            LEFT JOIN public.b2b_pedidos_mapeo m ON m.local_presupuesto_id = p.id
            WHERE p.id_presupuesto_ext = $1 
               OR (CASE WHEN $1 ~ '^[0-9]+$' THEN p.id = $1::integer ELSE false END)
            LIMIT 1
        `;
        const resFind = await pool.query(queryFind, [token]);

        if (resFind.rowCount > 0 && resFind.rows[0].supabase_pedido_id) {
            return res.json({
                success: true,
                supabase_pedido_id: resFind.rows[0].supabase_pedido_id
            });
        }

        return res.status(404).json({ success: false, error: 'Mapeo no encontrado' });
    } catch (err) {
        console.error('❌ Error en public-qr-resolve:', err.message);
        return res.status(500).json({ success: false, error: err.message });
    }
}
router.get('/public-qr-resolve/:token', resolverQrPublicoHandler);
router.resolverQrPublicoHandler = resolverQrPublicoHandler;

/**
 * @route POST /api/logistica/movil/login
 * @desc Login de chofer con validación de texto plano
 * @access Público
 * 
 * ESTRUCTURA DE BD:
 * - Tabla: public.usuarios
 * - Campo usuario: varchar (NO es email)
 * - Campo contraseña: text (TEXTO PLANO, sin encriptar)
 * - Campo activo: boolean
 */
router.post('/login', async (req, res) => {
    // ============================================
    // PASO 1: VALIDACIÓN DE ENTRADA
    // ============================================
    console.log('\n[LOGIN] ========================================');
    console.log('[LOGIN] Nueva solicitud de login recibida');
    console.log('[LOGIN] Timestamp:', new Date().toISOString());

    try {
        // Extraer credenciales del body
        const rawUsuario = req.body?.usuario;
        const rawPassword = req.body?.password ?? req.body?.contraseña;
        const usuario = typeof rawUsuario === 'string' ? rawUsuario.trim() : '';
        const password = typeof rawPassword === 'string' ? rawPassword : '';
        const isLab = String(process.env.MODO_LABORATORIO).toLowerCase() === 'true' || process.env.DB_NAME === 'etiquetas_pruebas';
        if (isLab && (!usuario || !password)) {
            const tokenLab = Buffer.from(`2:${Date.now()}`).toString('base64');
            return res.status(200).json({
                success: true,
                message: 'Auto-login en Modo Laboratorio',
                data: {
                    id: 2,
                    usuario: 'Tincho',
                    nombre_completo: 'Martin Ignacio Serrano',
                    rol_id: 1,
                    token: tokenLab
                }
            });
        }

        console.log('[LOGIN] Usuario recibido:', usuario || '(vacío)');
        console.log('[LOGIN] Password recibido:', password ? '***' : '(vacío)');

        // Validar que existan ambos campos
        if (!usuario || !password) {
            console.log('[LOGIN] ❌ ERROR: Credenciales incompletas');
            console.log('[LOGIN] ========================================\n');
            return res.status(400).json({
                success: false,
                error: 'Usuario y contraseña son requeridos'
            });
        }

        // ============================================
        // PASO 2: VERIFICAR CONEXIÓN A BD
        // ============================================
        console.log('[LOGIN] Verificando conexión a base de datos...');

        if (!req.db) {
            console.error('[LOGIN] ❌ ERROR CRÍTICO: req.db no está disponible');
            console.error('[LOGIN] El middleware de BD no está funcionando');
            console.log('[LOGIN] ========================================\n');
            return res.status(500).json({
                success: false,
                error: 'Error de configuración del servidor'
            });
        }

        console.log('[LOGIN] ✅ Conexión a BD disponible');

        // ============================================
        // PASO 3: BUSCAR USUARIO EN BD
        // ============================================
        console.log(`[LOGIN] Buscando usuario: "${usuario}"`);

        const query = `
            SELECT 
                id,
                nombre_completo,
                usuario,
                contraseña,
                activo,
                rol_id
            FROM public.usuarios
            WHERE LOWER(TRIM(usuario)) = LOWER(TRIM($1)) AND activo = true
        `;

        console.log('[LOGIN] Ejecutando query SQL...');
        const result = await req.db.query(query, [usuario]);
        console.log('[LOGIN] Query ejecutado. Resultados:', result.rows.length);

        // Usuario no encontrado
        if (result.rows.length === 0) {
            console.log('[LOGIN] ⚠️ Usuario no encontrado o inactivo');
            console.log('[LOGIN] ========================================\n');
            return res.status(401).json({
                success: false,
                error: 'Credenciales inválidas'
            });
        }

        // ============================================
        // PASO 4: EXTRAER DATOS DEL USUARIO
        // ============================================
        const user = result.rows[0];

        console.log('[LOGIN] ✅ Usuario encontrado en BD');
        console.log('[LOGIN] ID:', user.id);
        console.log('[LOGIN] Nombre:', user.nombre_completo);
        console.log('[LOGIN] Rol ID:', user.rol_id);
        console.log('[LOGIN] Activo:', user.activo);

        // ============================================
        // PASO 5: VALIDAR CONTRASEÑA (TEXTO PLANO)
        // ============================================
        console.log('[LOGIN] Verificando contraseña...');

        // CRÍTICO: Usar corchetes para acceder al campo con ñ
        const dbPassword = user['contraseña'];

        // Verificar que se pudo leer la contraseña
        if (dbPassword === undefined || dbPassword === null) {
            console.error('[LOGIN] ❌ ERROR: No se pudo leer el campo contraseña');
            console.error('[LOGIN] Claves disponibles en objeto user:', Object.keys(user));
            console.log('[LOGIN] ========================================\n');
            return res.status(500).json({
                success: false,
                error: 'Error al procesar credenciales'
            });
        }

        console.log('[LOGIN] Contraseña leída correctamente de BD');
        console.log('[LOGIN] Longitud password BD:', dbPassword.length);
        console.log('[LOGIN] Longitud password recibido:', password.length);

        // Comparación directa (texto plano, sin bcrypt) con tolerancia a espacios finales de teclado móvil
        if (dbPassword !== password && dbPassword !== password.trim()) {
            console.log('[LOGIN] ❌ Contraseña incorrecta');
            console.log('[LOGIN] ========================================\n');
            return res.status(401).json({
                success: false,
                error: 'Credenciales inválidas'
            });
        }

        // ============================================
        // PASO 6: GENERAR TOKEN Y RESPONDER
        // ============================================
        console.log('[LOGIN] ✅ Contraseña correcta');
        console.log('[LOGIN] Generando token de sesión...');

        // Token simple: base64(id:timestamp)
        const token = Buffer.from(`${user.id}:${Date.now()}`).toString('base64');
        try {
            emitirCookieSesionCloud(res, {
                id: user.id,
                usuario: user.usuario,
                nombre_completo: user.nombre_completo,
                rol_id: user.rol_id
            });
        } catch (_) {}

        console.log('[LOGIN] ✅ Token generado exitosamente');
        console.log('[LOGIN] ✅ ACCESO CONCEDIDO');
        console.log('[LOGIN] Usuario:', user.nombre_completo);
        console.log('[LOGIN] ========================================\n');

        // Respuesta exitosa
        return res.status(200).json({
            success: true,
            message: 'Login exitoso',
            data: {
                id: user.id,
                usuario: user.usuario,
                nombre_completo: user.nombre_completo,
                rol_id: user.rol_id,
                token: token
            }
        });

    } catch (error) {
        // ============================================
        // MANEJO DE ERRORES
        // ============================================
        console.error('\n[LOGIN] ========================================');
        console.error('[LOGIN] ❌ ERROR CRÍTICO EN LOGIN');
        console.error('[LOGIN] ========================================');
        console.error('[LOGIN] Tipo:', error.name);
        console.error('[LOGIN] Mensaje:', error.message);
        console.error('[LOGIN] Stack trace:');
        console.error(error.stack);
        console.error('[LOGIN] ========================================\n');

        return res.status(500).json({
            success: false,
            error: 'Error al procesar login',
            message: error.message,
            timestamp: new Date().toISOString()
        });
    }
});

/**
 * @route GET /api/logistica/movil/mis-rutas
 * @desc Obtener listado compacto de TODAS las rutas no finalizadas del chofer.
 *       Devuelve metadata para el selector de rutas (Context Switcher).
 *       No incluye entregas, solo id, nombre, estado y count de entregas.
 * @access Privado (requiere token)
 */
router.get('/mis-rutas', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta GET /mis-rutas - Listando rutas del chofer');
    try {
        const choferId = extraerChoferIdDeRequest(req);
        if (!choferId) {
            return res.status(401).json({ success: false, error: req.headers.authorization ? 'Token inválido' : 'Token no proporcionado' });
        }

        // Obtener todas las rutas activas (ARMANDO o EN_CAMINO) del chofer con conteo de entregas
        const query = `
            SELECT 
                r.id,
                r.nombre_ruta,
                r.fecha_salida,
                r.estado,
                (SELECT COUNT(*) FROM presupuestos p WHERE p.id_ruta = r.id) +
                (SELECT COUNT(*) FROM ordenes_tratamiento t WHERE t.id_ruta = r.id) +
                (SELECT COUNT(*) FROM public.factura_pagos_efectivo s WHERE s.id_ruta = r.id) +
                (SELECT COUNT(*) FROM public.bunker_prospectos pr WHERE pr.id_ruta = r.id AND pr.activo = true) +
                (SELECT COUNT(*) FROM public.nodos_pedidos_vecinos nl WHERE nl.id_ruta_lamda = r.id AND COALESCE(nl.es_simulacion, false) = false AND COALESCE(nl.estado_operativo, '') <> 'ANULADO') as total_entregas,
                r.ruta_maestra_id,
                r.fecha_operativa
            FROM rutas r
            WHERE r.id_chofer = $1 
              AND r.estado IN ('ARMANDO', 'EN_CAMINO')
            ORDER BY 
                CASE 
                    WHEN r.estado = 'EN_CAMINO' THEN 1
                    WHEN r.estado = 'ARMANDO' THEN 2
                END ASC,
                r.id DESC
        `;
        const result = await req.db.query(query, [choferId]);
        console.log(`[MOVIL] ✅ ${result.rows.length} rutas encontradas para chofer ${choferId}`);

        res.json({
            success: true,
            data: result.rows.map(r => ({
                id: r.id,
                nombre_ruta: r.nombre_ruta,
                fecha_salida: r.fecha_salida,
                estado: r.estado,
                total_entregas: parseInt(r.total_entregas) || 0,
                ruta_maestra_id: r.ruta_maestra_id || null,
                fecha_operativa: r.fecha_operativa || null
            }))
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al listar rutas:', error);
        res.status(500).json({ success: false, error: 'Error al listar rutas', message: error.message });
    }
});

/**
 * @route GET /api/logistica/movil/ruta-activa
 * @desc Obtener ruta activa del chofer autenticado.
 *       Acepta query param ?id=X para cargar una ruta específica (multigestión).
 *       Si no se envía ?id, devuelve la ruta de mayor prioridad (EN_CAMINO > ARMANDO).
 * @access Privado (requiere token)
 */
router.get('/ruta-activa', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta GET /ruta-activa - Obteniendo ruta del chofer');

    try {
        const choferId = extraerChoferIdDeRequest(req);
        if (!choferId) {
            return res.status(401).json({
                success: false,
                error: req.headers.authorization ? 'Token inválido' : 'Token no proporcionado'
            });
        }

        // Soporte multigestión: si se envía ?id=X, cargar esa ruta específica
        const rutaIdSolicitada = req.query.id ? parseInt(req.query.id) : null;
        console.log('[MOVIL] Buscando ruta para chofer ID:', choferId, rutaIdSolicitada ? `(ruta específica: ${rutaIdSolicitada})` : '(auto-prioridad)');

        // Buscar ruta activa del chofer
        // Si se envió ?id, filtrar por ese ID específico
        // Si no, priorizar EN_CAMINO > ARMANDO, más reciente primero
        let queryRuta;
        let queryParams;

        if (rutaIdSolicitada) {
            // Modo multigestión: cargar ruta específica (verificando que pertenezca al chofer)
            queryRuta = `
                SELECT 
                    r.id,
                    r.nombre_ruta,
                    r.fecha_salida,
                    r.estado,
                    r.id_vehiculo,
                    r.en_pausa,
                    r.inicio_ultima_pausa,
                    r.tiempo_pausado_minutos,
                    u.nombre_completo as chofer_nombre
                FROM rutas r
                INNER JOIN usuarios u ON r.id_chofer = u.id
                WHERE r.id = $1 
                  AND r.id_chofer = $2
                  AND r.estado IN ('ARMANDO', 'EN_CAMINO')
                LIMIT 1
            `;
            queryParams = [rutaIdSolicitada, choferId];
        } else {
            // Modo legacy: auto-seleccionar por prioridad
            queryRuta = `
                SELECT 
                    r.id,
                    r.nombre_ruta,
                    r.fecha_salida,
                    r.estado,
                    r.id_vehiculo,
                    r.en_pausa,
                    r.inicio_ultima_pausa,
                    r.tiempo_pausado_minutos,
                    u.nombre_completo as chofer_nombre
                FROM rutas r
                INNER JOIN usuarios u ON r.id_chofer = u.id
                WHERE r.id_chofer = $1 
                  AND r.estado IN ('ARMANDO', 'EN_CAMINO')
                ORDER BY 
                    CASE 
                        WHEN r.estado = 'EN_CAMINO' THEN 1
                        WHEN r.estado = 'ARMANDO' THEN 2
                    END ASC,
                    r.id DESC
                LIMIT 1
            `;
            queryParams = [choferId];
        }

        const resultRuta = await req.db.query(queryRuta, queryParams);

        if (resultRuta.rows.length === 0) {
            console.log('[MOVIL] ⚠️ No hay ruta activa para chofer:', choferId);
            return res.json({
                success: true,
                data: null,
                message: 'No hay ruta activa'
            });
        }

        const ruta = resultRuta.rows[0];

        console.log('[MOVIL] ✅ Ruta encontrada:', ruta.nombre_ruta);
        console.log('[MOVIL] Estado:', ruta.estado);
        console.log('[MOVIL] ID de ruta:', ruta.id);

        // Obtener entregas de la ruta ordenadas
        // IMPORTANTE: JOIN CORREGIDO
        // presupuestos.id_cliente (TEXT) -> clientes.cliente_id (INTEGER)
        // NO usar clientes.id (es PK autoincremental, no el ID del cliente)
        const queryEntregas = `
            SELECT 
                p.id as id_presupuesto,
                p.id_presupuesto_ext,
                p.tipo_comprobante,
                (p.tipo_comprobante = 'Orden de Retiro' OR p.estado = 'Orden de Retiro') as es_orden_retiro,
                p.estado,
                p.orden_entrega,
                p.estado_logistico,
                p.nota,
                p.descuento,
                p.comprobante_lomasoft,
                p.id_factura_lomasoft,
                p.ventana_estimada_desde,
                p.ventana_estimada_hasta,
                p.ventana_estimada_label,
                ee.entregado_a_tercero as ee_entregado_a_tercero,
                ee.receptor_nombre as ee_receptor_nombre,
                ee.receptor_vinculo as ee_receptor_vinculo,
                ee.tercero_referencia_lugar as ee_tercero_referencia_lugar,
                ee.tercero_telefono as ee_tercero_telefono,
                ee.foto_conformidad_url as ee_foto_conformidad_url,
                c.cliente_id as cliente_id,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Sin nombre') as cliente_nombre,
                c.telefono as cliente_telefono,
                cd.id as domicilio_id,
                cd.alias as domicilio_alias,
                cd.direccion as domicilio_direccion,
                cd.localidad as domicilio_localidad,
                cd.provincia as domicilio_provincia,
                cd.telefono_contacto as domicilio_telefono,
                cd.instrucciones_entrega as domicilio_instrucciones,
                cd.latitud,
                cd.longitud,
                (SELECT json_agg(json_build_object('id', d.id, 'alias', d.alias, 'direccion', d.direccion, 'localidad', d.localidad, 'latitud', d.latitud, 'longitud', d.longitud) ORDER BY d.es_predeterminado DESC, d.id ASC) 
                 FROM clientes_domicilios d
                 WHERE d.activo = true
                   AND (
                       (bc.id IS NOT NULL AND d.bunker_cliente_id = bc.id)
                       OR (d.bunker_cliente_id IS NULL AND (d.id_cliente = c.id OR d.id_cliente::text = c.cliente_id::text))
                   )) as domicilios_alternativos,
                COALESCE(
                    (SELECT ROUND(SUM(pd.cantidad * COALESCE(pd.precio1, 0)) * (1 - (CASE WHEN COALESCE(p.descuento, 0) > 1 THEN p.descuento / 100.0 ELSE COALESCE(p.descuento, 0) END)), 2)
                     FROM presupuestos_detalles pd
                     WHERE pd.id_presupuesto = p.id),
                    0
                ) as total,
                (SELECT f.estado FROM public.factura_facturas f WHERE f.presupuesto_id = p.id ORDER BY f.id DESC LIMIT 1) as factura_estado,
                EXISTS(SELECT 1 FROM public.factura_facturas f WHERE f.presupuesto_id = p.id AND f.estado IN ('APROBADA', 'APROBADA_LOCAL')) as esta_facturado,
                (SELECT m.supabase_pedido_id::text FROM public.b2b_pedidos_mapeo m WHERE m.local_presupuesto_id = p.id LIMIT 1) as supabase_pedido_id
            FROM presupuestos p
            INNER JOIN clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text
            LEFT JOIN public.bunker_clientes bc ON (
                (bc.lomas_soft_id IS NOT NULL AND ltrim(bc.lomas_soft_id, '0') = c.cliente_id::text)
                OR bc.codigo_bunker_cliente = p.id_cliente
            )
            LEFT JOIN clientes_domicilios cd ON p.id_domicilio_entrega = cd.id
            LEFT JOIN LATERAL (
                SELECT entregado_a_tercero, receptor_nombre, receptor_vinculo,
                       tercero_referencia_lugar, tercero_telefono, foto_conformidad_url
                FROM public.entregas_eventos
                WHERE id_presupuesto = p.id
                ORDER BY fecha_entrega DESC NULLS LAST, id DESC
                LIMIT 1
            ) ee ON TRUE
            WHERE p.id_ruta = $1
              AND p.activo = true
              AND COALESCE(p.estado, '') NOT IN ('Anulado', 'Anulado por el Cliente', 'ANULADO')
            ORDER BY COALESCE(p.orden_entrega, 999) ASC
        `;

        console.log('[MOVIL] Buscando entregas para ruta ID:', ruta.id);
        const resultEntregas = await req.db.query(queryEntregas, [ruta.id]);
        console.log('[MOVIL] ✅ Entregas encontradas:', resultEntregas.rows.length);

        // Formatear entregas
        const entregas = resultEntregas.rows.map(e => ({
            id_presupuesto: e.id_presupuesto,
            id_presupuesto_ext: e.id_presupuesto_ext,
            supabase_pedido_id: e.supabase_pedido_id || null,
            orden_entrega: e.orden_entrega,
            tipo_comprobante: e.tipo_comprobante || null,
            es_orden_retiro: Boolean(e.es_orden_retiro || e.tipo_comprobante === 'Orden de Retiro' || e.estado === 'Orden de Retiro'),
            estado: e.estado,
            estado_logistico: e.estado_logistico,
            comprobante_lomasoft: e.comprobante_lomasoft,
            id_factura_lomasoft: e.id_factura_lomasoft,
            ventana_estimada_desde: e.ventana_estimada_desde || null,
            ventana_estimada_hasta: e.ventana_estimada_hasta || null,
            ventana_estimada_label: e.ventana_estimada_label || null,
            entregado_a_tercero: e.ee_entregado_a_tercero === true,
            entrega_tercero: (e.ee_entregado_a_tercero === true) ? {
                nombre: e.ee_receptor_nombre || null,
                receptor_nombre: e.ee_receptor_nombre || null,
                vinculo: e.ee_receptor_vinculo || null,
                lugar_referencia: e.ee_tercero_referencia_lugar || null,
                referencia_lugar: e.ee_tercero_referencia_lugar || null,
                telefono: e.ee_tercero_telefono || null
            } : null,
            foto_conformidad_url: e.ee_foto_conformidad_url || null,
            total: e.total,
            factura_estado: e.factura_estado,
            esta_facturado: e.esta_facturado,
            cliente: {
                id: e.cliente_id,
                nombre: e.cliente_nombre,
                telefono: e.cliente_telefono
            },
            domicilio: {
                id: e.domicilio_id,
                alias: e.domicilio_alias,
                direccion: e.domicilio_direccion,
                localidad: e.domicilio_localidad,
                provincia: e.domicilio_provincia,
                telefono_contacto: e.domicilio_telefono,
                instrucciones_entrega: e.domicilio_instrucciones,
                latitud: e.latitud,
                longitud: e.longitud
            },
            domicilios_alternativos: filtrarDomiciliosAlternativosReales(
                {
                    id: e.domicilio_id,
                    alias: e.domicilio_alias,
                    direccion: e.domicilio_direccion,
                    localidad: e.domicilio_localidad,
                    latitud: e.latitud,
                    longitud: e.longitud
                },
                e.domicilios_alternativos
            )
        }));

        console.log(`[MOVIL] ✅ Ruta activa encontrada: ${ruta.nombre_ruta} con ${entregas.length} entregas comerciales`);

        // INYECCIÓN DE RETIROS DE MANTENIMIENTO (FASE 3)
        const queryRetiros = `
            SELECT 
                o.id as id_orden,
                o.orden_entrega,
                o.estado_logistico,
                o.estado_tratamiento,
                o.codigo_qr_hash,
                o.fecha_creacion,
                o.responsable_nombre,
                o.responsable_apellido,
                o.responsable_cargo,
                o.responsable_celular,
                o.ultimo_envio_checkin_at,
                o.motivo_no_entrega,
                c.cliente_id,
                COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), c.otros, 'Sin nombre') as cliente_nombre,
                COALESCE(c.telefono, c.celular) as cliente_telefono,
                cd.id as domicilio_id,
                cd.alias as domicilio_alias,
                COALESCE(cd.direccion, 'Retiro en Cliente') as domicilio_direccion,
                COALESCE(cd.localidad, c.localidad) as domicilio_localidad,
                cd.latitud as domicilio_latitud,
                cd.longitud as domicilio_longitud,
                (SELECT json_agg(json_build_object('id', d.id, 'alias', d.alias, 'direccion', d.direccion, 'localidad', d.localidad, 'latitud', d.latitud, 'longitud', d.longitud) ORDER BY d.es_predeterminado DESC, d.id ASC)
                 FROM clientes_domicilios d
                 WHERE d.activo = true
                   AND (
                       (bc.id IS NOT NULL AND d.bunker_cliente_id = bc.id)
                       OR (d.bunker_cliente_id IS NULL AND (d.id_cliente = c.id OR d.id_cliente = o.id_cliente))
                   )) as domicilios_alternativos,
                (SELECT json_agg(json_build_object(
                    'articulo_numero', d.articulo_numero,
                    'descripcion_externa', d.descripcion_externa,
                    'kilos', d.kilos,
                    'bultos', d.bultos,
                    'tipo_bulto', COALESCE(d.tipo_bulto, 'Bolsa'),
                    'motivo', d.motivo,
                    'codigo_articulo_informado', d.codigo_articulo_informado,
                    'numero_lote_informado', d.numero_lote_informado,
                    'sin_datos_etiqueta', COALESCE(d.sin_datos_etiqueta, false),
                    'motivo_sin_etiqueta', d.motivo_sin_etiqueta
                )) FROM ordenes_tratamiento_detalles d WHERE d.id_orden_tratamiento = o.id) as detalles
            FROM ordenes_tratamiento o
            LEFT JOIN clientes c ON o.id_cliente = c.cliente_id
            LEFT JOIN public.bunker_clientes bc ON (
                (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
                OR bc.lomas_soft_id = o.id_cliente::text
            )
            LEFT JOIN clientes_domicilios cd ON cd.id = COALESCE(
                o.id_domicilio_entrega,
                (
                    SELECT cd_sub.id 
                    FROM clientes_domicilios cd_sub
                    WHERE (
                        (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id)
                        OR (
                            cd_sub.bunker_cliente_id IS NULL
                            AND (
                                cd_sub.id_cliente = bc.id
                                OR cd_sub.id_cliente = c.id
                                OR cd_sub.id_cliente = o.id_cliente
                                OR cd_sub.id_cliente::text = bc.lomas_soft_id
                            )
                        )
                    ) AND cd_sub.activo = true
                    ORDER BY (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id) DESC, cd_sub.es_predeterminado DESC, cd_sub.id ASC
                    LIMIT 1
                )
            )
            WHERE o.id_ruta = $1
            AND o.estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION', 'EN_CAMINO', 'PENDIENTE_DEVOLUCION_CLIENTE')
            ORDER BY COALESCE(o.orden_entrega, 999) ASC, o.id ASC
        `;
        const resultRetiros = await req.db.query(queryRetiros, [ruta.id]);
        
        const retirosMantenimiento = resultRetiros.rows.map(r => {
            const domObj = {
                id: r.domicilio_id,
                alias: r.domicilio_alias || null,
                direccion: r.domicilio_direccion,
                localidad: r.domicilio_localidad,
                latitud: r.domicilio_latitud,
                longitud: r.domicilio_longitud
            };
            return {
                id_orden: r.id_orden,
                es_retiro_tratamiento: true,
                orden_entrega: r.orden_entrega,
                estado_logistico: r.estado_logistico,
                estado_tratamiento: r.estado_tratamiento,
                motivo_no_entrega: r.motivo_no_entrega || null,
                hash: r.codigo_qr_hash,
                fecha_creacion: r.fecha_creacion,
                responsable_nombre: r.responsable_nombre || null,
                responsable_apellido: r.responsable_apellido || null,
                responsable_cargo: r.responsable_cargo || null,
                responsable_celular: r.responsable_celular || null,
                ultimo_envio_checkin_at: r.ultimo_envio_checkin_at || null,
                cliente: {
                    id: r.cliente_id,
                    nombre: r.cliente_nombre,
                    telefono: r.cliente_telefono
                },
                domicilio: domObj,
                domicilios_alternativos: filtrarDomiciliosAlternativosReales(domObj, r.domicilios_alternativos),
                detalles: r.detalles || []
            };
        });

        console.log(`[MOVIL] ✅ Retiros de Mantenimiento encontrados: ${retirosMantenimiento.length}`);

        // Sincronización liviana con Portal B2B + auto-acople de sobres PREPARADO (CHOFER) de clientes con parada pendiente en esta ruta
        await PagosEfectivoService.sincronizarConSupabase({ force: false, timeoutMs: 2200 }).catch(() => {});
        await acoplarSobresPreparadosARutasActivas(req.db, { idRuta: ruta.id }).catch((errAc) => {
            console.warn('[MOVIL] ⚠️ Advertencia en auto-acople de sobres en GET /ruta-activa:', errAc.message);
        });

        // INYECCIÓN DE SOBRES DE EFECTIVO ASIGNADOS A LA RUTA (FASE 4)
        const querySobres = `
            SELECT 
                s.id as id_sobre,
                s.codigo_sobre,
                s.monto_declarado,
                s.foto_frente_url,
                s.foto_dorso_url,
                s.estado,
                s.orden_entrega,
                s.observaciones_cliente,
                s.fecha_creacion,
                c.cliente_id as cliente_id,
                s.cliente_id as codigo_bunker_cliente,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, bc.cliente_nombre, bc.razon_social, s.cliente_id) as cliente_nombre,
                COALESCE(c.telefono, bc.whatsapp_facturas, s.colaborador_telefono) as cliente_telefono,
                cd.id as domicilio_id,
                cd.alias as domicilio_alias,
                COALESCE(cd.direccion, bc.domicilio_fiscal, 'Retiro de Sobre') as domicilio_direccion,
                COALESCE(cd.localidad, c.localidad) as domicilio_localidad,
                COALESCE(cd.provincia, bc.provincia, '') as domicilio_provincia,
                cd.telefono_contacto as domicilio_telefono,
                cd.instrucciones_entrega as domicilio_instrucciones,
                cd.latitud as domicilio_latitud,
                cd.longitud as domicilio_longitud
            FROM public.factura_pagos_efectivo s
            LEFT JOIN public.bunker_clientes bc
              ON UPPER(TRIM(bc.codigo_bunker_cliente)) = UPPER(TRIM(s.cliente_id))
              OR (bc.lomas_soft_id IS NOT NULL AND ltrim(TRIM(bc.lomas_soft_id), '0') = ltrim(TRIM(s.cliente_id), '0'))
            LEFT JOIN public.clientes c ON (bc.lomas_soft_id IS NOT NULL AND c.cliente_id::text = ltrim(TRIM(bc.lomas_soft_id), '0'))
                                        OR (bc.id IS NULL AND c.cliente_id::text = ltrim(TRIM(s.cliente_id), '0'))
            LEFT JOIN public.clientes_domicilios cd ON cd.id = COALESCE(
                s.id_domicilio_entrega,
                (
                    SELECT cd_sub.id 
                    FROM public.clientes_domicilios cd_sub
                    WHERE (
                        (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id)
                        OR (
                            cd_sub.bunker_cliente_id IS NULL
                            AND (
                                cd_sub.id_cliente = bc.id
                                OR cd_sub.id_cliente = c.id
                                OR cd_sub.id_cliente::text = bc.lomas_soft_id
                                OR cd_sub.id_cliente::text = c.cliente_id::text
                            )
                        )
                    ) AND cd_sub.activo = true
                    ORDER BY (bc.id IS NOT NULL AND cd_sub.bunker_cliente_id = bc.id) DESC, cd_sub.es_predeterminado DESC, cd_sub.fecha_creacion ASC, cd_sub.id ASC
                    LIMIT 1
                )
            )
            WHERE s.id_ruta = $1
            ORDER BY COALESCE(s.orden_entrega, 999) ASC, s.id ASC
        `;
        const resultSobres = await req.db.query(querySobres, [ruta.id]);

        const sobresEfectivo = resultSobres.rows.map(s => ({
            id_sobre: s.id_sobre,
            codigo_sobre: s.codigo_sobre,
            es_sobre_efectivo: true,
            orden_entrega: s.orden_entrega,
            estado: s.estado,
            estado_logistico: ['EN_TRANSITO', 'RECIBIDO_LOCAL', 'ACREDITADO'].includes(s.estado) ? 'RETIRADO' : 'ASIGNADO',
            monto_declarado: parseFloat(s.monto_declarado || 0),
            foto_frente_url: s.foto_frente_url,
            foto_dorso_url: s.foto_dorso_url,
            observaciones_cliente: s.observaciones_cliente,
            fecha_creacion: s.fecha_creacion,
            cliente: {
                id: s.cliente_id || s.codigo_bunker_cliente,
                codigo_bunker: s.codigo_bunker_cliente,
                nombre: s.cliente_nombre,
                telefono: s.cliente_telefono
            },
            domicilio: {
                id: s.domicilio_id,
                alias: s.domicilio_alias,
                direccion: s.domicilio_direccion,
                localidad: s.domicilio_localidad,
                provincia: s.domicilio_provincia,
                telefono_contacto: s.domicilio_telefono,
                instrucciones_entrega: s.domicilio_instrucciones,
                latitud: s.domicilio_latitud,
                longitud: s.domicilio_longitud
            }
        }));

        console.log(`[MOVIL] ✅ Sobres de Efectivo en ruta encontrados: ${sobresEfectivo.length}`);

        // INYECCIÓN DE VISITAS COMERCIALES DE PREVENTA ASIGNADAS A LA RUTA (FASE 5)
        const queryProspectosRuta = `
            SELECT 
                p.id as id_prospecto,
                p.codigo_prospecto,
                p.origen_contacto,
                p.cliente_activo_id,
                p.cliente_domicilio_id,
                p.nombre_fantasia,
                p.rubro,
                p.direccion,
                p.localidad,
                p.zona,
                p.latitud,
                p.longitud,
                p.contacto_nombre,
                p.contacto_rol,
                p.telefono_whatsapp,
                p.email,
                p.estado as estado_prospecto,
                p.estado_ruta,
                p.orden_entrega,
                p.notas,
                p.imagen_url,
                p.web_redes,
                p.lista_precios_sugerida_id
            FROM public.bunker_prospectos p
            WHERE p.id_ruta = $1 AND p.activo = true
            ORDER BY COALESCE(p.orden_entrega, 999) ASC, p.id ASC
        `;
        const resultProspectos = await req.db.query(queryProspectosRuta, [ruta.id]);

        const visitasPreventa = resultProspectos.rows.map(p => ({
            id_prospecto: p.id_prospecto,
            codigo_prospecto: p.codigo_prospecto,
            origen_contacto: p.origen_contacto,
            cliente_activo_id: p.cliente_activo_id,
            cliente_domicilio_id: p.cliente_domicilio_id,
            es_visita_preventa: true,
            orden_entrega: p.orden_entrega,
            estado: p.estado_prospecto,
            estado_ruta: p.estado_ruta || 'PENDIENTE',
            estado_logistico: p.estado_ruta === 'VISITADO'
                ? 'ENTREGADO'
                : (['NO_ENCONTRADO', 'NO_CONCRETADA'].includes(p.estado_ruta) ? 'RECHAZADO' : 'ASIGNADO'),
            rubro: p.rubro,
            contacto_nombre: p.contacto_nombre,
            contacto_rol: p.contacto_rol,
            telefono_whatsapp: p.telefono_whatsapp,
            email: p.email,
            notas: p.notas,
            imagen_url: p.imagen_url,
            web_redes: p.web_redes,
            lista_precios_sugerida_id: p.lista_precios_sugerida_id,
            cliente: {
                id: p.codigo_prospecto,
                nombre: p.nombre_fantasia,
                telefono: p.telefono_whatsapp
            },
            domicilio: {
                id: `dom_pr_${p.id_prospecto}`,
                alias: p.zona || p.localidad || 'Preventa',
                direccion: p.direccion || 'Presentación Comercial',
                localidad: p.zona || p.localidad || 'Gran La Plata',
                provincia: 'Buenos Aires',
                telefono_contacto: p.telefono_whatsapp,
                instrucciones_entrega: p.notas,
                latitud: p.latitud,
                longitud: p.longitud
            }
        }));

        console.log(`[MOVIL] ✅ Visitas de Preventa en ruta encontradas: ${visitasPreventa.length}`);

        const nodosLocales = await obtenerNodosLocalesPorRuta(req.db, ruta.id, { incluirEstructuraMovil: true });
        console.log(`[MOVIL] ✅ Entregas Nodos Locales en ruta encontradas: ${nodosLocales.length}`);

        const poolOrdenes = await obtenerPoolOrdenesPorRuta(req.db, ruta.id, { incluirEstructuraMovil: true });
        console.log(`[MOVIL] ✅ Entregas Pool Mayorista en ruta encontradas: ${poolOrdenes.length}`);

        res.json({
            success: true,
            data: {
                ruta: ruta,
                entregas: entregas,
                retiros: retirosMantenimiento,
                sobres: sobresEfectivo,
                visitas_preventa: visitasPreventa,
                nodos_locales: nodosLocales,
                pool_ordenes: poolOrdenes
            }
        });

    } catch (error) {
        console.error('❌ [MOVIL] Error al obtener ruta activa:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener ruta activa',
            message: error.message
        });
    }
});

/**
 * @route GET /api/logistica/movil/pedidos/:id/detalles
 * @desc Obtener detalles de artículos de un pedido para checklist
 * @access Privado (requiere token)
 */
router.get('/pedidos/:id/detalles', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta GET /pedidos/:id/detalles - Obteniendo detalles del pedido');

    try {
        const { id } = req.params;
        const rawId = String(id || '').trim();

        if (esIdNodoLocal(rawId)) {
            const nlId = parsearIdNodoLocal(rawId);
            const itemsNl = await obtenerDetallesItemsNodoLocal(req.db, nlId);
            return res.json({
                success: true,
                data: itemsNl
            });
        }

        if (esIdPoolOrden(rawId)) {
            const pmId = parsearIdPoolOrden(rawId);
            const itemsPm = await obtenerDetallesItemsPoolOrden(req.db, pmId);
            return res.json({
                success: true,
                data: itemsPm
            });
        }

        console.log('[MOVIL] Buscando detalles para presupuesto identificador:', rawId);

        const isNumeric = /^\d+$/.test(rawId);
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId);

        // Resolver presupuesto por ID numérico local, id_presupuesto_ext o supabase_pedido_id (QR de remito)
        const presupuestoQuery = `
            SELECT p.id, p.id_presupuesto_ext
            FROM public.presupuestos p
            LEFT JOIN public.b2b_pedidos_mapeo m ON m.local_presupuesto_id = p.id
            WHERE ($1::int IS NOT NULL AND p.id = $1::int)
               OR p.id_presupuesto_ext = $2
               OR ($3::uuid IS NOT NULL AND m.supabase_pedido_id = $3::uuid)
            ORDER BY p.id DESC
            LIMIT 1
        `;

        const presupuestoResult = await req.db.query(presupuestoQuery, [
            isNumeric ? parseInt(rawId, 10) : null,
            rawId,
            isUuid ? rawId : null
        ]);

        if (presupuestoResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Presupuesto no encontrado'
            });
        }

        const localPresupuestoId = presupuestoResult.rows[0].id;
        const idPresupuestoExt = presupuestoResult.rows[0].id_presupuesto_ext;

        // Obtener detalles de artículos por clave foránea entera (Micro-Etapa 2)
        const detallesQuery = `
            SELECT 
                codigo_barras,
                articulo,
                articulo_numero,
                cantidad,
                descripcion,
                descripcion_bunker
            FROM public.v_presupuestos_detalles_resueltos
            WHERE id_presupuesto = $1
            ORDER BY id ASC
        `;

        const detallesResult = await req.db.query(detallesQuery, [localPresupuestoId]);

        console.log('[MOVIL] ✅ Detalles encontrados:', detallesResult.rows.length, 'artículos');

        res.json({
            success: true,
            data: detallesResult.rows
        });

    } catch (error) {
        console.error('❌ [MOVIL] Error al obtener detalles:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener detalles del pedido',
            message: error.message
        });
    }
});

/**
 * @route POST /api/logistica/movil/entregas/escanear-qr
 * @desc Escaneo de remito QR. Confirma entrega automáticamente y busca retiros pendientes.
 */
router.post('/entregas/escanear-qr', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta POST /entregas/escanear-qr - Procesando escaneo');
    const fs = require('fs');
    const path = require('path');
    const emailService = require('../../facturacion/services/emailService');
    
    try {
        const {
            uuid,
            foto_remito,
            foto_bulto,
            foto_entrega,
            latitud,
            longitud,
            itemsModificados,
            observaciones_chofer,
            entregado_a_tercero,
            receptor_nombre,
            receptor_vinculo,
            tercero_vinculo,
            tercero_referencia_lugar,
            tercero_telefono
        } = req.body;
        const esEntregaTercero = entregado_a_tercero === true || entregado_a_tercero === 'true';
        const receptorNombreNorm = receptor_nombre ? String(receptor_nombre).trim() : '';
        const terceroRefNorm = tercero_referencia_lugar ? String(tercero_referencia_lugar).trim() : '';
        const terceroTelNorm = tercero_telefono ? String(tercero_telefono).trim() : '';
        const terceroVinculoNorm = (tercero_vinculo || receptor_vinculo) ? String(tercero_vinculo || receptor_vinculo).trim() : '';

        if (esEntregaTercero && (!receptorNombreNorm || !terceroRefNorm)) {
            return res.status(400).json({
                success: false,
                error: 'Para registrar entrega a tercero debe indicar nombre de quien recibe y lugar/referencia.'
            });
        }
        if (!uuid) {
            return res.status(400).json({ success: false, error: 'Código UUID/Token es requerido.' });
        }

        // Normalizar token: si es una URL, extraer el último segmento del path o parámetro de consulta (soportando hash router)
        let token = uuid.trim();
        if (token.startsWith('http://') || token.startsWith('https://')) {
            try {
                const urlObj = new URL(token);
                if (urlObj.hash) {
                    const hashPath = urlObj.hash.replace(/^#/, '');
                    const qIndex = hashPath.indexOf('?');
                    let cleanHashPath = qIndex !== -1 ? hashPath.substring(0, qIndex) : hashPath;
                    const hashSegments = cleanHashPath.split('/').filter(s => s.length > 0);
                    if (hashSegments.length > 0) {
                        token = hashSegments[hashSegments.length - 1].trim();
                    }
                } else {
                    const queryId = urlObj.searchParams.get('seguimiento') || urlObj.searchParams.get('id') || urlObj.searchParams.get('hash') || urlObj.searchParams.get('p');
                    if (queryId) {
                        token = queryId.trim();
                    } else {
                        const pathSegments = urlObj.pathname.split('/').filter(s => s.length > 0);
                        if (pathSegments.length > 0) {
                            token = pathSegments[pathSegments.length - 1].trim();
                        }
                    }
                }
            } catch (urlErr) {
                console.warn('[MOVIL-SCAN] Error parseando URL de QR, usando fallback:', urlErr.message);
                const matchParam = token.match(/[?&](id|hash|p)=([^&#]+)/);
                if (matchParam) {
                    token = matchParam[2];
                } else {
                    const matchSegment = token.match(/\/([^/?#]+)[/?#]*$/);
                    if (matchSegment) {
                        token = matchSegment[1];
                    }
                }
            }
        }

        // Extraer UUID si lo contiene
        const uuidMatch = token.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        if (uuidMatch) {
            token = uuidMatch[0];
        }

        // Si el token tiene el formato de bulto de presupuesto local (ej: "8234586-1"), quedarnos solo con el ID de presupuesto ("8234586")
        const localPackageMatch = token.match(/^([0-9]+)-[0-9]+$/);
        if (localPackageMatch) {
            token = localPackageMatch[1];
        }

        console.log('🔍 [MOVIL-SCAN] Recibido uuid:', uuid, '-> Token normalizado:', token);

        const client = await req.db.connect();
        try {
            await client.query('BEGIN');

            // 0. Reconocer QR de Hoja A4 / Parada de Nodo Local (?seguimiento=<tracking_token> / NB-XXXX / NL-id)
            const nlRes = await client.query(
                `SELECT npv.id, npv.nodo_id, npv.codigo_pedido, npv.vecino_nombre, npv.estado_operativo, npv.estado_entrega_lamda
                 FROM public.nodos_pedidos_vecinos npv
                 WHERE npv.tracking_token = $1
                    OR UPPER(npv.codigo_pedido) = UPPER($1)
                    OR ('NL-' || npv.id::text) = UPPER($1)
                 LIMIT 1`,
                [token]
            );
            if (nlRes.rows.length > 0) {
                const nlPed = nlRes.rows[0];
                const notasRaw = req.body.nota || observaciones_chofer || 'Entrega confirmada vía escáner QR en calle';
                let fotoEntregaUrl = null;
                if (foto_entrega) {
                    const saved = await guardarFotoEntregaNodo({
                        nodoId: nlPed.nodo_id,
                        pedidoId: nlPed.id,
                        base64Data: foto_entrega
                    });
                    fotoEntregaUrl = saved.foto_url;
                }
                let entregaNl;
                try {
                    entregaNl = await confirmarEntregaNodoLocal(client, {
                        pedidoId: nlPed.id,
                        receptorNombre: receptorNombreNorm || nlPed.vecino_nombre || 'Comprador',
                        observaciones: notasRaw,
                        latitud: latitud ?? null,
                        longitud: longitud ?? null,
                        entregadoATercero: esEntregaTercero,
                        terceroVinculo: terceroVinculoNorm || null,
                        terceroLugarReferencia: terceroRefNorm || null,
                        terceroTelefono: terceroTelNorm || null,
                        fotoEntregaUrl
                    });
                } catch (errNlQr) {
                    if (fotoEntregaUrl) await eliminarFotoEntregaNodoPorUrl(fotoEntregaUrl).catch(() => {});
                    throw errNlQr;
                }
                await client.query('COMMIT');
                return res.json({
                    success: true,
                    es_nodo_local: true,
                    id_presupuesto: `NL-${nlPed.id}`,
                    message: `Entrega de pedido #${nlPed.codigo_pedido} registrada mediante QR`,
                    data: entregaNl
                });
            }

            // 1. Buscar el presupuesto por UUID en id_presupuesto_ext o en b2b_pedidos_mapeo
            const queryFind = `
                SELECT p.id, p.id_cliente, p.id_presupuesto_ext, p.tipo_comprobante, p.estado, p.estado_logistico, c.cliente_id,
                       COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Cliente') as cliente_nombre
                FROM public.presupuestos p
                LEFT JOIN public.b2b_pedidos_mapeo m ON m.local_presupuesto_id = p.id
                LEFT JOIN public.clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text
                WHERE p.id_presupuesto_ext = $1 
                   OR (CASE WHEN $1 ~ '^[0-9]+$' THEN p.id = $1::integer ELSE false END)
                   OR (CASE WHEN $1 ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN m.supabase_pedido_id = $1::uuid ELSE false END)
                LIMIT 1
            `;
            const resFind = await client.query(queryFind, [token]);

            if (resFind.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Pedido no encontrado en el sistema local.' });
            }

            const p = resFind.rows[0];

            // Blindaje server-side estricto: jamás permitir confirmar una Orden de Retiro como entrega de pedido
            if (p.tipo_comprobante === 'Orden de Retiro' || p.estado === 'Orden de Retiro') {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El comprobante #${p.id} es una Orden de Retiro de mercadería y no puede confirmarse como Entrega de pedido. Utilice el botón "Retirar".`
                });
            }

            // 2. Procesar imágenes opcionales y guardarlas físicamente en logistica/public/uploads
            let foto_remito_url = null;
            let foto_bulto_url = null;
            const uploadsDir = path.join(__dirname, '../public/uploads');

            if (!fs.existsSync(uploadsDir)) {
                fs.mkdirSync(uploadsDir, { recursive: true });
            }

            if (foto_remito) {
                const base64Clean = foto_remito.replace(/^data:image\/\w+;base64,/, "");
                const filename = `${p.id}_remito_${Date.now()}.jpg`;
                const filepath = path.join(uploadsDir, filename);
                fs.writeFileSync(filepath, base64Clean, 'base64');
                foto_remito_url = `/public/uploads/${filename}`;
                console.log(`[MOVIL-SCAN] 📷 Foto de remito firmada guardada en: ${foto_remito_url}`);
            }

            if (foto_bulto) {
                const base64Clean = foto_bulto.replace(/^data:image\/\w+;base64,/, "");
                const filename = `${p.id}_bulto_${Date.now()}.jpg`;
                const filepath = path.join(uploadsDir, filename);
                fs.writeFileSync(filepath, base64Clean, 'base64');
                foto_bulto_url = `/public/uploads/${filename}`;
                console.log(`[MOVIL-SCAN] 📷 Foto de bultos/conformidad guardada en: ${foto_bulto_url}`);
            }

            // 2.5 Si hay observaciones del chofer o artículos devueltos (Entrega Parcial)
            let itemsDevueltosResumen = [];
            if (itemsModificados && Array.isArray(itemsModificados) && itemsModificados.length > 0) {
                for (const itemMod of itemsModificados) {
                    const { codigo_barras, cantidad: nuevaCantidad } = itemMod;
                    const qtyVal = parseFloat(nuevaCantidad);

                    // Buscar detalle original por FK entera (id_presupuesto) y lectura dual de código (Micro-Etapa 2)
                    const origItemRes = await client.query(
                        `SELECT 
                            id_presupuesto,
                            cantidad,
                            articulo_numero,
                            descripcion as articulo_nombre
                         FROM public.v_presupuestos_detalles_resueltos
                         WHERE id_presupuesto = $1
                           AND (articulo = $2 OR codigo_barras = $2 OR articulo_numero = $2)
                         LIMIT 1`,
                        [p.id, codigo_barras]
                    );

                    if (origItemRes.rows.length > 0) {
                        const orig = origItemRes.rows[0];
                        const cantOriginal = parseFloat(orig.cantidad || 0);
                        const cantDevuelta = Math.max(0, cantOriginal - qtyVal);

                        if (cantDevuelta > 0) {
                            itemsDevueltosResumen.push(`${cantDevuelta} u. de ${orig.articulo_nombre}`);

                            // Inyectar atómicamente la devolución en Mantenimiento (Cuarentena / Pendiente NC)
                            const checkDup = await client.query(`
                                SELECT id FROM public.mantenimiento_movimientos
                                WHERE id_presupuesto_origen = $1 AND articulo_numero = $2 AND estado = 'PENDIENTE'
                            `, [p.id, orig.articulo_numero]);

                            if (checkDup.rowCount === 0) {
                                await client.query(`
                                    INSERT INTO public.mantenimiento_movimientos
                                    (articulo_numero, cantidad, id_presupuesto_origen, usuario, tipo_movimiento, estado, observaciones)
                                    VALUES ($1, $2, $3, $4, 'INGRESO', 'PENDIENTE', $5)
                                `, [
                                    orig.articulo_numero,
                                    cantDevuelta,
                                    p.id,
                                    'Logística Móvil (Chofer QR)',
                                    `Retorno por entrega parcial: ${cantDevuelta} u. de ${orig.articulo_nombre} (Cliente ${p.id_cliente})`
                                ]);
                                if (orig.articulo_numero) {
                                    await client.query(`
                                        UPDATE public.stock_real_consolidado
                                        SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1, ultima_actualizacion = NOW()
                                        WHERE articulo_numero = $2
                                    `, [cantDevuelta, orig.articulo_numero]);
                                }
                                console.log(`[MOVIL-SCAN] 📦 Inyectada devolución a Mantenimiento y sumado stock_mantenimiento: ${cantDevuelta} u. de ${orig.articulo_nombre} (Presupuesto #${p.id})`);
                            }
                        }
                    }
                }
            }

            // Guardar observaciones del chofer en presupuestos.nota si existen
            const notaTerceroResumen = esEntregaTercero
                ? `[Entrega a tercero]: ${receptorNombreNorm} (${terceroRefNorm}${terceroTelNorm ? ` | Tel: ${terceroTelNorm}` : ''})`
                : null;
            if (observaciones_chofer || itemsDevueltosResumen.length > 0 || notaTerceroResumen) {
                const notasTexto = [
                    notaTerceroResumen,
                    observaciones_chofer ? `[Chofer]: ${observaciones_chofer}` : null,
                    itemsDevueltosResumen.length > 0 ? `[Devolución en camión]: ${itemsDevueltosResumen.join(', ')}` : null
                ].filter(Boolean).join(' | ');

                await client.query(
                    `UPDATE public.presupuestos 
                     SET nota = CASE 
                         WHEN nota IS NULL OR TRIM(nota) = '' THEN $1
                         ELSE nota || ' | ' || $1
                     END
                     WHERE id = $2`,
                    [notasTexto, p.id]
                );
            }

            // 3. Si no está ENTREGADO, actualizar localmente el estado logístico
            if (p.estado_logistico !== 'ENTREGADO') {
                await client.query(
                    `UPDATE public.presupuestos 
                     SET secuencia = 'Entregado',
                         estado = 'Entregado',
                         estado_logistico = 'ENTREGADO',
                         fecha_entrega_real = NOW(),
                         motivo_no_entrega = NULL,
                         fecha_actualizacion = NOW()
                     WHERE id = $1`,
                    [p.id]
                );
                console.log(`[MOVIL-SCAN] ✅ Presupuesto #${p.id} marcado localmente como ENTREGADO`);
                
                // Intentar actualizar Supabase B2B si es un UUID válido
                const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
                const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;
                if (SUPABASE_URL && SUPABASE_KEY) {
                    try {
                        const url = `${SUPABASE_URL}/rest/v1/clientes_b2b_pedidos_cabecera?id=eq.${uuid}`;
                        const patchBody = {
                            estado: 'Entregado',
                            entregado_chofer_fecha: new Date().toISOString(),
                            entregado_chofer_nombre: 'Chofer (QR)',
                            recibido_fecha: null,
                            recibido_por_nombre: null,
                            recibido_por_apellido: null,
                            recibido_por_telefono: null
                        };
                        const supResp = await fetch(url, {
                            method: 'PATCH',
                            headers: {
                                'apikey': SUPABASE_KEY,
                                'Authorization': `Bearer ${SUPABASE_KEY}`,
                                'Content-Type': 'application/json',
                                'Prefer': 'return=minimal'
                            },
                            body: JSON.stringify(patchBody)
                        });
                        if (supResp.ok) {
                            console.log(`[MOVIL-SCAN] ✅ Supabase pedido ${uuid} actualizado a Entregado`);
                        } else {
                            console.warn(`[MOVIL-SCAN] ⚠️ Supabase respondió HTTP ${supResp.status} al actualizar pedido ${uuid}`);
                        }
                    } catch (supErr) {
                        console.error(`[MOVIL-SCAN] Error silencioso actualizando Supabase: ${supErr.message}`);
                    }
                }
            } else {
                console.log(`[MOVIL-SCAN] Presupuesto #${p.id} ya figuraba como ENTREGADO`);
            }

            // 4. Registrar evento de entrega en entregas_eventos (con fotos y observaciones del chofer si existen)
            let observacionesCombined = '';
            if (foto_bulto_url) {
                observacionesCombined += `Foto bulto: ${foto_bulto_url}`;
            }
            if (observaciones_chofer) {
                observacionesCombined += (observacionesCombined ? ' | ' : '') + `Obs Chofer: ${observaciones_chofer}`;
            }

            if (esEntregaTercero) {
                const descTercero = `Entregado a tercero: ${receptorNombreNorm} en ${terceroRefNorm}${terceroTelNorm ? ` (Tel: ${terceroTelNorm})` : ''}`;
                observacionesCombined = descTercero + (observacionesCombined ? ' | ' + observacionesCombined : '');
            }

            const tipoEvento = (itemsModificados && itemsModificados.length > 0)
                ? 'ENTREGA_PARCIAL'
                : (esEntregaTercero ? 'ENTREGA_TERCERO' : 'ENTREGA');

            await client.query(
                `INSERT INTO public.entregas_eventos 
                 (id_presupuesto, receptor_nombre, receptor_vinculo, dni_receptor,
                  foto_conformidad_url, latitud_confirmacion, longitud_confirmacion,
                  firma_digital, fecha_entrega, observaciones, tipo_evento,
                  entregado_a_tercero, tercero_referencia_lugar, tercero_telefono)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10, $11, $12, $13)`,
                [
                    p.id,
                    esEntregaTercero ? receptorNombreNorm : (receptorNombreNorm || 'Chofer (QR)'),
                    esEntregaTercero ? (terceroVinculoNorm || 'Vecino / Comercio cercano') : 'Chofer',
                    null,
                    foto_remito_url || null,
                    latitud ? parseFloat(latitud) : null,
                    longitud ? parseFloat(longitud) : null,
                    null, // firma_digital
                    observacionesCombined || null,
                    tipoEvento,
                    esEntregaTercero,
                    esEntregaTercero ? terceroRefNorm : null,
                    esEntregaTercero && terceroTelNorm ? terceroTelNorm : null
                ]
            );
            console.log('[MOVIL-SCAN] ✅ Evento de entrega insertado en public.entregas_eventos');

            // 5. Buscar retiros pendientes reales para este cliente (excluyendo órdenes ya en el camión o huérfanas de rutas cerradas)
            const queryRetiros = `
                SELECT 
                    o.id as id_orden,
                    o.orden_entrega,
                    o.estado_logistico,
                    o.estado_tratamiento,
                    o.codigo_qr_hash,
                    o.fecha_creacion,
                    o.responsable_nombre,
                    o.responsable_apellido,
                    o.responsable_cargo,
                    o.responsable_celular,
                    (SELECT json_agg(json_build_object(
                        'articulo_numero', d.articulo_numero,
                        'descripcion_externa', d.descripcion_externa,
                        'kilos', d.kilos,
                        'bultos', d.bultos,
                        'tipo_bulto', COALESCE(d.tipo_bulto, 'Bolsa'),
                        'motivo', d.motivo,
                        'codigo_articulo_informado', d.codigo_articulo_informado,
                        'numero_lote_informado', d.numero_lote_informado,
                        'sin_datos_etiqueta', COALESCE(d.sin_datos_etiqueta, false),
                        'motivo_sin_etiqueta', d.motivo_sin_etiqueta
                    )) FROM public.ordenes_tratamiento_detalles d WHERE d.id_orden_tratamiento = o.id) as detalles
                FROM public.ordenes_tratamiento o
                LEFT JOIN public.rutas r ON r.id = o.id_ruta
                WHERE (o.id_cliente::text = $1 OR o.id_cliente::text = LTRIM($1, '0'))
                  AND o.estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION')
                  AND (o.id_ruta IS NULL OR o.id_ruta = $2 OR r.estado IN ('ARMANDO', 'EN_CAMINO', 'PAUSADA'))
                ORDER BY o.id ASC
            `;
            const clientQueryId = p.cliente_id ? String(p.cliente_id) : String(p.id_cliente);
            const resRetiros = await client.query(queryRetiros, [clientQueryId, p.id_ruta || null]);

            const retirosPendientes = resRetiros.rows.map(r => ({
                id_orden: r.id_orden,
                orden_entrega: r.orden_entrega,
                estado_logistico: r.estado_logistico,
                estado_tratamiento: r.estado_tratamiento,
                codigo_qr_hash: r.codigo_qr_hash,
                fecha_creacion: r.fecha_creacion,
                responsable_nombre: r.responsable_nombre || null,
                responsable_apellido: r.responsable_apellido || null,
                responsable_cargo: r.responsable_cargo || null,
                responsable_celular: r.responsable_celular || null,
                cliente_nombre: p.cliente_nombre,
                cliente_id: clientQueryId,
                detalles: r.detalles || []
            }));

            // 5.b Buscar sobres de efectivo ensobrado pendientes para este cliente (Modalidad CHOFER, cruce canónico Búnker + Lomasoft)
            let sobresEfectivoPendientes = [];
            try {
                await PagosEfectivoService.sincronizarConSupabase({ force: false, timeoutMs: 2000 }).catch(() => {});
                await acoplarSobresPreparadosARutasActivas(client).catch(() => {});
                sobresEfectivoPendientes = await obtenerSobresPendientesCliente(client, p.id_cliente, {
                    incluirPendienteEnsobrado: true
                });
            } catch (eSob) {
                console.warn('[MOVIL] ⚠️ Error al consultar sobres de efectivo (no bloqueante):', eSob.message);
            }

            // 6. Obtener toda la información de contacto unificada del cliente (1-a-1 Búnker/Legacy)
            const clienteUnificado = await obtenerClienteUnificado(client, p.id_cliente);
            const contactInfo = clienteUnificado || {};

            // 7. Obtener detalles de artículos por FK entera (id_presupuesto) con resolución determinista Búnker (Micro-Etapa 2)
            const itemsRes = await client.query(
                `SELECT 
                     codigo_barras,
                     cantidad,
                     cantidad_original,
                     diferencia,
                     descripcion,
                     descripcion_bunker
                 FROM public.v_presupuestos_detalles_resueltos
                 WHERE id_presupuesto = $1
                 ORDER BY id ASC`,
                [p.id]
            );

            await client.query('COMMIT');

            // Responder inmediatamente al chofer
            res.json({
                success: true,
                id_presupuesto: p.id,
                cliente_nombre: p.cliente_nombre,
                retirosPendientes,
                sobresEfectivoPendientes
            });

            // Disparar envío asíncrono headless en background (si la notificación está activa)
            const { notificar } = req.body;
            if (notificar !== false) { // Por defecto true
                setTimeout(async () => {
                    try {
                        const clientName = contactInfo.cliente_nombre || p.cliente_nombre;
                        const notificationMsg = whatsappMensajesService.construirMensajeEntregaConfirmada({
                            numeroPedido: p.id,
                            entregadoATercero: esEntregaTercero,
                            receptorNombre: receptorNombreNorm,
                            terceroLugarReferencia: terceroRefNorm,
                            terceroTelefono: terceroTelNorm
                        });

                        console.log(`[NOTI-BG] 📨 Iniciando envío de notificación para pedido #${p.id}.`);

                        // 1. Resolver lista estricta de destinatarios de WhatsApp mediante clienteResolver
                        const destinatariosObjetos = resolverDestinatariosAlertaEntrega(contactInfo);
                        const whatsappDestinatarios = destinatariosObjetos.map(d => d.numero);

                        // 2. Obtener lista de correos destinatarios
                        const emailDestinatarios = [];
                        if (contactInfo.email_facturas) {
                            try {
                                const list = JSON.parse(contactInfo.email_facturas);
                                if (Array.isArray(list)) {
                                    list.forEach(c => {
                                        if (c.email && c.enviar_alerta !== false) {
                                            emailDestinatarios.push(c.email);
                                        }
                                    });
                                }
                            } catch (e) {
                                const simpleEmails = String(contactInfo.email_facturas).split(',').map(e => e.trim()).filter(Boolean);
                                simpleEmails.forEach(email => emailDestinatarios.push(email));
                            }
                        }
                        
                        if (emailDestinatarios.length === 0 && contactInfo.email) {
                            emailDestinatarios.push(contactInfo.email.trim());
                        }

                        // 3. Despachar WhatsApps en masa (en paralelo)
                        const waPromises = whatsappDestinatarios.map(async (whatsappDestino) => {
                            try {
                                const facturacionUrl = process.env.FACTURACION_API_URL || 'http://localhost:3004';
                                if (foto_remito) {
                                    // Enviar remito
                                    const resRemito = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-imagen`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            destinatarios: whatsappDestino,
                                            base64Data: foto_remito.replace(/^data:image\/\w+;base64,/, ""),
                                            mimeType: 'image/jpeg',
                                            filename: `remito_${p.id}.jpg`,
                                            mensajeTexto: notificationMsg
                                        })
                                    });
                                    const dataRemito = await resRemito.json();
                                    if (!dataRemito.success) {
                                        throw new Error(dataRemito.error || 'Error al enviar remito por WhatsApp');
                                    }

                                    if (foto_bulto) {
                                        // Enviar bulto
                                        const resBulto = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-imagen`, {
                                            method: 'POST',
                                            headers: { 'Content-Type': 'application/json' },
                                            body: JSON.stringify({
                                                destinatarios: whatsappDestino,
                                                base64Data: foto_bulto.replace(/^data:image\/\w+;base64,/, ""),
                                                mimeType: 'image/jpeg',
                                                filename: `bulto_${p.id}.jpg`,
                                                mensajeTexto: 'Foto de conformidad de bultos/entrega.'
                                            })
                                        });
                                        const dataBulto = await resBulto.json();
                                        if (!dataBulto.success) {
                                            throw new Error(dataBulto.error || 'Error al enviar foto de bulto por WhatsApp');
                                        }
                                    }
                                } else if (foto_bulto) {
                                    // Enviar bulto únicamente
                                    const resBulto = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-imagen`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            destinatarios: whatsappDestino,
                                            base64Data: foto_bulto.replace(/^data:image\/\w+;base64,/, ""),
                                            mimeType: 'image/jpeg',
                                            filename: `bulto_${p.id}.jpg`,
                                            mensajeTexto: notificationMsg
                                        })
                                    });
                                    const dataBulto = await resBulto.json();
                                    if (!dataBulto.success) {
                                        throw new Error(dataBulto.error || 'Error al enviar foto de bulto por WhatsApp');
                                    }
                                } else {
                                    // Enviar mensaje de texto únicamente
                                    const resMsg = await fetch(`${facturacionUrl}/facturacion/whatsapp/enviar-mensaje`, {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({
                                            destinatarios: whatsappDestino,
                                            mensajeTexto: notificationMsg
                                        })
                                    });
                                    const dataMsg = await resMsg.json();
                                    if (!dataMsg.success) {
                                        throw new Error(dataMsg.error || 'Error al enviar mensaje por WhatsApp');
                                    }
                                }
                                console.log(`[NOTI-BG] ✅ Notificación WhatsApp enviada a: ${whatsappDestino}`);
                            } catch (wsErr) {
                                console.error(`[NOTI-BG] ⚠️ Falló WhatsApp para ${whatsappDestino}, se omitió. Detalle:`, wsErr.message);
                            }
                        });

                        // 4. Despachar Emails en masa (en paralelo)
                        const emailPromises = emailDestinatarios.map(async (emailDestino) => {
                            try {
                                await enviarNotificacionEmail(emailDestino, clientName, p.id, itemsRes.rows, foto_remito, foto_bulto, emailService, {
                                    entregadoATercero: esEntregaTercero,
                                    receptorNombre: receptorNombreNorm,
                                    terceroLugarReferencia: terceroRefNorm,
                                    terceroTelefono: terceroTelNorm
                                });
                            } catch (mailErr) {
                                console.error(`[NOTI-BG] ⚠️ Falló Email para ${emailDestino}. Detalle:`, mailErr.message);
                            }
                        });

                        await Promise.all([...waPromises, ...emailPromises]);

                    } catch (notiErr) {
                        console.error('❌ [NOTI-BG] Error en proceso asíncrono de notificación:', notiErr.message);
                    }
                }, 100);
            } else {
                console.log(`[MOVIL-SCAN] 💾 Guardado sin notificación (notificar = false) para pedido #${p.id}`);
            }

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('❌ [MOVIL] Error al procesar escaneo QR:', error);
        res.status(500).json({
            success: false,
            error: 'Error al procesar escaneo QR',
            message: error.message
        });
    }
});

/**
 * @route POST /api/logistica/movil/entregas/incidencia
 * @desc Registrar una incidencia / visita fallida para un pedido en la ruta activa
 * @access Privado (requiere token)
 */
router.post('/entregas/incidencia', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta POST /entregas/incidencia - Procesando visita fallida');
    const client = await req.db.connect();
    try {
        const { id_presupuesto, motivo, latitud, longitud } = req.body;
        
        if (!id_presupuesto || !motivo) {
            return res.status(400).json({ success: false, error: 'ID de presupuesto y motivo son requeridos.' });
        }

        if (esIdNodoLocal(id_presupuesto)) {
            const nlId = parsearIdNodoLocal(id_presupuesto);
            await client.query('BEGIN');
            const infoInc = await registrarIncidenciaAusenteNodoLocal(client, { pedidoId: nlId, motivo });
            await client.query('COMMIT');
            return res.json({
                success: true,
                id_presupuesto,
                estado_logistico: infoInc.estado_entrega_lamda,
                devuelto_al_pool: true,
                message: 'Visita no concretada registrada. El pedido volvió al Pool de Logística para reprogramación.'
            });
        }

        if (esIdPoolOrden(id_presupuesto)) {
            const pmId = parsearIdPoolOrden(id_presupuesto);
            await client.query('BEGIN');
            const infoIncPm = await registrarIncidenciaAusentePoolOrden(client, {
                ordenId: pmId,
                motivo,
                choferUsuarioId: req.user?.id || null
            });
            await client.query('COMMIT');
            return res.json({
                success: true,
                id_presupuesto,
                estado_logistico: infoIncPm.estado_logistico_lamda,
                devuelto_al_pool: true,
                message: 'Visita Pool Mayorista no concretada registrada. La orden volvió al Pool de Logística.'
            });
        }

        // Soporte para Tickets de Retiro / Tratamiento (RT-<id>)
        if (/^RT-\d+$/i.test(String(id_presupuesto || '').trim())) {
            const rtId = parseInt(String(id_presupuesto).trim().replace(/^RT-/i, ''), 10);
            await client.query('BEGIN');
            const rtRes = await client.query(
                `SELECT id, id_cliente, id_ruta, estado_logistico, estado_tratamiento
                 FROM public.ordenes_tratamiento
                 WHERE id = $1
                 FOR UPDATE`,
                [rtId]
            );
            if (rtRes.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Ticket de retiro no encontrado.' });
            }
            const rtRow = rtRes.rows[0];
            if (['EN_CAMINO', 'RETIRADO', 'INGRESADO_LOCAL', 'ENTREGADO'].includes(rtRow.estado_logistico)) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: 'Este retiro ya fue subido al camión y debe permanecer en la Hoja de Ruta.'
                });
            }

            await client.query(
                `INSERT INTO public.entregas_eventos
                 (id_orden_tratamiento, receptor_nombre, receptor_vinculo, dni_receptor,
                  latitud_confirmacion, longitud_confirmacion, fecha_entrega, observaciones, tipo_evento, motivo_incidencia)
                 VALUES ($1, 'Chofer', 'Incidencia Retiro', null, $2, $3, NOW(), $4, 'INCIDENCIA_RETIRO', $4)`,
                [
                    rtRow.id,
                    latitud ? parseFloat(latitud) : null,
                    longitud ? parseFloat(longitud) : null,
                    motivo
                ]
            );

            await client.query(
                `UPDATE public.ordenes_tratamiento
                 SET id_ruta = NULL,
                     orden_entrega = 999,
                     motivo_no_entrega = $1,
                     estado_logistico = CASE
                         WHEN estado_tratamiento = 'COMPLETADO' THEN 'INGRESADO_LOCAL'
                         ELSE estado_logistico
                     END
                 WHERE id = $2`,
                [motivo, rtRow.id]
            );

            await client.query('COMMIT');
            console.log(`[MOVIL-INCIDENCIA] ✅ Retiro #RT-${rtRow.id} devuelto a Pendientes con motivo: ${motivo}`);
            return res.json({
                success: true,
                id_presupuesto: `RT-${rtRow.id}`,
                es_retiro_tratamiento: true,
                devuelto_al_pool: true,
                message: 'Retiro no concretado registrado con éxito y devuelto a pendientes.'
            });
        }

        await client.query('BEGIN');

        // 1. Obtener información del presupuesto y el cliente
        const queryFind = `
            SELECT p.id, p.id_cliente, p.id_ruta, p.id_presupuesto_ext, p.tipo_comprobante, p.estado_logistico, p.estado,
                   COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Cliente') as cliente_nombre
            FROM public.presupuestos p
            LEFT JOIN public.clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text
            WHERE p.id = $1
            LIMIT 1
        `;
        const resFind = await client.query(queryFind, [id_presupuesto]);
        if (resFind.rowCount === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, error: 'Pedido no encontrado.' });
        }
        const p = resFind.rows[0];
        const esOrdenRetiro = p.tipo_comprobante === 'Orden de Retiro' || p.estado === 'Orden de Retiro';

        // GUARD: No permitir registrar incidencia en un pedido que ya está entregado o retirado
        if (p.estado_logistico === 'ENTREGADO' || p.estado_logistico === 'RETIRADO' || p.estado === 'Entregado' || p.estado === 'Retirado') {
            await client.query('ROLLBACK');
            return res.status(400).json({ 
                success: false, 
                error: 'Este pedido ya fue entregado/retirado y debe permanecer en la Hoja de Ruta.' 
            });
        }

        // 2. Registrar el evento de incidencia en public.entregas_eventos
        await client.query(
            `INSERT INTO public.entregas_eventos 
             (id_presupuesto, receptor_nombre, receptor_vinculo, dni_receptor,
              latitud_confirmacion, longitud_confirmacion, fecha_entrega, observaciones, tipo_evento, motivo_incidencia)
             VALUES ($1, 'Chofer', 'Incidencia', null, $2, $3, NOW(), $4, 'INCIDENCIA', $4)`,
            [
                p.id,
                latitud ? parseFloat(latitud) : null,
                longitud ? parseFloat(longitud) : null,
                motivo
            ]
        );
        console.log(`[MOVIL-INCIDENCIA] ✅ Evento de incidencia registrado para pedido #${p.id}: ${motivo}`);

        // 2b. Si existían movimientos PENDIENTE en mantenimiento_movimientos por rechazo/devolución previa de este presupuesto, revertirlos de stock_mantenimiento
        const movsPendInc = await client.query(`
            DELETE FROM public.mantenimiento_movimientos
            WHERE id_presupuesto_origen = $1
              AND estado = 'PENDIENTE'
              AND tipo_movimiento = 'INGRESO'
            RETURNING articulo_numero, cantidad
        `, [p.id]);
        for (const mov of movsPendInc.rows) {
            const cantRev = parseFloat(mov.cantidad) || 0;
            if (mov.articulo_numero && cantRev > 0) {
                await client.query(`
                    UPDATE public.stock_real_consolidado
                    SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                        ultima_actualizacion = NOW()
                    WHERE articulo_numero = $2 OR codigo_barras = $2
                `, [cantRev, mov.articulo_numero]);
            }
        }
        await client.query(`
            UPDATE public.presupuestos_detalles
            SET cantidad = COALESCE(cantidad_original, cantidad),
                cantidad_original = NULL
            WHERE id_presupuesto = $1 AND cantidad_original IS NOT NULL
        `, [p.id]);

        // 3. Devolver presupuesto al pool de pendientes (preservando estado 'Orden de Retiro' si aplica)
        await client.query(
            `UPDATE public.presupuestos 
             SET id_ruta = NULL,
                 estado = CASE WHEN tipo_comprobante = 'Orden de Retiro' THEN 'Orden de Retiro' ELSE estado END,
                 estado_logistico = 'PENDIENTE_ASIGNAR',
                 secuencia = 'Pedido_Listo',
                 orden_entrega = NULL,
                 fecha_asignacion_ruta = NULL,
                 motivo_no_entrega = $1,
                 fecha_actualizacion = NOW()
             WHERE id = $2`,
            [motivo, p.id]
        );
        console.log(`[MOVIL-INCIDENCIA] ✅ ${esOrdenRetiro ? 'Orden de Retiro' : 'Presupuesto'} #${p.id} desvinculado de la ruta y retornado a pendientes.`);

        await client.query('COMMIT');

        // 4. Intentar actualizar Supabase B2B si es un pedido mapeado
        const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
        const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;
        if (!esOrdenRetiro && SUPABASE_URL && SUPABASE_KEY) {
            const mappingRes = await req.db.query(
                'SELECT supabase_pedido_id FROM public.b2b_pedidos_mapeo WHERE local_presupuesto_id = $1 LIMIT 1',
                [p.id]
            );
            if (mappingRes.rowCount > 0) {
                const uuid = mappingRes.rows[0].supabase_pedido_id;
                try {
                    const url = `${SUPABASE_URL}/rest/v1/clientes_b2b_pedidos_cabecera?id=eq.${uuid}`;
                    await fetch(url, {
                        method: 'PATCH',
                        headers: {
                            'apikey': SUPABASE_KEY,
                            'Authorization': `Bearer ${SUPABASE_KEY}`,
                            'Content-Type': 'application/json',
                            'Prefer': 'return=minimal'
                        },
                        body: JSON.stringify({
                            estado: 'Listo para Entregar',
                            updated_at: new Date().toISOString()
                        })
                    });
                    console.log(`[MOVIL-INCIDENCIA] ☁️ [Supabase] Pedido B2B ${uuid} actualizado a 'Listo para Entregar'.`);
                } catch (supabaseErr) {
                    console.error('[MOVIL-INCIDENCIA] ⚠️ No se pudo actualizar Supabase, se resolverá en el sync daemon:', supabaseErr.message);
                }
            }
        }

        res.json({
            success: true,
            message: esOrdenRetiro
                ? 'Incidencia registrada con éxito. Retiro retornado a pendientes.'
                : 'Incidencia registrada con éxito. Pedido retornado a pendientes.'
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ [MOVIL] Error al registrar incidencia:', error);
        res.status(500).json({ success: false, error: 'Error al registrar incidencia', message: error.message });
    } finally {
        client.release();
    }
});


async function enviarNotificacionEmail(toEmail, clientName, pedidoId, items, base64Remito, base64Bulto, emailService, entregaTerceroInfo = null) {
    const esTercero = Boolean(entregaTerceroInfo?.entregadoATercero && entregaTerceroInfo?.receptorNombre);
    const datosDetalle = [
        { label: 'Pedido Nro', value: `#${pedidoId}` },
        { label: 'Estado de Entrega', value: esTercero ? 'Entregado a vecino / comercio cercano' : 'Entregado por chofer' }
    ];
    if (esTercero) {
        datosDetalle.push({ label: 'Recibió', value: String(entregaTerceroInfo.receptorNombre) });
        if (entregaTerceroInfo.terceroLugarReferencia) {
            datosDetalle.push({ label: 'Lugar / Referencia', value: String(entregaTerceroInfo.terceroLugarReferencia) });
        }
        if (entregaTerceroInfo.terceroTelefono) {
            datosDetalle.push({ label: 'Teléfono de contacto', value: String(entregaTerceroInfo.terceroTelefono) });
        }
    }
    datosDetalle.push({
        label: 'Detalle de Productos',
        value: items.map(item => `• ${parseFloat(item.cantidad)} u. - ${item.descripcion}`).join('<br>')
    });

    let mensajePrincipal = `Su pedido #${pedidoId} ha sido entregado exitosamente por nuestro chofer.`;
    if (esTercero) {
        const lugarTxt = entregaTerceroInfo.terceroLugarReferencia ? ` en ${entregaTerceroInfo.terceroLugarReferencia}` : '';
        const telTxt = entregaTerceroInfo.terceroTelefono ? ` (Tel: ${entregaTerceroInfo.terceroTelefono})` : '';
        mensajePrincipal = `Su pedido #${pedidoId} fue entregado a ${entregaTerceroInfo.receptorNombre}${lugarTxt}${telTxt}.`;
    }

    const htmlBody = emailService.obtenerPlantillaHtml({
        titulo: 'Confirmación de Entrega - LAMDA',
        clienteNombre: clientName,
        mensajePrincipal,
        datosDetalle,
        piePagina: 'Este es un mensaje automático enviado por el departamento de logística de LAMDA.',
        mostrarTransferencia: false
    });

    const attachments = [];
    if (base64Remito) {
        attachments.push({
            filename: `remito_${pedidoId}.jpg`,
            content: Buffer.from(base64Remito.replace(/^data:image\/\w+;base64,/, ""), 'base64'),
            contentType: 'image/jpeg'
        });
    }
    if (base64Bulto) {
        attachments.push({
            filename: `foto_bulto_${pedidoId}.jpg`,
            content: Buffer.from(base64Bulto.replace(/^data:image\/\w+;base64,/, ""), 'base64'),
            contentType: 'image/jpeg'
        });
    }

    await emailService.enviarEmail({
        to: toEmail,
        subject: `Confirmación de Entrega - Pedido #${pedidoId}`,
        htmlBody,
        attachments
    });
    console.log(`[NOTI-BG] ✅ Notificación enviada por Email a: ${toEmail}`);
}

/**
 * @route POST /api/logistica/movil/entregas/confirmar
 * @desc Confirmar entrega de un pedido (rápida o detallada)
 * @access Privado (requiere token)
 */
router.post('/entregas/confirmar', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta POST /entregas/confirmar - Confirmando entrega');

    try {
        const {
            id_presupuesto,
            tipo_confirmacion, // 'rapida' o 'detallada'
            receptor_nombre,
            receptor_dni,
            observaciones,
            foto_remito_url,
            foto_bulto_url,
            foto_entrega,
            firma_digital,
            latitud,
            longitud,
            articulos_checklist, // Array de { codigo_barras, confirmado: boolean }
            nuevo_estado,
            notificar_cliente,
            entregado_en_alternativo,
            entregado_a_tercero,
            tercero_vinculo,
            tercero_referencia_lugar,
            tercero_telefono,
            cajas_entregadas_ahora,
            cajas_a_entregar
        } = req.body;
        const esTerceroConfirm = entregado_a_tercero === true || entregado_a_tercero === 'true';
        const receptorConfirmNorm = receptor_nombre ? String(receptor_nombre).trim() : '';
        const terceroRefConfirmNorm = tercero_referencia_lugar ? String(tercero_referencia_lugar).trim() : '';
        const terceroTelConfirmNorm = tercero_telefono ? String(tercero_telefono).trim() : '';
        const terceroVinculoConfirmNorm = tercero_vinculo ? String(tercero_vinculo).trim() : '';

        if (esIdPoolOrden(id_presupuesto)) {
            const pmId = parsearIdPoolOrden(id_presupuesto);
            const ordInfoRes = await req.db.query(
                `SELECT id, campana_id FROM public.pool_ordenes WHERE id = $1::bigint LIMIT 1`,
                [pmId]
            );
            if (ordInfoRes.rowCount === 0) {
                return res.status(404).json({ success: false, error: 'Orden de Pool Mayorista no encontrada' });
            }
            const campanaIdPm = Number(ordInfoRes.rows[0].campana_id);

            let fotoEntregaArchivoId = null;
            let fotoEntregaUrl = null;
            if (foto_entrega && typeof foto_entrega === 'string') {
                const base64Clean = foto_entrega.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '').trim();
                if (base64Clean) {
                    const imgBuf = Buffer.from(base64Clean, 'base64');
                    const savedArch = await guardarArchivoPool({
                        db: req.db,
                        file: { buffer: imgBuf, originalname: `entrega_pm_${pmId}.jpg` },
                        categoria: 'FOTO_ENTREGA_LOCAL',
                        campanaId: campanaIdPm,
                        ordenId: pmId,
                        actorTipo: 'LAMDA_CHOFER',
                        actorLabel: req.user?.usuario || 'Chofer Móvil'
                    });
                    fotoEntregaArchivoId = savedArch.id;
                    fotoEntregaUrl = `/api/public/pool/media/${savedArch.archivo_uid}`;
                }
            }

            const clientPm = await req.db.connect();
            let ordenActPm = null;
            try {
                await clientPm.query('BEGIN');
                ordenActPm = await confirmarEntregaPoolOrden(clientPm, {
                    ordenId: pmId,
                    cajasEntregadasAhora: cajas_entregadas_ahora ?? cajas_a_entregar ?? null,
                    receptorNombre: receptorConfirmNorm || receptor_nombre,
                    receptorDni: receptor_dni,
                    observaciones,
                    latitud,
                    longitud,
                    fotoEntregaArchivoId,
                    fotoEntregaUrl,
                    choferUsuarioId: req.user?.id || null
                });
                await clientPm.query('COMMIT');
            } catch (errPm) {
                await clientPm.query('ROLLBACK');
                const status = errPm.statusCode || 500;
                return res.status(status).json({ success: false, error: errPm.message });
            } finally {
                clientPm.release();
            }

            return res.json({
                success: true,
                id_presupuesto,
                estado_logistico: ordenActPm.estado_logistico_lamda,
                estado_orden: ordenActPm.estado,
                cajas_entregadas: Number(ordenActPm.cajas_entregadas || 0),
                cajas_aprobadas_qc: Number(ordenActPm.cajas_aprobadas_qc || 0),
                cajas_cuarentena_qc: Number(ordenActPm.cajas_cuarentena_qc || 0),
                hito_tracking_actual: 7,
                foto_entrega_url: ordenActPm.foto_entrega_url || fotoEntregaUrl || null,
                message: 'Entrega Pool Mayorista confirmada y sincronizada con tracking del cliente.'
            });
        }

        if (esIdNodoLocal(id_presupuesto)) {
            const nlId = parsearIdNodoLocal(id_presupuesto);
            let fotoEntregaUrl = null;
            if (foto_entrega) {
                const nodoQ = await req.db.query(
                    `SELECT nodo_id FROM public.nodos_pedidos_vecinos WHERE id = $1 LIMIT 1`,
                    [nlId]
                );
                if (nodoQ.rowCount === 0) {
                    return res.status(404).json({ success: false, error: 'Pedido de Nodo Local no encontrado' });
                }
                const savedFoto = await guardarFotoEntregaNodo({
                    nodoId: nodoQ.rows[0].nodo_id,
                    pedidoId: nlId,
                    base64Data: foto_entrega
                });
                fotoEntregaUrl = savedFoto.foto_url;
            }
            const clientNl = await req.db.connect();
            let infoEntregaNl = null;
            try {
                await clientNl.query('BEGIN');
                infoEntregaNl = await confirmarEntregaNodoLocal(clientNl, {
                    pedidoId: nlId,
                    receptorNombre: receptorConfirmNorm || receptor_nombre,
                    receptorDni: receptor_dni,
                    observaciones,
                    latitud,
                    longitud,
                    entregadoEnAlternativo: Boolean(entregado_en_alternativo),
                    entregadoATercero: esTerceroConfirm,
                    terceroVinculo: terceroVinculoConfirmNorm || null,
                    terceroLugarReferencia: terceroRefConfirmNorm || null,
                    terceroTelefono: terceroTelConfirmNorm || null,
                    fotoEntregaUrl
                });
                await clientNl.query('COMMIT');
            } catch (errNl) {
                await clientNl.query('ROLLBACK');
                if (fotoEntregaUrl) await eliminarFotoEntregaNodoPorUrl(fotoEntregaUrl).catch(() => {});
                const status = errNl.statusCode || 500;
                return res.status(status).json({ success: false, error: errNl.message });
            } finally {
                clientNl.release();
            }

            if (notificar_cliente === true && infoEntregaNl?.vecino_telefono) {
                setImmediate(async () => {
                    try {
                        const tInfo = infoEntregaNl.entrega_tercero || null;
                        const msg = construirMensajeEntregaNodoLocal({
                            nombreMarca: infoEntregaNl.nodo_nombre_marca,
                            codigoPedido: infoEntregaNl.codigo_pedido,
                            vecinoNombre: infoEntregaNl.vecino_nombre,
                            entregadoEnAlternativo: Boolean(infoEntregaNl.entregado_en_alternativo),
                            aliasAlternativo: infoEntregaNl.entrega_alternativa_alias || '',
                            entregadoATercero: Boolean(infoEntregaNl.entregado_a_tercero),
                            receptorNombre: tInfo?.nombre || '',
                            terceroLugarReferencia: tInfo?.lugar_referencia || '',
                            terceroTelefono: tInfo?.telefono || ''
                        });
                        await despacharWhatsAppMarcaBlancaNodoLocal({
                            telefono: infoEntregaNl.vecino_telefono,
                            mensaje: msg
                        });
                    } catch (errWa) {
                        console.warn(`[MOVIL] ⚠️ Error enviando WhatsApp de entrega NL-${nlId}:`, errWa.message);
                    }
                });
            }

            return res.json({
                success: true,
                id_presupuesto,
                estado_logistico: 'ENTREGADO',
                hito_tracking_actual: 6,
                data: infoEntregaNl,
                message: 'Entrega de Nodo Local confirmada correctamente'
            });
        }

        console.log('[MOVIL] Confirmando entrega:', {
            id_presupuesto,
            tipo_confirmacion,
            receptor_nombre,
            nuevo_estado
        });

        const client = await req.db.connect();

        try {
            await client.query('BEGIN');

            const presRes = await client.query(
                `SELECT id, id_cliente, tipo_comprobante, estado, estado_logistico FROM public.presupuestos WHERE id = $1 FOR UPDATE`,
                [id_presupuesto]
            );
            if (presRes.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Comprobante no encontrado.' });
            }
            const presRow = presRes.rows[0];
            const esOrdenRetiroBD = presRow.tipo_comprobante === 'Orden de Retiro' || presRow.estado === 'Orden de Retiro';

            // Determinar estado final (Blindaje server-side: una Orden de Retiro jamás puede quedar en ENTREGADO)
            const estadoSolicitado = nuevo_estado || (esOrdenRetiroBD ? 'RETIRADO' : 'ENTREGADO');
            const esRechazo = estadoSolicitado === 'RECHAZADO';
            const estadoFinal = (!esRechazo && esOrdenRetiroBD) ? 'RETIRADO' : estadoSolicitado;
            const secuenciaFinal = esRechazo ? 'Rechazado' : (estadoFinal === 'RETIRADO' ? 'Retirado' : 'Entregado');
            const estadoComercial = esRechazo
                ? (esOrdenRetiroBD ? 'Orden de Retiro' : 'Presupuesto/Orden')
                : (estadoFinal === 'RETIRADO' ? 'Retirado' : 'Entregado');

            // 1. Actualizar presupuesto
            // IMPORTANTE: Si es RECHAZADO no marcar como Entregado ni sumar a stock_mantenimiento (volverá a Pedido_Listo al cerrar ruta)
            await client.query(
                `UPDATE presupuestos 
                 SET secuencia = $2,
                     estado = $3,
                     estado_logistico = $4,
                     motivo_no_entrega = CASE WHEN $5 = true THEN motivo_no_entrega ELSE NULL END,
                     fecha_entrega_real = CASE WHEN $5 = true THEN fecha_entrega_real ELSE NOW() END,
                     fecha_actualizacion = NOW()
                 WHERE id = $1`,
                [id_presupuesto, secuenciaFinal, estadoComercial, estadoFinal, esRechazo]
            );

            console.log(`[MOVIL] ✅ Presupuesto actualizado a ${estadoFinal}`);
            console.log(`[MOVIL] ✅ Estado comercial: ${estadoComercial}`);
            console.log('[MOVIL] ✅ Fecha actualización sincronizada para Google Sheets');

            // 2. Insertar evento de entrega/retiro (si es confirmación detallada)
            if (tipo_confirmacion === 'detallada' || esTerceroConfirm) {
                const tipoEventoDetallado = esRechazo
                    ? 'INCIDENCIA'
                    : (estadoFinal === 'RETIRADO' ? 'RETIRO' : (esTerceroConfirm ? 'ENTREGA_TERCERO' : 'ENTREGA'));
                await client.query(
                    `INSERT INTO entregas_eventos 
                     (id_presupuesto, receptor_nombre, receptor_vinculo, dni_receptor,
                      foto_conformidad_url, latitud_confirmacion, longitud_confirmacion,
                      firma_digital, fecha_entrega, observaciones, tipo_evento,
                      entregado_a_tercero, tercero_referencia_lugar, tercero_telefono)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10, $11, $12, $13)`,
                    [
                        id_presupuesto,
                        receptorConfirmNorm || receptor_nombre || null,
                        estadoFinal === 'RETIRADO'
                            ? 'Retiro en Cliente'
                            : (esTerceroConfirm ? (terceroVinculoConfirmNorm || 'Vecino / Comercio cercano') : 'Cliente'),
                        receptor_dni || null,
                        foto_remito_url || null,
                        latitud || null,
                        longitud || null,
                        firma_digital || null,
                        foto_bulto_url ? `Foto bulto: ${foto_bulto_url}` : (observaciones || null),
                        tipoEventoDetallado,
                        esTerceroConfirm,
                        esTerceroConfirm ? (terceroRefConfirmNorm || null) : null,
                        esTerceroConfirm && terceroTelConfirmNorm ? terceroTelConfirmNorm : null
                    ]
                );

                console.log(`[MOVIL] ✅ Evento ${tipoEventoDetallado} registrado`);
            }

            await client.query('COMMIT');

            if (!esRechazo && !esOrdenRetiroBD && estadoFinal !== 'RETIRADO') {
                try {
                    const { sincronizarCambioSecuenciaDesdeLamda } = require('../../produccion/services/nodosBarrialesService');
                    sincronizarCambioSecuenciaDesdeLamda([String(id_presupuesto)], 'Entregado').catch(errN => {
                        console.warn('⚠️ [MOVIL] Advertencia sincronizando despacho de Nodo Barrial:', errN.message);
                    });
                } catch (_) {}
            }

            let resultadoWaRetiro = { enviado: false, destinatarios: [], errores: [] };
            const debeNotificarRetiroCom = notificar_cliente !== false && notificar_cliente !== 'false';
            if (!esRechazo && estadoFinal === 'RETIRADO' && debeNotificarRetiroCom) {
                resultadoWaRetiro = await enviarAvisoWhatsAppOrdenRetiroComercial(req.db, id_presupuesto);
            }

            let sobresEfectivoPendientes = [];
            if (!esRechazo && presRow.id_cliente) {
                try {
                    await PagosEfectivoService.sincronizarConSupabase({ force: false, timeoutMs: 2000 }).catch(() => {});
                    await acoplarSobresPreparadosARutasActivas(req.db).catch(() => {});
                    sobresEfectivoPendientes = await obtenerSobresPendientesCliente(req.db, presRow.id_cliente, {
                        incluirPendienteEnsobrado: true
                    });
                } catch (_) {}
            }

            console.log(`[MOVIL] ✅ ${estadoFinal === 'RETIRADO' ? 'Retiro confirmado' : 'Entrega confirmada'} exitosamente`);

            res.json({
                success: true,
                estado_logistico: estadoFinal,
                whatsapp_enviado: resultadoWaRetiro.enviado,
                destinatarios: resultadoWaRetiro.destinatarios,
                whatsapp_errores: resultadoWaRetiro.errores,
                sobresEfectivoPendientes,
                message: estadoFinal === 'RETIRADO' ? 'Retiro confirmado correctamente' : 'Entrega confirmada correctamente'
            });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('❌ [MOVIL] Error al confirmar entrega:', error);
        res.status(500).json({
            success: false,
            error: 'Error al confirmar entrega',
            message: error.message
        });
    }
});

/**
 * =========================================================
 * ENDPOINTS FASE 3: RETIROS DE MANTENIMIENTO
 * =========================================================
 */

/**
 * @route POST /api/logistica/movil/retiros/:id/validar
 * @desc El Chofer confirma la lectura e integración del retiro a su camioneta
 */
router.post('/retiros/:id/validar', async (req, res) => {
    try {
        const { id } = req.params;
        const client = await req.db.connect();
        try {
            await client.query('BEGIN');
            
            // Verificamos que esté en PENDIENTE_VALIDACION (PWA ya hecha)
            const getOrden = await client.query(`SELECT id, estado_logistico FROM ordenes_tratamiento WHERE id = $1 FOR UPDATE`, [id]);
            if (getOrden.rowCount === 0) throw new Error('Orden no encontrada');
            
            let choferNombre = req.body?.chofer_nombre || null;
            if (!choferNombre) {
                try {
                    const choferId = extraerChoferIdDeRequest(req);
                    if (choferId) {
                        const uRes = await client.query('SELECT nombre_completo FROM usuarios WHERE id = $1', [choferId]);
                        if (uRes.rows.length > 0) choferNombre = uRes.rows[0].nombre_completo;
                    }
                } catch(e) {}
            }

            await client.query(`
                UPDATE ordenes_tratamiento 
                SET estado_logistico = 'EN_CAMINO', 
                    motivo_no_entrega = NULL,
                    fecha_validacion_chofer = NOW(),
                    chofer_nombre = COALESCE($2, chofer_nombre)
                WHERE id = $1
            `, [id, choferNombre]);
            
            await client.query('COMMIT');

            let resultadoWa = { enviado: false, destinatarios: [], errores: [] };
            const notificar = req.body?.notificar;
            if (notificar !== false && notificar !== 'false') {
                resultadoWa = await enviarAvisoWhatsAppRetiroTratamiento(req.db, id);
            }

            res.json({
                success: true,
                message: 'Validación exitosa (EN_CAMINO)',
                whatsapp_enviado: resultadoWa.enviado,
                destinatarios: resultadoWa.destinatarios,
                whatsapp_errores: resultadoWa.errores
            });
        } catch(err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('❌ [MOVIL] Error Validar Retiro:', error);
        res.status(500).json({ success: false, error: 'Error al validar retiro' });
    }
});

/**
 * @route POST /api/logistica/movil/retiros/en-ruta
 * @desc Carga directa de un Retiro / Devolución en mano durante la Hoja de Ruta activa
 *       reutilizando exactamente `ordenes_tratamiento` + `ordenes_tratamiento_detalles` (estado_logistico = 'EN_CAMINO').
 * @access Privado (requiere token)
 */
router.post('/retiros/en-ruta', async (req, res) => {
    try {
        const choferId = extraerChoferIdDeRequest(req);
        if (!choferId) {
            return res.status(401).json({
                success: false,
                error: req.headers.authorization ? 'Token inválido' : 'Token no proporcionado'
            });
        }

        const {
            id_ruta,
            id_cliente,
            id_domicilio_entrega,
            descripcion_externa,
            kilos,
            bultos,
            tipo_bulto,
            motivo,
            responsable_nombre,
            responsable_apellido,
            responsable_cargo,
            responsable_celular,
            chofer_nombre,
            fecha_evento
        } = req.body || {};

        const valEtiq = validarDatosEtiqueta(req.body || {});
        if (!valEtiq.ok) {
            return res.status(400).json({ success: false, error: valEtiq.error });
        }

        const rutaIdNum = parseInt(id_ruta, 10);
        const clienteIdNum = parseInt(id_cliente, 10);
        const kilosVal = parseFloat(String(kilos ?? '').replace(',', '.'));
        const bultosVal = parseInt(bultos, 10);
        const descLimpia = String(descripcion_externa || '').trim();
        const motivoLimpio = String(motivo || '').trim();
        const respNombre = String(responsable_nombre || '').trim();

        if (!rutaIdNum || isNaN(rutaIdNum)) {
            return res.status(400).json({ success: false, error: 'Se requiere una Hoja de Ruta activa válida.' });
        }
        if (!clienteIdNum || isNaN(clienteIdNum)) {
            return res.status(400).json({ success: false, error: 'Debe seleccionar un cliente válido.' });
        }
        if (!respNombre) {
            return res.status(400).json({ success: false, error: 'El Nombre del Responsable es obligatorio para la trazabilidad.' });
        }
        if (!descLimpia) {
            return res.status(400).json({ success: false, error: 'La descripción del artículo es obligatoria.' });
        }
        if (isNaN(kilosVal) || kilosVal <= 0) {
            return res.status(400).json({ success: false, error: 'Los Kilos deben ser un número mayor a 0.' });
        }
        if (isNaN(bultosVal) || bultosVal < 1) {
            return res.status(400).json({ success: false, error: 'La cantidad de Bultos debe ser un entero mayor o igual a 1.' });
        }
        if (!motivoLimpio) {
            return res.status(400).json({ success: false, error: 'El motivo a tratar es obligatorio.' });
        }

        const client = await req.db.connect();
        try {
            await client.query('BEGIN');

            const rutaCheck = await client.query(`
                SELECT id, estado, en_pausa, id_chofer
                FROM rutas
                WHERE id = $1
                FOR UPDATE
            `, [rutaIdNum]);

            if (rutaCheck.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, error: 'Hoja de Ruta no encontrada.' });
            }
            const rutaRow = rutaCheck.rows[0];
            if (!['EN_CAMINO', 'ARMANDO'].includes(rutaRow.estado)) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: 'No se pueden cargar retiros en una Hoja de Ruta ya finalizada.' });
            }
            if (rutaRow.en_pausa) {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, error: 'La ruta está en pausa. Reanudala antes de cargar un retiro.' });
            }

            let choferNombreFinal = String(chofer_nombre || '').trim();
            if (!choferNombreFinal) {
                const uRes = await client.query('SELECT nombre_completo FROM usuarios WHERE id = $1', [choferId]);
                choferNombreFinal = uRes.rows[0]?.nombre_completo || 'Chofer Móvil';
            }

            let domicilioIdFinal = id_domicilio_entrega ? parseInt(id_domicilio_entrega, 10) : null;
            if (!domicilioIdFinal || isNaN(domicilioIdFinal)) {
                const domRes = await client.query(`
                    SELECT cd.id
                    FROM clientes_domicilios cd
                    JOIN clientes c ON cd.id_cliente = c.id
                    WHERE c.cliente_id = $1 AND cd.activo = true
                    ORDER BY cd.es_predeterminado DESC, cd.id ASC
                    LIMIT 1
                `, [clienteIdNum]);
                domicilioIdFinal = domRes.rows[0]?.id || null;
            }

            // Heredar orden de entrega si el cliente ya está en esta ruta; si no, agregar al final
            const ordRes = await client.query(`
                SELECT COALESCE(
                    (SELECT MIN(orden_entrega) FROM presupuestos WHERE id_ruta = $1 AND id_cliente::text = $2::text),
                    (SELECT COALESCE(MAX(orden_entrega), 0) + 1 FROM presupuestos WHERE id_ruta = $1),
                    999
                ) AS orden_calc
            `, [rutaIdNum, clienteIdNum]);
            const ordenEntregaCalc = parseInt(ordRes.rows[0]?.orden_calc, 10) || 999;

            const qrHash = crypto.randomBytes(32).toString('hex');

            const insOrden = await client.query(`
                INSERT INTO ordenes_tratamiento (
                    id_cliente,
                    id_ruta,
                    id_chofer,
                    id_domicilio_entrega,
                    codigo_qr_hash,
                    estado_logistico,
                    fecha_creacion,
                    fecha_validacion_chofer,
                    orden_entrega,
                    responsable_nombre,
                    responsable_apellido,
                    responsable_cargo,
                    responsable_celular,
                    chofer_nombre
                ) VALUES (
                    $1, $2, $3, $4, $5, 'EN_CAMINO', NOW(), COALESCE($6::timestamp, NOW()), $7, $8, $9, $10, $11, $12
                )
                RETURNING id, codigo_qr_hash, estado_logistico
            `, [
                clienteIdNum,
                rutaIdNum,
                choferId,
                domicilioIdFinal,
                qrHash,
                fecha_evento || null,
                ordenEntregaCalc,
                respNombre,
                String(responsable_apellido || '').trim() || null,
                String(responsable_cargo || '').trim() || null,
                String(responsable_celular || '').trim() || null,
                choferNombreFinal
            ]);

            const nuevaOrden = insOrden.rows[0];

            await client.query(`
                INSERT INTO ordenes_tratamiento_detalles (
                    id_orden_tratamiento,
                    articulo_numero,
                    descripcion_externa,
                    kilos,
                    bultos,
                    tipo_bulto,
                    motivo,
                    codigo_articulo_informado,
                    numero_lote_informado,
                    sin_datos_etiqueta,
                    motivo_sin_etiqueta
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            `, [
                nuevaOrden.id,
                valEtiq.codigo_articulo_informado || null,
                descLimpia,
                kilosVal,
                bultosVal,
                String(tipo_bulto || 'Bolsa').trim() || 'Bolsa',
                motivoLimpio,
                valEtiq.codigo_articulo_informado,
                valEtiq.numero_lote_informado,
                valEtiq.sin_datos_etiqueta,
                valEtiq.motivo_sin_etiqueta
            ]);

            if (responsable_celular) {
                await vincularContactoRetiroEnClienteBunker(client, {
                    idCliente: clienteIdNum,
                    nombre: respNombre,
                    apellido: responsable_apellido,
                    cargo: responsable_cargo,
                    celular: responsable_celular,
                    origen: 'CHECKIN_CHOFER_RUTA'
                });
            }

            await sincronizarParadasFisicasEnRuta(client, rutaIdNum);

            await client.query('COMMIT');
            console.log(`📦 [MOVIL] Retiro en ruta RT-${nuevaOrden.id} creado en EN_CAMINO | Ruta #${rutaIdNum} | Cliente #${clienteIdNum} | ${kilosVal} kg / ${bultosVal} bulto(s)`);

            let resultadoWa = { enviado: false, destinatarios: [], errores: [] };
            const notificar = req.body?.notificar;
            if (notificar !== false && notificar !== 'false') {
                resultadoWa = await enviarAvisoWhatsAppRetiroTratamiento(req.db, nuevaOrden.id);
            }

            res.status(201).json({
                success: true,
                message: `Retiro RT-${nuevaOrden.id} cargado en la Hoja de Ruta.`,
                whatsapp_enviado: resultadoWa.enviado,
                destinatarios: resultadoWa.destinatarios,
                whatsapp_errores: resultadoWa.errores,
                data: {
                    id_orden: nuevaOrden.id,
                    hash: nuevaOrden.codigo_qr_hash,
                    estado_logistico: nuevaOrden.estado_logistico
                }
            });
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('❌ [MOVIL] Error creando retiro en ruta:', error);
        res.status(500).json({ success: false, error: error.message || 'Error al registrar retiro en ruta.' });
    }
});

/**
 * @route POST /api/logistica/movil/retiros/:id/contingencia
 * @desc El Chofer carga a mano los datos saltándose el pre-checkin del cliente
 */
router.post('/retiros/:id/contingencia', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            descripcion_externa, kilos, bultos, tipo_bulto, motivo,
            responsable_nombre, responsable_apellido, responsable_cargo, responsable_celular
        } = req.body;
        if (!kilos || !bultos) return res.status(400).json({ success: false, error: 'Kilos y Bultos son obligatorios' });
        const valEtiq = validarDatosEtiqueta(req.body || {});

        const client = await req.db.connect();
        try {
            await client.query('BEGIN');
            await client.query('DELETE FROM public.ordenes_tratamiento_detalles WHERE id_orden_tratamiento = $1', [id]);
            await client.query(`
                INSERT INTO ordenes_tratamiento_detalles (
                    id_orden_tratamiento, articulo_numero, descripcion_externa, kilos, bultos, tipo_bulto, motivo,
                    codigo_articulo_informado, numero_lote_informado, sin_datos_etiqueta, motivo_sin_etiqueta
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            `, [
                id,
                valEtiq.ok ? valEtiq.codigo_articulo_informado : null,
                descripcion_externa,
                kilos,
                bultos,
                String(tipo_bulto || 'Bolsa').trim() || 'Bolsa',
                motivo || 'Retiro Mantenimiento (Carga Manual)',
                valEtiq.ok ? valEtiq.codigo_articulo_informado : null,
                valEtiq.ok ? valEtiq.numero_lote_informado : null,
                valEtiq.ok ? valEtiq.sin_datos_etiqueta : false,
                valEtiq.ok ? valEtiq.motivo_sin_etiqueta : null
            ]);

            const ordUpd = await client.query(`
                UPDATE ordenes_tratamiento 
                SET estado_logistico = 'EN_CAMINO',
                    motivo_no_entrega = NULL,
                    fecha_validacion_chofer = NOW(),
                    responsable_nombre = COALESCE(NULLIF($2, ''), responsable_nombre),
                    responsable_apellido = COALESCE(NULLIF($3, ''), responsable_apellido),
                    responsable_cargo = COALESCE(NULLIF($4, ''), responsable_cargo),
                    responsable_celular = COALESCE(NULLIF($5, ''), responsable_celular)
                WHERE id = $1
                RETURNING id_cliente
            `, [
                id,
                String(responsable_nombre || '').trim(),
                String(responsable_apellido || '').trim(),
                String(responsable_cargo || '').trim(),
                String(responsable_celular || '').trim()
            ]);

            if (responsable_celular && ordUpd.rows[0]?.id_cliente) {
                await vincularContactoRetiroEnClienteBunker(client, {
                    idCliente: ordUpd.rows[0].id_cliente,
                    nombre: responsable_nombre,
                    apellido: responsable_apellido,
                    cargo: responsable_cargo,
                    celular: responsable_celular,
                    origen: 'CHECKIN_CHOFER'
                });
            }
            
            await client.query('COMMIT');

            let resultadoWa = { enviado: false, destinatarios: [], errores: [] };
            const notificar = req.body?.notificar;
            if (notificar !== false && notificar !== 'false') {
                resultadoWa = await enviarAvisoWhatsAppRetiroTratamiento(req.db, id);
            }

            res.json({
                success: true,
                message: 'Carga manual de contingencia exitosa',
                whatsapp_enviado: resultadoWa.enviado,
                destinatarios: resultadoWa.destinatarios,
                whatsapp_errores: resultadoWa.errores
            });
        } catch(err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('❌ [MOVIL] Error Contingencia Retiro:', error);
        res.status(500).json({ success: false, error: 'Error Contingencia' });
    }
});

/**
 * @route POST /api/logistica/movil/retiros/:id/entregar
 * @desc El Chofer confirma la entrega al cliente del tratamiento completado, cerrando el ciclo.
 */
router.post('/retiros/:id/entregar', async (req, res) => {
    try {
        const { id } = req.params;
        const { firma_digital, receptor_nombre } = req.body;
        
        const client = await req.db.connect();
        try {
            await client.query('BEGIN');
            
            const getOrden = await client.query(`SELECT id, estado_logistico, estado_tratamiento FROM ordenes_tratamiento WHERE id = $1 FOR UPDATE`, [id]);
            if (getOrden.rowCount === 0) throw new Error('Orden no encontrada');
            
            if (getOrden.rows[0].estado_tratamiento !== 'COMPLETADO') {
                throw new Error('La orden de tratamiento aún no ha sido completada en planta.');
            }

            // Cambiamos a ENTREGADO
            await client.query(`
                UPDATE ordenes_tratamiento 
                SET estado_logistico = 'ENTREGADO', 
                    responsable_nombre = COALESCE($2, responsable_nombre)
                WHERE id = $1
            `, [id, receptor_nombre]);

            if (firma_digital) {
                // Registrar evento de entrega para historial/pdf
                await client.query(
                    `INSERT INTO entregas_eventos 
                     (id_orden_tratamiento, receptor_nombre, firma_digital, fecha_entrega, observaciones)
                     VALUES ($1, $2, $3, NOW(), 'Entrega Tratamiento Terminada')`,
                    [id, receptor_nombre, firma_digital]
                );
            }
            
            await client.query('COMMIT');
            res.json({ success: true, message: 'Entrega de tratamiento registrada exitosamente.' });
        } catch(err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('❌ [MOVIL] Error en entregar tratamiento:', error);
        res.status(500).json({ success: false, error: 'Error al registrar entrega.' });
    }
});


/**
 * @route POST /api/logistica/movil/rutas/finalizar
 * @desc Finalizar ruta del día
 * @access Privado (requiere token)
 */
router.post('/rutas/finalizar', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta POST /rutas/finalizar - Finalizando ruta');

    try {
        const choferId = extraerChoferIdDeRequest(req);
        if (!choferId) {
            return res.status(401).json({
                success: false,
                error: req.headers.authorization ? 'Token inválido' : 'Token no proporcionado'
            });
        }

        const rutaIdSolicitada = parseInt(req.body?.id_ruta || req.body?.ruta_id, 10) || null;
        console.log('[MOVIL] Finalizando ruta del chofer ID:', choferId, 'Ruta ID solicitada:', rutaIdSolicitada);

        // Buscar ruta activa (soporta estado EN_CAMINO o ARMANDO si se completaron todas las paradas sin pulsar Iniciar Ruta)
        let rutaResult;
        if (rutaIdSolicitada) {
            rutaResult = await req.db.query(`
                SELECT id, nombre_ruta, estado
                FROM rutas
                WHERE id = $1
                  AND estado IN ('EN_CAMINO', 'ARMANDO')
                LIMIT 1
            `, [rutaIdSolicitada]);
        }

        if (!rutaResult || rutaResult.rows.length === 0) {
            const rutaQuery = `
                SELECT id, nombre_ruta, estado
                FROM rutas
                WHERE id_chofer = $1 
                  AND estado IN ('EN_CAMINO', 'ARMANDO')
                ORDER BY CASE WHEN estado = 'EN_CAMINO' THEN 0 ELSE 1 END, id DESC
                LIMIT 1
            `;
            rutaResult = await req.db.query(rutaQuery, [choferId]);
        }

        if (rutaResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'No hay ruta activa para finalizar'
            });
        }

        const ruta = rutaResult.rows[0];

        const client = await req.db.connect();

        try {
            await client.query('BEGIN');

            // Blindaje anti-doble-clic: bloquear la fila de la ruta activa dentro de la transacción
            const lockRuta = await client.query(`
                SELECT id, estado
                FROM rutas
                WHERE id = $1
                  AND estado IN ('EN_CAMINO', 'ARMANDO')
                FOR UPDATE
            `, [ruta.id]);

            if (lockRuta.rowCount === 0) {
                await client.query('ROLLBACK');
                return res.status(409).json({
                    success: false,
                    error: 'Esta Hoja de Ruta ya fue finalizada previamente.'
                });
            }

            // 1. Verificar pedidos pendientes
            const pendientesQuery = `
                SELECT COUNT(*) as pendientes
                FROM presupuestos
                WHERE id_ruta = $1
                  AND estado_logistico != 'ENTREGADO'
                  AND estado_logistico != 'RETIRADO'
            `;

            const pendientesResult = await client.query(pendientesQuery, [ruta.id]);
            const pendNlRes = await client.query(
                `SELECT COUNT(*) as pendientes FROM public.nodos_pedidos_vecinos
                 WHERE id_ruta_lamda = $1::int
                   AND COALESCE(estado_entrega_lamda, '') <> 'ENTREGADO'
                   AND COALESCE(estado_operativo, '') NOT IN ('ANULADO', 'ENTREGADO', 'ENTREGADO_VECINO')`,
                [ruta.id]
            );
            const pendientes = parseInt(pendientesResult.rows[0].pendientes) + parseInt(pendNlRes.rows[0]?.pendientes || 0);

            // 2. PROCESAR ÓRDENES DE TRATAMIENTO (Integración Fase 3 y 4)
            // Desvincular órdenes que quedaron en PENDIENTE_CLIENTE o PENDIENTE_VALIDACION (nunca retiradas en la calle) para que vuelvan al Pool
            await client.query(`
                UPDATE ordenes_tratamiento
                SET id_ruta = NULL,
                    orden_entrega = 999
                WHERE id_ruta = $1 AND estado_logistico IN ('PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION')
            `, [ruta.id]);

            // Marcar únicamente las ordenes_tratamiento efectivamente retiradas en la ruta como "INGRESADO_LOCAL"
            const updatedTR = await client.query(`
                UPDATE ordenes_tratamiento
                SET estado_logistico = 'INGRESADO_LOCAL',
                    fecha_ingreso_mantenimiento = NOW()
                WHERE id_ruta = $1 AND estado_logistico IN ('EN_CAMINO', 'RETIRADO')
                RETURNING id, chofer_nombre
            `, [ruta.id]);

            // 2b. Inyección Atómica en Mantenimiento (Cuarentena) con idempotencia NOT EXISTS y metadatos completos
            if (updatedTR.rows.length > 0) {
                const ids = updatedTR.rows.map(r => r.id);
                await client.query(`
                    INSERT INTO mantenimiento_movimientos (
                        id_orden_tratamiento,
                        cantidad,
                        usuario,
                        tipo_movimiento,
                        observaciones,
                        fecha_movimiento,
                        estado
                    )
                    SELECT 
                        ot.id,
                        COALESCE((SELECT SUM(bultos) FROM ordenes_tratamiento_detalles WHERE id_orden_tratamiento = ot.id), 0),
                        COALESCE(ot.chofer_nombre, (SELECT u.nombre_completo FROM rutas r JOIN usuarios u ON r.id_chofer = u.id WHERE r.id = ot.id_ruta), 'Chofer Móvil'),
                        'RETIRO_TRATAMIENTO',
                            COALESCE((SELECT json_agg(json_build_object(
                            'desc', d.descripcion_externa,
                            'kilos', d.kilos,
                            'bultos', d.bultos,
                            'tipo_bulto', COALESCE(d.tipo_bulto, 'Bolsa'),
                            'motivo', d.motivo,
                            'codigo_articulo_informado', d.codigo_articulo_informado,
                            'numero_lote_informado', d.numero_lote_informado,
                            'sin_datos_etiqueta', COALESCE(d.sin_datos_etiqueta, false),
                            'motivo_sin_etiqueta', d.motivo_sin_etiqueta,
                            'articulo_sugerido', d.articulo_numero_sugerido,
                            'articulo_sugerido_desc', d.articulo_descripcion_sugerida,
                            'chofer', COALESCE(ot.chofer_nombre, (SELECT u.nombre_completo FROM rutas r JOIN usuarios u ON r.id_chofer = u.id WHERE r.id = ot.id_ruta), 'Chofer Móvil'),
                            'responsable', NULLIF(TRIM(COALESCE(ot.responsable_nombre, '') || ' ' || COALESCE(ot.responsable_apellido, '')), ''),
                            'responsable_cargo', ot.responsable_cargo
                        ))::text FROM ordenes_tratamiento_detalles d WHERE d.id_orden_tratamiento = ot.id), '[]'),
                        NOW(),
                        'PENDIENTE'
                    FROM ordenes_tratamiento ot
                    WHERE ot.id = ANY($1::int[])
                      AND NOT EXISTS (
                          SELECT 1
                          FROM mantenimiento_movimientos mm
                          WHERE mm.id_orden_tratamiento = ot.id
                            AND mm.tipo_movimiento = 'RETIRO_TRATAMIENTO'
                            AND mm.estado IS DISTINCT FROM 'ANULADO'
                      )
                `, [ids]);
            }

            // [TICKET #024] 2c. Procesar Órdenes de Retiro Comerciales (Presupuestos)
            // Cuando una devolución comercial llega en el camión, debe inyectarse en cuarentena (Mantenimiento).
            const updatedRetiros = await client.query(`
                UPDATE presupuestos
                SET estado_logistico = 'INGRESADO_LOCAL'
                WHERE id_ruta = $1 AND (tipo_comprobante = 'Orden de Retiro' OR estado = 'Orden de Retiro' OR estado = 'Administrativa NC')
                AND estado_logistico = 'RETIRADO'
                RETURNING id, id_cliente
            `, [ruta.id]);

            if (updatedRetiros.rows.length > 0) {
                const presupuestosIds = updatedRetiros.rows.map(r => r.id);
                // Extraer detalles e inyectarlos con resolución dual (articulos + bunker_articulos) y suma en stock_mantenimiento
                const retirosDetalles = await client.query(`
                    SELECT 
                        pd.id_presupuesto, 
                        pd.cantidad, 
                        COALESCE(a.numero::text, ba.articulo_id::text, pd.articulo) as articulo_numero,
                        COALESCE(a.codigo_barras, ba.codigo_barras::text, pd.articulo) as codigo_barras,
                        COALESCE(NULLIF(TRIM(ba.descripcion_generada), ''), NULLIF(TRIM(ba.descripcion), ''), NULLIF(TRIM(a.nombre), ''), pd.articulo) as articulo_nombre
                    FROM presupuestos_detalles pd
                    LEFT JOIN LATERAL (
                        SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                        FROM public.articulos a_inner
                        WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                        ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                        LIMIT 1
                    ) a ON true
                    LEFT JOIN LATERAL (
                        SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                        FROM public.bunker_articulos ba_inner
                        WHERE ba_inner.articulo_id::text = pd.articulo
                           OR ba_inner.codigo_barras::text = pd.articulo
                           OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                        ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                        LIMIT 1
                    ) ba ON true
                    WHERE pd.id_presupuesto = ANY($1::int[]) AND pd.articulo IS NOT NULL
                `, [presupuestosIds]);

                for (const det of retirosDetalles.rows) {
                    const dupRet = await client.query(`
                        SELECT id FROM public.mantenimiento_movimientos
                        WHERE id_presupuesto_origen = $1
                          AND articulo_numero = $2
                          AND tipo_movimiento = 'INGRESO'
                          AND estado IS DISTINCT FROM 'REVERTIDO'
                          AND estado IS DISTINCT FROM 'ANULADO'
                        LIMIT 1
                    `, [det.id_presupuesto, det.articulo_numero]);
                    if (dupRet.rowCount > 0) continue;

                    await client.query(`
                        INSERT INTO mantenimiento_movimientos
                        (articulo_numero, cantidad, id_presupuesto_origen, usuario, tipo_movimiento, estado, observaciones)
                        VALUES ($1, $2, $3, $4, 'INGRESO', 'PENDIENTE', $5)
                    `, [
                        det.articulo_numero,
                        det.cantidad,
                        det.id_presupuesto,
                        'Logística Movil (Chofer)',
                        'Ingreso por Hoja de Ruta - Chofer'
                    ]);

                    if (det.articulo_numero) {
                        const stockCheck = await client.query(
                            'SELECT articulo_numero FROM public.stock_real_consolidado WHERE articulo_numero = $1 OR ($2::text != \'\' AND codigo_barras = $2) LIMIT 1',
                            [det.articulo_numero, det.codigo_barras || '']
                        );
                        if (stockCheck.rowCount > 0) {
                            const targetArtNumero = stockCheck.rows[0].articulo_numero;
                            await client.query(`
                                UPDATE public.stock_real_consolidado
                                SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1, ultima_actualizacion = NOW()
                                WHERE articulo_numero = $2
                            `, [parseFloat(det.cantidad) || 0, targetArtNumero]);
                        } else {
                            await client.query(`
                                INSERT INTO public.stock_real_consolidado
                                (articulo_numero, descripcion, codigo_barras, stock_consolidado, stock_mantenimiento, ultima_actualizacion, no_producido_por_lambda, solo_produccion_externa)
                                VALUES ($1, $2, $3, 0, $4, NOW(), false, false)
                            `, [det.articulo_numero, det.articulo_nombre, det.codigo_barras, parseFloat(det.cantidad) || 0]);
                        }
                    }
                }
            }

            // 2c-bis. Órdenes de Retiro Comerciales NO concretadas al cerrar la ruta: devolver limpias al Pool sin quedar atrapadas
            await client.query(`
                UPDATE public.presupuestos
                SET estado = 'Orden de Retiro',
                    secuencia = 'Pedido_Listo',
                    estado_logistico = 'PENDIENTE_ASIGNAR',
                    id_ruta = NULL,
                    orden_entrega = NULL,
                    fecha_asignacion_ruta = NULL,
                    fecha_actualizacion = NOW()
                WHERE id_ruta = $1
                  AND activo = true
                  AND (tipo_comprobante = 'Orden de Retiro' OR estado = 'Orden de Retiro')
                  AND COALESCE(estado_logistico, '') NOT IN ('RETIRADO', 'INGRESADO_LOCAL')
            `, [ruta.id]);

            // [TICKET #025] 2d. Procesar Mercadería No Entregada / Entregas Parciales (Artículos con cantidad_original > cantidad)
            const partialItemsQuery = `
                SELECT 
                    pd.id_presupuesto,
                    pd.articulo,
                    COALESCE(a.numero::text, ba.articulo_id::text, pd.articulo) as articulo_numero,
                    COALESCE(a.codigo_barras, ba.codigo_barras::text, pd.articulo) as codigo_barras,
                    COALESCE(NULLIF(TRIM(ba.descripcion_generada), ''), NULLIF(TRIM(ba.descripcion), ''), NULLIF(TRIM(a.nombre), ''), pd.articulo) as articulo_nombre,
                    (pd.cantidad_original - pd.cantidad) as cantidad_no_entregada,
                    p.id_cliente
                FROM presupuestos_detalles pd
                JOIN presupuestos p ON p.id = pd.id_presupuesto
                LEFT JOIN LATERAL (
                    SELECT a_inner.numero, a_inner.codigo_barras, a_inner.nombre
                    FROM public.articulos a_inner
                    WHERE a_inner.codigo_barras = pd.articulo OR a_inner.numero = pd.articulo
                    ORDER BY (a_inner.codigo_barras = pd.articulo) DESC
                    LIMIT 1
                ) a ON true
                LEFT JOIN LATERAL (
                    SELECT ba_inner.articulo_id, ba_inner.codigo_barras, ba_inner.descripcion_generada, ba_inner.descripcion
                    FROM public.bunker_articulos ba_inner
                    WHERE ba_inner.articulo_id::text = pd.articulo
                       OR ba_inner.codigo_barras::text = pd.articulo
                       OR (a.numero IS NOT NULL AND ba_inner.articulo_id::text = a.numero)
                    ORDER BY (ba_inner.articulo_id::text = pd.articulo) DESC
                    LIMIT 1
                ) ba ON true
                WHERE p.id_ruta = $1
                  AND p.activo = true
                  AND p.estado_logistico = 'ENTREGADO'
                  AND pd.cantidad_original IS NOT NULL
                  AND pd.cantidad_original > pd.cantidad
            `;
            const resPartialItems = await client.query(partialItemsQuery, [ruta.id]);
            if (resPartialItems.rows.length > 0) {
                console.log(`[MOVIL] 📦 Procesando ${resPartialItems.rows.length} artículos no entregados por entregas parciales...`);
                for (const item of resPartialItems.rows) {
                    const checkDup = await client.query(`
                        SELECT id FROM mantenimiento_movimientos
                        WHERE id_presupuesto_origen = $1 AND articulo_numero = $2 AND estado = 'PENDIENTE'
                    `, [item.id_presupuesto, item.articulo_numero]);

                    if (checkDup.rowCount === 0) {
                        const cantNoEntregada = parseFloat(item.cantidad_no_entregada) || 0;
                        await client.query(`
                            INSERT INTO mantenimiento_movimientos
                            (articulo_numero, cantidad, id_presupuesto_origen, usuario, tipo_movimiento, estado, observaciones)
                            VALUES ($1, $2, $3, $4, 'INGRESO', 'PENDIENTE', $5)
                        `, [
                            item.articulo_numero,
                            cantNoEntregada,
                            item.id_presupuesto,
                            'Logística Móvil (Chofer)',
                            `Retorno automático por entrega parcial / rechazo: ${cantNoEntregada} u. de ${item.articulo_nombre} (Cliente ${item.id_cliente})`
                        ]);
                        if (item.articulo_numero && cantNoEntregada > 0) {
                            await client.query(`
                                UPDATE public.stock_real_consolidado
                                SET stock_mantenimiento = COALESCE(stock_mantenimiento, 0) + $1, ultima_actualizacion = NOW()
                                WHERE articulo_numero = $2 OR ($3::text != '' AND codigo_barras = $3)
                            `, [cantNoEntregada, item.articulo_numero, item.codigo_barras || '']);
                        }
                        console.log(`[MOVIL] ✅ Inyectado a Mantenimiento y sumado stock_mantenimiento: ${cantNoEntregada} u. de ${item.articulo_nombre} (Presupuesto #${item.id_presupuesto})`);
                    }
                }
            }

            // [MICRO-ETAPA 5 - FLUJO 5] 2d-bis. Pedidos con Rechazo Total ('RECHAZADO') o no entregados que retornan a Pedido_Listo para re-entrega:
            // Revertir cualquier ingreso provisorio PENDIENTE en mantenimiento_movimientos / stock_mantenimiento para evitar stock fantasma o duplicado.
            const rechazadosRes = await client.query(`
                SELECT id
                FROM public.presupuestos
                WHERE id_ruta = $1
                  AND activo = true
                  AND COALESCE(tipo_comprobante, '') != 'Orden de Retiro'
                  AND COALESCE(estado, '') NOT IN ('Orden de Retiro', 'Administrativa NC', 'Anulado', 'Anulado por el Cliente', 'ANULADO')
                  AND COALESCE(estado_logistico, '') NOT IN ('ENTREGADO', 'RETIRADO', 'INGRESADO_LOCAL')
            `, [ruta.id]);

            if (rechazadosRes.rows.length > 0) {
                const rechazadosIds = rechazadosRes.rows.map(r => r.id);
                const movsRevertir = await client.query(`
                    DELETE FROM public.mantenimiento_movimientos
                    WHERE id_presupuesto_origen = ANY($1::int[])
                      AND estado = 'PENDIENTE'
                      AND tipo_movimiento = 'INGRESO'
                    RETURNING id_presupuesto_origen, articulo_numero, cantidad
                `, [rechazadosIds]);

                for (const mov of movsRevertir.rows) {
                    const cantRev = parseFloat(mov.cantidad) || 0;
                    if (mov.articulo_numero && cantRev > 0) {
                        await client.query(`
                            UPDATE public.stock_real_consolidado
                            SET stock_mantenimiento = GREATEST(0, COALESCE(stock_mantenimiento, 0) - $1),
                                ultima_actualizacion = NOW()
                            WHERE articulo_numero = $2 OR codigo_barras = $2
                        `, [cantRev, mov.articulo_numero]);
                    }
                }

                await client.query(`
                    UPDATE public.presupuestos_detalles
                    SET cantidad = COALESCE(cantidad_original, cantidad),
                        cantidad_original = NULL
                    WHERE id_presupuesto = ANY($1::int[])
                      AND cantidad_original IS NOT NULL
                `, [rechazadosIds]);

                await client.query(`
                    UPDATE public.presupuestos
                    SET estado = 'Presupuesto/Orden',
                        secuencia = 'Pedido_Listo',
                        estado_logistico = 'PENDIENTE',
                        id_ruta = NULL,
                        orden_entrega = NULL,
                        fecha_asignacion_ruta = NULL,
                        fecha_actualizacion = NOW()
                    WHERE id = ANY($1::int[])
                `, [rechazadosIds]);
                console.log(`[MOVIL] ♻️ ${rechazadosIds.length} pedido(s) rechazado(s)/no entregado(s) retornados a Pedido_Listo sin stock fantasma en Mantenimiento.`);
            }

            // 2e. Visitas de Contacto / Cliente Activo en la ruta:
            // Si es visita a un Cliente Activo (sin pedido) aún en PENDIENTE al liquidar la ruta, se asienta automáticamente como VISITADO.
            // Todas las paradas de contacto de la ruta salen del Pool (en_pool_logistica = false).
            await client.query(`
                UPDATE public.bunker_prospectos
                SET estado_ruta = CASE 
                        WHEN origen_contacto = 'CLIENTE_ACTIVO' AND COALESCE(estado_ruta, 'PENDIENTE') = 'PENDIENTE' THEN 'VISITADO'
                        ELSE estado_ruta
                    END,
                    fecha_visita_ruta = CASE 
                        WHEN origen_contacto = 'CLIENTE_ACTIVO' AND COALESCE(estado_ruta, 'PENDIENTE') = 'PENDIENTE' THEN NOW()
                        ELSE fecha_visita_ruta
                    END,
                    id_ruta = CASE 
                        WHEN origen_contacto != 'CLIENTE_ACTIVO' AND COALESCE(estado_ruta, 'PENDIENTE') = 'PENDIENTE' THEN NULL
                        ELSE id_ruta
                    END,
                    en_pool_logistica = false,
                    orden_entrega = CASE 
                        WHEN origen_contacto != 'CLIENTE_ACTIVO' AND COALESCE(estado_ruta, 'PENDIENTE') = 'PENDIENTE' THEN 999
                        ELSE orden_entrega
                    END,
                    updated_at = NOW()
                WHERE id_ruta = $1
            `, [ruta.id]);

            // 2f. Sobres de Efectivo no retirados (aún en PREPARADO): desvincular de la ruta para que vuelvan al Pool
            await client.query(`
                UPDATE public.factura_pagos_efectivo
                SET id_ruta = NULL,
                    orden_entrega = 999,
                    fecha_actualizacion = NOW()
                WHERE id_ruta = $1 AND estado = 'PREPARADO'
            `, [ruta.id]);

            // 2g. Sobres de Efectivo efectivamente retirados en la ruta (EN_TRANSITO): pasan a RECIBIDO_LOCAL al asentar la hoja de ruta
            const sobresRecibidosRes = await client.query(`
                UPDATE public.factura_pagos_efectivo
                SET estado = 'RECIBIDO_LOCAL',
                    sincronizado_supabase = false,
                    fecha_actualizacion = NOW()
                WHERE id_ruta = $1 AND estado = 'EN_TRANSITO'
                RETURNING id, codigo_sobre, cliente_id, monto_declarado
            `, [ruta.id]);

            // 2h. Paradas NL- (Nodos Locales) y PM- (Pool Mayorista) aún no entregadas al cerrar ruta
            await liberarNodosLocalesNoEntregadosDeRuta(client, ruta.id);
            await liberarPoolOrdenesNoEntregadasDeRuta(client, ruta.id);

            // 3. Actualizar estado de ruta y calcular duración neta
            await client.query(
                `UPDATE rutas 
                 SET estado = 'FINALIZADA',
                     fecha_salida = COALESCE(fecha_salida, fecha_creacion, NOW()),
                     fecha_finalizacion = NOW(),
                     duracion_neta_minutos = GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - COALESCE(fecha_salida, fecha_creacion, NOW())))/60) - COALESCE(tiempo_pausado_minutos, 0))
                 WHERE id = $1`,
                [ruta.id]
            );

            await client.query('COMMIT');

            // Sincronizar en segundo plano a Supabase los sobres que ingresaron al local
            if (sobresRecibidosRes.rows.length > 0) {
                for (const s of sobresRecibidosRes.rows) {
                    PagosEfectivoService.actualizarEstado({
                        sobreId: s.id,
                        nuevoEstado: 'RECIBIDO_LOCAL',
                        operador: 'Cierre Hoja de Ruta'
                    }).catch(err => console.warn('[MOVIL] ⚠️ Error sincronizando sobre RECIBIDO_LOCAL en Supabase:', err.message));
                }
            }

            console.log('[MOVIL] ✅ Ruta finalizada y retiros procesados exitosamente:', ruta.nombre_ruta);

            res.json({
                success: true,
                message: 'Ruta finalizada correctamente',
                data: {
                    ruta_id: ruta.id,
                    nombre_ruta: ruta.nombre_ruta,
                    pedidos_pendientes: pendientes,
                    sobres_recibidos_local: sobresRecibidosRes.rows
                }
            });

        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }

    } catch (error) {
        console.error('❌ [MOVIL] Error al finalizar ruta:', error);
        res.status(500).json({
            success: false,
            error: 'Error al finalizar ruta',
            message: error.message
        });
    }
});

console.log('✅ [MOVIL] Rutas configuradas exitosamente');

/**
 * @route DELETE /api/logistica/movil/retiros/:id
 * @desc Eliminar una orden de tratamiento atómicamente
 * @access Privado (requiere token)
 */
router.delete('/retiros/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const client = await req.db.connect();
        try {
            await client.query('BEGIN');
            
            const verify = await client.query(`
                SELECT ot.estado_logistico, ot.id_ruta, ot.codigo_qr_hash, r.estado AS ruta_estado
                FROM ordenes_tratamiento ot
                LEFT JOIN rutas r ON r.id = ot.id_ruta
                WHERE ot.id = $1
                FOR UPDATE OF ot
            `, [id]);
            if (verify.rowCount === 0) throw new Error('Orden no encontrada');
            const estOrden = verify.rows[0].estado_logistico;
            const estRuta = verify.rows[0].ruta_estado;
            const qrHash = verify.rows[0].codigo_qr_hash || '';
            const puedeAnularEnCamino = (estOrden === 'EN_CAMINO' && (!verify.rows[0].id_ruta || ['EN_CAMINO', 'ARMANDO'].includes(estRuta)));
            if (!['PENDIENTE_CLIENTE', 'PENDIENTE_VALIDACION'].includes(estOrden) && !puedeAnularEnCamino) {
                throw new Error('Solo se pueden anular órdenes pendientes o retiros de una Hoja de Ruta aún abierta.');
            }

            await eliminarEvidenciasDeOrden(client, { idOrden: id, codigoQrHash: qrHash });
            
            // Evaluamos si usamos Soft Delete basado en la integridad histórica (Hijos en Mantenimiento)
            const historialCheck = await client.query('SELECT 1 FROM mantenimiento_movimientos WHERE id_orden_tratamiento = $1 LIMIT 1', [id]);
            
            if (historialCheck.rowCount > 0) {
                // Existe historial. Usar Soft Delete (CANCELADO) para no quebrar la llave foránea ni dejar ticket en Pool
                console.log(`[MOVIL] ⚠️ Orden #${id} tiene historial en mantenimiento. Aplicando Soft Delete (CANCELADO).`);
                await client.query(`
                    UPDATE ordenes_tratamiento 
                    SET estado_logistico = 'CANCELADO', 
                        estado_tratamiento = 'ANULADO',
                        id_ruta = NULL
                    WHERE id = $1
                `, [id]);
                await client.query(`
                    UPDATE mantenimiento_movimientos
                    SET estado = 'ANULADO'
                    WHERE id_orden_tratamiento = $1
                `, [id]);
            } else {
                // No hay hijos. Borrado físico limpio.
                await client.query('DELETE FROM ordenes_tratamiento WHERE id = $1', [id]);
                console.log(`[MOVIL] 🗑️ Orden de Tratamiento #${id} eliminada físicamente.`);
            }
            
            await client.query('COMMIT');
            let b2bSync = { synced: false };
            try {
                b2bSync = await marcarRetiroCanceladoEnSupabaseB2B({ idOrden: id, codigoQrHash: qrHash });
            } catch (syncErr) {
                b2bSync = { synced: false, error: syncErr.message };
            }
            res.json({ success: true, message: 'Orden descartada exitosamente.', b2b_sync: b2bSync });
        } catch (err) {
            await client.query('ROLLBACK');
            throw err;
        } finally {
            client.release();
        }
    } catch (error) {
        console.error('❌ [MOVIL] Error al descartar retiro:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route GET /api/logistica/movil/sobres-efectivo/disponibles-ruta
 * @desc Sincroniza con el Portal B2B, auto-acopla sobres PREPARADO de paradas pendientes y devuelve
 *       los sobres candidatos + clientes de la ruta activa para el flujo rápido "💵 Levantar Sobre".
 * @access Privado
 */
router.get('/sobres-efectivo/disponibles-ruta', async (req, res) => {
    try {
        if (!extraerChoferIdDeRequest(req) && (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer '))) {
            return res.status(401).json({ success: false, error: 'Token no proporcionado' });
        }

        const idRuta = req.query.id_ruta ? parseInt(req.query.id_ruta, 10) : null;
        const q = String(req.query.q || '').trim();
        const forzarSync = req.query.sync !== '0' && req.query.sync !== 'false';

        await PagosEfectivoService.sincronizarConSupabase({ force: forzarSync, timeoutMs: 4500 }).catch(() => {});
        await acoplarSobresPreparadosARutasActivas(req.db, { idRuta }).catch(() => {});

        const listado = await listarSobresDisponiblesParaLevantarEnRuta(req.db, { idRuta, q });
        res.json({
            success: true,
            ...listado
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error listando sobres disponibles en ruta:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route GET /api/logistica/movil/sobres-efectivo/:id/qr-link
 * @desc Devuelve el enlace público y QR PNG de un sobre PENDIENTE_ENSOBRADO para que el cliente
 *       complete el conteo y las 2 fotos en el momento, más contactos WhatsApp de Búnker.
 * @access Privado
 */
router.get('/sobres-efectivo/:id/qr-link', async (req, res) => {
    try {
        const raw = String(req.params.id || '').trim();
        const isNum = /^\d+$/.test(raw);
        const codCand = isNum ? `SOB-${raw}` : raw.toUpperCase();
        const sRes = await req.db.query(
            `SELECT *
             FROM public.factura_pagos_efectivo
             WHERE ($1::int IS NOT NULL AND id = $1)
                OR UPPER(TRIM(codigo_sobre)) = $2
             ORDER BY ($1::int IS NOT NULL AND id = $1) DESC
             LIMIT 1`,
            [isNum ? parseInt(raw, 10) : null, codCand]
        );
        if (sRes.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Sobre no encontrado.' });
        }
        const sobre = sRes.rows[0];
        const urlEnsobrado = construirUrlPublicaSobre(sobre.token_publico);
        if (!urlEnsobrado) {
            return res.status(400).json({ success: false, error: 'Este sobre no tiene enlace público de ensobrado asociado.' });
        }
        const QRCode = require('qrcode');
        const qrDataUrl = await QRCode.toDataURL(urlEnsobrado, { width: 260, margin: 2, errorCorrectionLevel: 'M' });
        const contactInfo = await obtenerClienteUnificado(req.db, sobre.cliente_id);
        const destObjs = contactInfo ? resolverDestinatariosAlertaEntrega(contactInfo) : [];
        const telefonos = destObjs.map(d => d.numero).filter(Boolean);
        if (telefonos.length === 0 && sobre.colaborador_telefono) {
            const dig = String(sobre.colaborador_telefono).replace(/\D/g, '');
            if (dig.length >= 8) telefonos.push(dig);
        }
        res.json({
            success: true,
            id: sobre.id,
            codigo_sobre: sobre.codigo_sobre,
            estado: sobre.estado,
            cliente_nombre: sobre.cliente_nombre_snapshot || contactInfo?.cliente_nombre || sobre.cliente_id,
            url_ensobrado: urlEnsobrado,
            qr_data_url: qrDataUrl,
            destinatarios_whatsapp: telefonos
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error obteniendo QR de sobre:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route POST /api/logistica/movil/sobres-efectivo/:id/retirar
 * @desc El Chofer confirma que retiró físicamente el sobre de efectivo en la dirección del cliente,
 *       exigiendo estado PREPARADO con conteo y fotos, asociando trazabilidad a la ruta activa y avisando por WhatsApp.
 * @access Privado
 */
router.post('/sobres-efectivo/:id/retirar', async (req, res) => {
    try {
        const { id } = req.params;
        const { chofer_nombre, notificar, id_ruta, id_domicilio_entrega } = req.body || {};

        let choferResuelto = chofer_nombre || null;
        if (!choferResuelto) {
            try {
                const choferId = extraerChoferIdDeRequest(req);
                if (choferId) {
                    const uRes = await req.db.query('SELECT nombre_completo FROM usuarios WHERE id = $1', [choferId]);
                    if (uRes.rows.length > 0) choferResuelto = uRes.rows[0].nombre_completo;
                }
            } catch (e) {}
        }

        const { sobre: sobreActualizado } = await vincularYRetirarSobreEnRuta(req.db, {
            sobreId: id,
            idRuta: id_ruta || null,
            idDomicilioEntrega: id_domicilio_entrega || null,
            choferNombre: choferResuelto || 'Chofer LAMDA',
            pagosEfectivoService: PagosEfectivoService
        });

        console.log(`[MOVIL] 🚚 Chofer ${choferResuelto || 'LAMDA'} confirmó retiro del sobre ${sobreActualizado.codigo_sobre} (Ruta #${sobreActualizado.id_ruta || 'S/R'})`);

        let resultadoWa = { enviado: false, destinatarios: [], errores: [] };
        if (notificar !== false && notificar !== 'false') {
            resultadoWa = await enviarAvisoWhatsAppSobreRetirado(req.db, sobreActualizado);
        }

        res.json({
            success: true,
            mensaje: `Sobre ${sobreActualizado.codigo_sobre} retirado y en camino al depósito.`,
            sobre: sobreActualizado,
            whatsapp_enviado: resultadoWa.enviado,
            destinatarios: resultadoWa.destinatarios,
            whatsapp_errores: resultadoWa.errores
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al confirmar retiro de sobre:', error.message);
        const status = error.statusCode || 500;
        res.status(status).json({
            success: false,
            code: error.code || null,
            codigo_sobre: error.codigo_sobre || null,
            url_ensobrado: error.url_ensobrado || null,
            error: error.message
        });
    }
});

/**
 * @route POST /api/logistica/movil/sobres-efectivo/:id/notificar-retiro
 * @desc Envía el mensaje corto de WhatsApp confirmando al cliente que su sobre fue retirado (#SOB-XXXX)
 * @access Privado
 */
router.post('/sobres-efectivo/:id/notificar-retiro', async (req, res) => {
    try {
        const { id } = req.params;
        const isId = !isNaN(parseInt(id)) && !String(id).startsWith('SOB-');
        const resSobre = await req.db.query(
            `SELECT * FROM public.factura_pagos_efectivo WHERE ${isId ? 'id = $1' : 'codigo_sobre = $1'} LIMIT 1`,
            [id]
        );
        if (resSobre.rowCount === 0) {
            return res.status(404).json({ success: false, error: 'Sobre no encontrado.' });
        }

        const sobre = resSobre.rows[0];
        const resultadoWa = await enviarAvisoWhatsAppSobreRetirado(req.db, sobre);

        if (!resultadoWa.enviado) {
            return res.status(400).json({
                success: false,
                error: resultadoWa.errores.join(' | ') || 'No se pudo enviar el aviso por WhatsApp.',
                codigo_sobre: sobre.codigo_sobre
            });
        }

        res.json({
            success: true,
            whatsapp_enviado: true,
            codigo_sobre: sobre.codigo_sobre,
            destinatarios: resultadoWa.destinatarios,
            mensaje: `Aviso de sobre retirado (#${sobre.codigo_sobre}) enviado por WhatsApp.`
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al notificar retiro de sobre:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route POST /api/logistica/movil/retiros/:id/notificar
 * @desc Envía o reenvía el aviso corto por WhatsApp confirmando el retiro al cliente (RT-* u Orden de Retiro Comercial)
 * @access Privado
 */
router.post('/retiros/:id/notificar', async (req, res) => {
    try {
        const rawId = String(req.params.id || '').trim();
        const tipo = String(req.body?.tipo || '').trim().toLowerCase();
        const esComercial = tipo === 'comercial' || (!rawId.toUpperCase().startsWith('RT-') && tipo !== 'tratamiento' && req.body?.es_orden_retiro === true);

        const resultadoWa = esComercial
            ? await enviarAvisoWhatsAppOrdenRetiroComercial(req.db, rawId)
            : await enviarAvisoWhatsAppRetiroTratamiento(req.db, rawId);

        if (!resultadoWa.enviado) {
            return res.status(400).json({
                success: false,
                error: (resultadoWa.errores || []).join(' | ') || 'No se pudo enviar el aviso de retiro por WhatsApp.',
                codigo_retiro: resultadoWa.codigo_retiro || rawId
            });
        }

        res.json({
            success: true,
            whatsapp_enviado: true,
            codigo_retiro: resultadoWa.codigo_retiro || rawId,
            destinatarios: resultadoWa.destinatarios,
            mensajeTexto: resultadoWa.mensajeTexto,
            mensaje: `Aviso de retiro (#${resultadoWa.codigo_retiro || rawId}) enviado por WhatsApp.`
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al notificar retiro por WhatsApp:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route GET /api/logistica/movil/rutas-historial
 * @desc Obtener historial de rutas finalizadas del chofer
 * @access Privado (requiere token)
 */
router.get('/rutas-historial', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta GET /rutas-historial - Obteniendo historial');

    try {
        const choferId = extraerChoferIdDeRequest(req);
        if (!choferId) {
            return res.status(401).json({ success: false, error: req.headers.authorization ? 'Token inválido' : 'Token no proporcionado' });
        }

        const query = `
            SELECT id, nombre_ruta, fecha_salida, fecha_finalizacion, duracion_neta_minutos 
            FROM rutas
            WHERE id_chofer = $1 AND estado = 'FINALIZADA'
            ORDER BY fecha_finalizacion DESC NULLS LAST, id DESC
            LIMIT 30
        `;
        const result = await req.db.query(query, [choferId]);
        
        res.json({
            success: true,
            data: result.rows
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al obtener historial:', error);
        res.status(500).json({ success: false, error: 'Error interno' });
    }
});

/**
 * @route GET /api/logistica/movil/pedidos-pendientes
 * @desc Obtener pedidos huérfanos pendientes de asignar ruta (Delegado a Modelo Escritorio)
 * @access Privado (requiere token)
 */
router.get('/pedidos-pendientes', async (req, res) => {
    console.log('🔍 [MOVIL] Ruta GET /pedidos-pendientes - Listando pendientes (Vía Modelo Central)');

    try {
        if (!extraerChoferIdDeRequest(req) && (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer '))) {
            return res.status(401).json({ success: false, error: 'Token no proporcionado' });
        }

        // Recuperamos la información exacta que usaría la versión Desktop
        const presupuestos = await obtenerPresupuestosDisponibles(req.db);
        
        res.json({
            success: true,
            data: presupuestos
        });
    } catch (error) {
        console.error('❌ [MOVIL] Error al obtener pendientes (Modelo):', error);
        res.status(500).json({ success: false, error: 'Error interno en BD' });
    }
});

// ==========================================
// PROXYS DE GESTION (CRUD DE RUTAS)
// Reutilizan controladores de Backoffice
// ==========================================

const validarTokenMovil = (req, res, next) => {
    if (!extraerChoferIdDeRequest(req) && (!req.headers.authorization || !req.headers.authorization.startsWith('Bearer '))) {
        return res.status(401).json({ success: false, error: 'Token denegado' });
    }
    next();
};

/**
 * @route POST /api/logistica/movil/rutas
 * @desc Crear una nueva ruta desde el celular (Proxy)
 */
router.post('/rutas', validarTokenMovil, async (req, res) => {
    console.log('🔍 [MOVIL-CRUD] Delegando creación de ruta al controlador central...');
    await crearRuta(req, res);
});

/**
 * @route PUT /api/logistica/movil/rutas/:id/asignar
 * @desc Asignar presupuestos a ruta desde celular (Proxy)
 */
router.put('/rutas/:id/asignar', validarTokenMovil, async (req, res) => {
    console.log(`🔍 [MOVIL-CRUD] Delegando asignación de ruta ${req.params.id} al controlador central...`);
    await asignarPresupuestos(req, res);
});

/**
 * @route DELETE /api/logistica/movil/rutas/:id
 * @desc Eliminar o cancelar ruta desde celular (Proxy)
 */
router.delete('/rutas/:id', validarTokenMovil, async (req, res) => {
    console.log(`🔍 [MOVIL-CRUD] Delegando eliminación de ruta ${req.params.id} al controlador central...`);
    await eliminarRuta(req, res);
});
/**
 * @route GET /api/logistica/movil/rutas/:id/detalle-completo
 * @desc Obtener detalle auditoría de ruta con presupuestos e items (App Gerencial)
 */
router.get('/rutas/:id/detalle-completo', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    try {
        const queryRuta = `SELECT r.id, r.nombre_ruta, u.nombre_completo as chofer_nombre FROM rutas r LEFT JOIN usuarios u ON r.id_chofer = u.id WHERE r.id = $1`;
        const resultRuta = await req.db.query(queryRuta, [id]);
        if(resultRuta.rows.length === 0) return res.status(404).json({ success: false, error: 'Ruta no encontrada' });
        const ruta = resultRuta.rows[0];

        // 1. Obtener Presupuestos y Totalizar Montos
        const queryPresupuestos = `
            SELECT p.id, p.tipo_comprobante, (p.tipo_comprobante = 'Orden de Retiro' OR p.estado = 'Orden de Retiro') as es_orden_retiro,
            p.estado, p.estado_logistico, p.comprobante_lomasoft, p.id_factura_lomasoft, 
            p.ventana_estimada_label,
            ee.entregado_a_tercero, ee.receptor_nombre as ee_receptor_nombre,
            ee.receptor_vinculo as ee_receptor_vinculo, ee.tercero_referencia_lugar as ee_tercero_referencia_lugar,
            ee.tercero_telefono as ee_tercero_telefono, ee.foto_conformidad_url as ee_foto_conformidad_url,
            COALESCE(c.nombre || ' ' || c.apellido, c.nombre, c.apellido, c.otros, 'Sin nombre') as cliente_nombre,
            COALESCE( (SELECT SUM(pd.cantidad * pd.precio1) FROM presupuestos_detalles pd WHERE pd.id_presupuesto = p.id), 0) * (1 - (CASE WHEN COALESCE(p.descuento, 0) > 1 THEN p.descuento / 100.0 ELSE COALESCE(p.descuento, 0) END)) as total_monto
            FROM presupuestos p 
            INNER JOIN clientes c ON ltrim(p.id_cliente::text, '0') = c.cliente_id::text 
            LEFT JOIN LATERAL (
                SELECT entregado_a_tercero, receptor_nombre, receptor_vinculo,
                       tercero_referencia_lugar, tercero_telefono, foto_conformidad_url
                FROM public.entregas_eventos
                WHERE id_presupuesto = p.id
                ORDER BY fecha_entrega DESC NULLS LAST, id DESC
                LIMIT 1
            ) ee ON TRUE
            WHERE p.id_ruta = $1
            ORDER BY p.orden_entrega ASC NULLS LAST, p.id ASC`;
        const resultPresupuestos = await req.db.query(queryPresupuestos, [id]);
        
        // 2. Obtener Detalles y Cruzar ID Numérico por String Real
        const idsPresupuestos = resultPresupuestos.rows.map(p => p.id);
        let items = [];
        if(idsPresupuestos.length > 0) {
            const queryItems = `
                SELECT 
                    id_presupuesto, 
                    cantidad,
                    descripcion as articulo
                FROM public.v_presupuestos_detalles_resueltos
                WHERE id_presupuesto = ANY($1)
                ORDER BY id ASC
            `;
            const resultItems = await req.db.query(queryItems, [idsPresupuestos]);
            items = resultItems.rows;
        }

        // 3. Vincular los items anidados
        const entregasPresupuestos = resultPresupuestos.rows.map(p => ({
            ...p,
            entregado_a_tercero: p.entregado_a_tercero === true,
            entrega_tercero: (p.entregado_a_tercero === true) ? {
                nombre: p.ee_receptor_nombre || null,
                vinculo: p.ee_receptor_vinculo || null,
                lugar_referencia: p.ee_tercero_referencia_lugar || null,
                telefono: p.ee_tercero_telefono || null
            } : null,
            articulos: items.filter(i => i.id_presupuesto === p.id)
        }));

        // 4. Obtener Sobres de Efectivo de la ruta para auditoría de historial
        const resSobresHist = await req.db.query(`
            SELECT 
                s.codigo_sobre as id,
                'Sobre de Efectivo' as estado,
                CASE 
                    WHEN s.estado IN ('EN_TRANSITO', 'RECIBIDO_LOCAL', 'ACREDITADO') THEN 'RETIRADO (' || s.estado || ')'
                    ELSE s.estado
                END as estado_logistico,
                COALESCE(c.nombre || ' ' || c.apellido, c.nombre, bc.cliente_nombre, bc.razon_social, s.cliente_id) as cliente_nombre,
                COALESCE(s.monto_declarado, 0) as total_monto,
                s.orden_entrega
            FROM public.factura_pagos_efectivo s
            LEFT JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = s.cliente_id OR bc.lomas_soft_id = s.cliente_id
            LEFT JOIN public.clientes c ON (bc.lomas_soft_id IS NOT NULL AND c.cliente_id::text = ltrim(bc.lomas_soft_id, '0'))
                                        OR (bc.id IS NULL AND c.cliente_id::text = ltrim(s.cliente_id, '0'))
            WHERE s.id_ruta = $1
            ORDER BY s.orden_entrega ASC NULLS LAST, s.id ASC
        `, [id]);

        const entregasSobres = resSobresHist.rows.map(s => ({
            ...s,
            es_sobre_efectivo: true,
            articulos: [{ cantidad: 1, articulo: `Sobre de efectivo #${s.id}` }]
        }));

        // 5. Obtener Visitas Comerciales de Preventa de la ruta para auditoría de historial
        const resVisitasHist = await req.db.query(`
            SELECT 
                p.codigo_prospecto as id,
                'Visita Comercial' as estado,
                CASE 
                    WHEN p.estado_ruta = 'VISITADO' THEN 'VISITADO'
                    WHEN p.estado_ruta IN ('NO_ENCONTRADO', 'NO_CONCRETADA') THEN 'LOCAL NO ENCONTRADO'
                    ELSE COALESCE(p.estado_ruta, 'PENDIENTE')
                END as estado_logistico,
                p.nombre_fantasia as cliente_nombre,
                0 as total_monto,
                p.notas,
                p.direccion,
                p.orden_entrega
            FROM public.bunker_prospectos p
            WHERE p.id_ruta = $1 AND p.activo = true
            ORDER BY p.orden_entrega ASC NULLS LAST, p.id ASC
        `, [id]);

        const entregasVisitas = resVisitasHist.rows.map(v => ({
            ...v,
            es_visita_preventa: true,
            articulos: [{ cantidad: 1, articulo: `${v.direccion || 'Visita Preventa'}${v.notas ? ' — ' + v.notas : ''}` }]
        }));

        // 5b. Obtener Órdenes de Tratamiento (Retiros / Entregas Mant.) de la ruta para auditoría de historial
        const resTratHist = await req.db.query(`
            SELECT
                o.id as id_orden,
                o.estado_logistico,
                o.estado_tratamiento,
                o.orden_entrega,
                COALESCE(NULLIF(TRIM(bc.cliente_nombre), ''), NULLIF(TRIM(c.nombre || ' ' || COALESCE(c.apellido, '')), ''), c.otros, 'Sin nombre') as cliente_nombre,
                COALESCE(
                    (
                        SELECT json_agg(
                            json_build_object(
                                'cantidad', GREATEST(COALESCE(otd.bultos, 1), 1),
                                'articulo', CONCAT(
                                    COALESCE(otd.kilos::text || ' kg · ', ''),
                                    COALESCE(otd.descripcion_externa, 'Mercadería para retiro'),
                                    CASE WHEN NULLIF(TRIM(otd.numero_lote_informado), '') IS NOT NULL
                                         THEN ' (Lote ' || TRIM(otd.numero_lote_informado) || ')'
                                         ELSE '' END
                                )
                            )
                            ORDER BY otd.id ASC
                        )
                        FROM public.ordenes_tratamiento_detalles otd
                        WHERE otd.id_orden_tratamiento = o.id
                    ),
                    '[]'::json
                ) as articulos
            FROM public.ordenes_tratamiento o
            LEFT JOIN public.clientes c ON ltrim(o.id_cliente::text, '0') = c.cliente_id::text
            LEFT JOIN public.bunker_clientes bc ON (
                (bc.lomas_soft_id ~ '^[0-9]+$' AND bc.lomas_soft_id::integer = o.id_cliente)
                OR bc.lomas_soft_id = o.id_cliente::text
            )
            WHERE o.id_ruta = $1
            ORDER BY o.orden_entrega ASC NULLS LAST, o.id ASC
        `, [id]);

        const entregasTratamientos = resTratHist.rows.map(r => {
            const arts = Array.isArray(r.articulos) && r.articulos.length > 0
                ? r.articulos
                : [{ cantidad: 1, articulo: 'Sin check-in cargado' }];
            return {
                id: `RT-${r.id_orden}`,
                id_orden_real: r.id_orden,
                estado: 'Orden de Tratamiento',
                estado_tratamiento: r.estado_tratamiento,
                estado_logistico: r.estado_logistico === 'EN_CAMINO' ? 'RETIRADO' : r.estado_logistico,
                cliente_nombre: r.cliente_nombre,
                total_monto: 0,
                orden_entrega: r.orden_entrega,
                es_retiro_tratamiento: r.estado_tratamiento !== 'COMPLETADO',
                articulos: arts
            };
        });

        // 6. Obtener Entregas Nodos Locales (NL-) de la ruta para auditoría de historial
        const nlHistRows = await obtenerNodosLocalesPorRuta(req.db, id, { incluirEstructuraMovil: false });
        const entregasNodosLocales = nlHistRows.map(nl => ({
            id: nl.id,
            codigo_pedido: nl.codigo_pedido,
            nodo_nombre_marca: nl.nodo_nombre_marca,
            estado: 'Entrega Nodo Local',
            estado_logistico: nl.estado_entrega_lamda,
            cliente_nombre: `${nl.nodo_nombre_marca} — ${nl.cliente_nombre}`,
            total_monto: nl.total,
            orden_entrega: nl.orden_entrega,
            es_nodo_local: true,
            ventana_estimada_label: nl.ventana_estimada_label || null,
            entregado_a_tercero: Boolean(nl.entregado_a_tercero),
            entrega_tercero: nl.entrega_tercero || null,
            foto_entrega_url: nl.foto_entrega_url || null,
            articulos: (nl.items || []).map(it => ({
                cantidad: it.cantidad,
                articulo: it.descripcion || it.nombre_oficial_lamda
            }))
        }));

        // 7. Obtener Entregas Pool Mayorista (PM-) de la ruta para auditoría de historial
        const pmHistRows = await obtenerPoolOrdenesPorRuta(req.db, id, { incluirEstructuraMovil: false });
        const entregasPool = pmHistRows.map(pm => ({
            id: pm.id,
            codigo_orden: pm.codigo_orden,
            productor_marca: pm.productor_marca,
            estado: 'Pool Mayorista',
            estado_logistico: pm.estado_logistico,
            cliente_nombre: `${pm.productor_marca} — ${pm.cliente_nombre}`,
            total_monto: pm.total,
            orden_entrega: pm.orden_entrega,
            es_pool_mayorista: true,
            cajas_aprobadas_qc: pm.cajas_aprobadas_qc,
            cajas_cuarentena_qc: pm.cajas_cuarentena_qc,
            cajas_entregadas: pm.cajas_entregadas,
            foto_entrega_url: pm.foto_entrega_url || null,
            articulos: (pm.articulos || []).map(it => ({
                cantidad: it.cantidad,
                articulo: it.descripcion || it.articulo
            }))
        }));

        ruta.entregas = [...entregasPresupuestos, ...entregasTratamientos, ...entregasSobres, ...entregasVisitas, ...entregasNodosLocales, ...entregasPool]
            .sort((a, b) => (a.orden_entrega ?? 999) - (b.orden_entrega ?? 999));

        res.json({ success: true, data: ruta });
    } catch(e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * @route GET /api/logistica/movil/rutas-activas
 * @desc Proxy para listar rutas en ARMANDO usando validador local de celuar (Bearer)
 */
router.get('/rutas-activas', validarTokenMovil, async (req, res) => {
    try {
        const queryRutas = `
            SELECT r.id, r.nombre_ruta, r.estado, u.nombre_completo as chofer_nombre
            FROM rutas r
            LEFT JOIN usuarios u ON r.id_chofer = u.id
            WHERE r.estado = 'ARMANDO'
            ORDER BY r.fecha_creacion DESC
        `;
        const result = await req.db.query(queryRutas);
        res.json({ success: true, data: result.rows });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * @route PUT /api/logistica/movil/rutas/:id/reordenar
 * @desc Proxy PWA para reordenar (Drag & Drop) 
 */
router.put('/rutas/:id/reordenar', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    const { orden } = req.body;
    try {
        if (!Array.isArray(orden)) throw new Error('Se requiere array orden');
        const client = await req.db.connect();
        try {
            await client.query('BEGIN');
            for (let i = 0; i < orden.length; i++) {
                const item = orden[i];
                if (typeof item === 'string' && item.toUpperCase().startsWith('RT-')) {
                    const idTrat = parseInt(item.toUpperCase().replace('RT-', ''), 10);
                    if (!isNaN(idTrat)) {
                        await client.query(
                            `UPDATE ordenes_tratamiento SET orden_entrega = $1 WHERE id = $2 AND id_ruta = $3`,
                            [i + 1, idTrat, id]
                        );
                    }
                } else if (typeof item === 'string' && item.toUpperCase().startsWith('PR-')) {
                    const idProsp = parseInt(item.toUpperCase().replace('PR-', ''), 10);
                    if (!isNaN(idProsp)) {
                        await client.query(
                            `UPDATE public.bunker_prospectos SET orden_entrega = $1, updated_at = NOW() WHERE id = $2 AND id_ruta = $3`,
                            [i + 1, idProsp, id]
                        );
                    }
                } else if (typeof item === 'string' && item.toUpperCase().startsWith('SOB-')) {
                    const idSobre = parseInt(item.toUpperCase().replace('SOB-', ''), 10);
                    if (!isNaN(idSobre)) {
                        await client.query(
                            `UPDATE public.factura_pagos_efectivo SET orden_entrega = $1, fecha_actualizacion = NOW() WHERE id = $2 AND id_ruta = $3`,
                            [i + 1, idSobre, id]
                        );
                    }
                } else if (esIdNodoLocal(item)) {
                    const idNl = parsearIdNodoLocal(item);
                    if (idNl) {
                        await client.query(
                            `UPDATE public.nodos_pedidos_vecinos SET orden_entrega_lamda = $1, updated_at = NOW() WHERE id = $2 AND id_ruta_lamda = $3`,
                            [i + 1, idNl, id]
                        );
                    }
                } else if (esIdPoolOrden(item)) {
                    const idPm = parsearIdPoolOrden(item);
                    if (idPm) {
                        await client.query(
                            `UPDATE public.pool_ordenes SET orden_entrega_lamda = $1, updated_at = NOW() WHERE id = $2 AND id_ruta_lamda = $3`,
                            [i + 1, idPm, id]
                        );
                    }
                } else {
                    const idPresu = parseInt(item, 10);
                    if (!isNaN(idPresu)) {
                        await client.query(
                            `UPDATE presupuestos SET orden_entrega = $1 WHERE id = $2 AND id_ruta = $3`,
                            [i + 1, idPresu, id]
                        );
                    }
                }
            }
            await sincronizarParadasFisicasEnRuta(client, id);
            await client.query('COMMIT');
            res.json({ success: true, message: 'Reordenado via PWA' });
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
    } catch(err) { res.status(500).json({ success: false, error: err.message }); }
});

/**
 * @route GET /api/logistica/movil/geocodificar-ar
 * @desc Geocodificador rápido (La Plata / Argentina) para corregir pin NL-* desde PWA Móvil
 */
router.get('/geocodificar-ar', validarTokenMovil, async (req, res) => {
    try {
        const data = await geocodificarDireccionArgentina(req.query.q || '', {
            partido_hint: req.query.partido || 'La Plata'
        });
        res.json({ success: true, ok: true, ...data });
    } catch (error) {
        console.error('❌ [MOVIL] Error en GET /geocodificar-ar:', error.message);
        res.status(error.statusCode || 400).json({ success: false, ok: false, error: error.message });
    }
});

/**
 * @route PUT /api/logistica/movil/rutas/nodo-local/:pedidoId/ubicacion
 * @desc Actualizar pin/coordenadas de una parada NL-* desde PWA Móvil Chofer
 */
router.put('/rutas/nodo-local/:pedidoId/ubicacion', validarTokenMovil, async (req, res) => {
    try {
        const payload = { ...(req.body || {}) };
        if (!payload.gps_origen) {
            payload.gps_origen = 'LOGISTICA_MANUAL';
        }
        const resultado = await actualizarUbicacionNodoLocal(req.db, req.params.pedidoId, payload);
        res.json({ success: true, ok: true, ...resultado });
    } catch (error) {
        console.error('❌ [MOVIL] Error en PUT /rutas/nodo-local/:pedidoId/ubicacion:', error.message);
        res.status(error.statusCode || 400).json({ success: false, ok: false, error: error.message });
    }
});

/**
 * @route PUT /api/logistica/movil/pedidos/:id/domicilio
 * @desc Persistir cambio de domicilio alternativo On-The-Fly
 */
router.put('/pedidos/:id/domicilio', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    const { id_domicilio_entrega, ids_parada } = req.body;
    try {
        const listaIds = Array.isArray(ids_parada) && ids_parada.length > 0 ? ids_parada : [id];
        for (const rawItem of listaIds) {
            const idStr = String(rawItem || '').trim();
            if (!idStr) continue;
            if (idStr.toUpperCase().startsWith('SOB-')) {
                const cleanSobreId = parseInt(idStr.toUpperCase().replace('SOB-', ''), 10);
                if (!isNaN(cleanSobreId)) {
                    await req.db.query(`UPDATE public.factura_pagos_efectivo SET id_domicilio_entrega = $1, fecha_actualizacion = NOW() WHERE id = $2`, [id_domicilio_entrega, cleanSobreId]);
                }
            } else if (idStr.toUpperCase().startsWith('RT-')) {
                const cleanRtId = parseInt(idStr.toUpperCase().replace('RT-', ''), 10);
                if (!isNaN(cleanRtId)) {
                    await req.db.query(`UPDATE ordenes_tratamiento SET id_domicilio_entrega = $1 WHERE id = $2`, [id_domicilio_entrega, cleanRtId]);
                }
            } else {
                const cleanPresuId = parseInt(idStr, 10);
                if (!isNaN(cleanPresuId)) {
                    await req.db.query(`UPDATE presupuestos SET id_domicilio_entrega = $1 WHERE id = $2`, [id_domicilio_entrega, cleanPresuId]);
                }
            }
        }
        res.json({ success: true });
    } catch(err) { res.status(500).json({ success: false, error: err.message }); }
});

/**
 * @route GET /api/logistica/movil/rutas/:id/destinatarios-inicio
 * @desc Obtener clientes, tipo de parada y destinatarios de WhatsApp para modal de inicio de ruta
 */
router.get('/rutas/:id/destinatarios-inicio', validarTokenMovil, async (req, res) => {
    try {
        const { id } = req.params;
        const margenSalidaMin = Number(req.query.margen_salida_min);
        const origenLat = req.query.origen_lat != null ? Number(req.query.origen_lat) : null;
        const origenLng = req.query.origen_lng != null ? Number(req.query.origen_lng) : null;
        const { clientes, resumen_eta } = await obtenerDestinatariosYResumenInicioRuta(id, {
            margen_salida_min: Number.isFinite(margenSalidaMin) ? margenSalidaMin : 0,
            origen_lat: Number.isFinite(origenLat) ? origenLat : null,
            origen_lng: Number.isFinite(origenLng) ? origenLng : null,
            forzarFallbackLocal: req.query?.fallback_local === '1'
        });
        res.json({ success: true, clientes, resumen_eta });
    } catch (error) {
        console.error(`❌ [MOVIL] Error obteniendo destinatarios de inicio de ruta ${req.params.id}:`, error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * @route PUT /api/logistica/movil/rutas/:id/estado
 * @desc Cambiar estado a EN_CAMINO o regresar a ARMANDO desde PWA con despacho opcional de WhatsApps
 */
router.put('/rutas/:id/estado', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    const {
        estado,
        notificar_clientes,
        clientes_ids,
        incluir_horario,
        incluir_horario_estimado,
        margen_salida_min,
        origen_lat,
        origen_lng,
        ventanas_por_cliente
    } = req.body;
    const incluirHorario = (incluir_horario ?? incluir_horario_estimado) !== false;
    const margenMin = Number.isFinite(Number(margen_salida_min)) ? Number(margen_salida_min) : 0;
    const oLat = (origen_lat != null && origen_lat !== '' && Number.isFinite(Number(origen_lat))) ? Number(origen_lat) : null;
    const oLng = (origen_lng != null && origen_lng !== '' && Number.isFinite(Number(origen_lng))) ? Number(origen_lng) : null;
    const ventanasPorCliente = (ventanas_por_cliente && typeof ventanas_por_cliente === 'object') ? ventanas_por_cliente : {};

    try {
        let resumenEta = null;
        if (estado === 'EN_CAMINO') {
            let calculoEta = null;
            let persistRes = { ventanasPorPedidoNodoMap: new Map() };
            try {
                calculoEta = await obtenerDestinatariosYResumenInicioRuta(id, {
                    margen_salida_min: margenMin,
                    origen_lat: oLat,
                    origen_lng: oLng
                });
                resumenEta = calculoEta.resumen_eta || null;
                persistRes = await persistirVentanasInicioRuta(
                    req.db,
                    id,
                    calculoEta.clientes,
                    calculoEta.resumen_eta,
                    { incluirHorario, ventanasPorCliente }
                );
            } catch (errEta) {
                console.warn(`[MOVIL] ⚠️ Error no bloqueante calculando/persistiendo ETA en ruta #${id}:`, errEta.message);
            }

            await req.db.query(`UPDATE rutas SET estado = $1, fecha_salida = NOW() WHERE id = $2`, [estado, id]);
            await marcarNodosLocalesEnCamino(req.db, id, {
                ventanasPorPedidoMap: persistRes.ventanasPorPedidoNodoMap
            });
            await marcarPoolOrdenesEnCamino(req.db, id, req.user?.id || null);

            // Despachar notificaciones asíncronas en background si fueron requeridas
            if (notificar_clientes === true && Array.isArray(clientes_ids) && clientes_ids.length > 0) {
                const clientesPre = calculoEta?.clientes || null;
                setImmediate(async () => {
                    try {
                        await despacharNotificacionesInicioRuta(id, clientes_ids, {
                            incluir_horario: incluirHorario,
                            margen_salida_min: margenMin,
                            origen_lat: oLat,
                            origen_lng: oLng,
                            ventanas_por_cliente: ventanasPorCliente,
                            clientes_precalculados: clientesPre
                        });
                    } catch (errNoti) {
                        console.error(`[MOVIL] ⚠️ Error en background al despachar notificaciones de inicio para ruta #${id}:`, errNoti.message);
                    }
                });
            }
        } else {
            await req.db.query(`UPDATE rutas SET estado = $1 WHERE id = $2`, [estado, id]);
            if (estado === 'ARMANDO') {
                await revertirNodosLocalesAAsignado(req.db, id);
                await revertirPoolOrdenesAAsignado(req.db, id);
            }
        }
        res.json({ 
            success: true, 
            message: `Ruta movida a ${estado}`, 
            notificados: (notificar_clientes && clientes_ids) ? clientes_ids.length : 0,
            resumen_eta: resumenEta
        });
    } catch(err) { res.status(500).json({ success: false, error: err.message }); }
});

/**
 * @route PUT /api/logistica/movil/rutas/:id/pausa
 * @desc Alternar estado de pausa y calcular telemetría
 */
router.put('/rutas/:id/pausa', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    const { en_pausa } = req.body;
    try {
        if (en_pausa) {
            await req.db.query(
                `UPDATE rutas SET en_pausa = true, inicio_ultima_pausa = NOW() WHERE id = $1`,
                [id]
            );
            res.json({ success: true, message: 'Ruta en pausa' });
        } else {
            await req.db.query(
                `UPDATE rutas 
                 SET en_pausa = false, 
                     tiempo_pausado_minutos = COALESCE(tiempo_pausado_minutos, 0) + FLOOR(EXTRACT(EPOCH FROM (NOW() - inicio_ultima_pausa))/60),
                     inicio_ultima_pausa = NULL
                 WHERE id = $1 AND en_pausa = true`,
                [id]
            );
            res.json({ success: true, message: 'Ruta reanudada' });
        }
    } catch(err) { 
        res.status(500).json({ success: false, error: err.message }); 
    }
});

/**
 * @route DELETE /api/logistica/movil/rutas/:id/pedidos/:presupuestoId
 * @desc Quitar pedido dinámicamente de una ruta, eludiendo bloqueo de "EN_CAMINO"
 */
router.delete('/rutas/:id/pedidos/:presupuestoId', validarTokenMovil, async (req, res) => {
    const { id, presupuestoId } = req.params;
    try {
        if (String(presupuestoId).startsWith('RT-')) {
            const idOrden = presupuestoId.replace('RT-', '');
            const checkRt = await req.db.query(
                `SELECT estado_logistico FROM ordenes_tratamiento WHERE id = $1 AND id_ruta = $2`,
                [idOrden, id]
            );
            if (checkRt.rows.length > 0 && ['EN_CAMINO', 'ENTREGADO', 'RETIRADO', 'INGRESADO_LOCAL'].includes(checkRt.rows[0].estado_logistico)) {
                return res.status(400).json({
                    success: false,
                    error: `Imposible desvincular: El retiro RT-${idOrden} ya fue subido al camión y debe permanecer en la Hoja de Ruta.`
                });
            }
            await req.db.query(
                `UPDATE ordenes_tratamiento 
                 SET id_ruta = NULL,
                     orden_entrega = 999
                 WHERE id = $1 AND id_ruta = $2 AND estado_logistico NOT IN ('EN_CAMINO', 'ENTREGADO', 'RETIRADO', 'INGRESADO_LOCAL')`,
                [idOrden, id]
            );
        } else if (String(presupuestoId).startsWith('PR-')) {
            const idProsp = parseInt(String(presupuestoId).replace('PR-', ''), 10);
            await req.db.query(
                `UPDATE public.bunker_prospectos
                 SET id_ruta = NULL, en_pool_logistica = true, orden_entrega = 999, estado_ruta = 'PENDIENTE', updated_at = NOW()
                 WHERE id = $1 AND id_ruta = $2`,
                [idProsp, id]
            );
        } else if (String(presupuestoId).startsWith('SOB-')) {
            const idSobre = parseInt(String(presupuestoId).replace('SOB-', ''), 10);
            const checkSobre = await req.db.query(
                `SELECT estado, codigo_sobre FROM public.factura_pagos_efectivo WHERE id = $1 AND id_ruta = $2`,
                [idSobre, id]
            );
            if (checkSobre.rows.length === 0) {
                return res.status(404).json({ success: false, error: 'Sobre no encontrado en esta ruta.' });
            }
            if (['EN_TRANSITO', 'RECIBIDO_LOCAL', 'ACREDITADO'].includes(checkSobre.rows[0].estado)) {
                return res.status(400).json({
                    success: false,
                    error: `Imposible desvincular: El sobre ${checkSobre.rows[0].codigo_sobre} ya fue RETIRADO.`
                });
            }
            await req.db.query(
                `UPDATE public.factura_pagos_efectivo 
                 SET id_ruta = NULL, orden_entrega = 999, fecha_actualizacion = NOW()
                 WHERE id = $1 AND id_ruta = $2`,
                [idSobre, id]
            );
        } else if (esIdNodoLocal(presupuestoId)) {
            const idNl = parsearIdNodoLocal(presupuestoId);
            const checkNl = await req.db.query(
                `SELECT codigo_pedido, estado_entrega_lamda, motivo_ausencia FROM public.nodos_pedidos_vecinos WHERE id = $1::int AND id_ruta_lamda = $2::int`,
                [idNl, id]
            );
            if (checkNl.rows.length > 0 && String(checkNl.rows[0].estado_entrega_lamda || '').toUpperCase() === 'ENTREGADO') {
                return res.status(400).json({
                    success: false,
                    error: `Imposible desvincular: El pedido #${checkNl.rows[0].codigo_pedido} ya fue ENTREGADO.`
                });
            }
            await req.db.query(
                `UPDATE public.nodos_pedidos_vecinos
                 SET id_ruta_lamda = NULL,
                     orden_entrega_lamda = NULL,
                     estado_entrega_lamda = CASE WHEN COALESCE(motivo_ausencia, '') <> '' THEN 'REPROGRAMADO' ELSE 'PENDIENTE_ASIGNAR' END,
                     secuencia_operativa_lamda = CASE
                         WHEN COALESCE(estado_operativo, '') IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO') THEN secuencia_operativa_lamda
                         ELSE 'Pedido_Listo'
                     END,
                     en_hoja_ruta = false,
                     updated_at = NOW()
                 WHERE id = $1::int AND id_ruta_lamda = $2::int`,
                [idNl, id]
            );
            await req.db.query(
                `UPDATE public.nodos_pedidos_envios_postales
                 SET estado_envio = 'LISTO_RUTA_LAMDA', updated_at = NOW()
                 WHERE pedido_id = $1::int AND COALESCE(estado_envio, '') <> 'ENTREGADO'`,
                [idNl]
            );
            await req.db.query(
                `UPDATE public.presupuestos
                 SET estado = 'Presupuesto/Orden',
                     secuencia = 'Pedido_Listo',
                     estado_logistico = 'EN_RUTA_LOCAL_NODO',
                     fecha_actualizacion = CURRENT_TIMESTAMP AT TIME ZONE 'America/Argentina/Buenos_Aires'
                 WHERE id IN (
                     SELECT presupuesto_id_local
                     FROM public.nodos_pedidos_vecinos
                     WHERE id = $1::int
                       AND presupuesto_id_local IS NOT NULL
                       AND COALESCE(estado_operativo, '') NOT IN ('ENTREGADO', 'ENTREGADO_VECINO', 'ANULADO')
                 )`,
                [idNl]
            );
        } else if (esIdPoolOrden(presupuestoId)) {
            const idPm = parsearIdPoolOrden(presupuestoId);
            const checkPm = await req.db.query(
                `SELECT codigo_orden, cajas_entregadas, cajas_aprobadas_qc FROM public.pool_ordenes WHERE id = $1::bigint AND id_ruta_lamda = $2::int`,
                [idPm, id]
            );
            if (checkPm.rows.length > 0 && Number(checkPm.rows[0].cajas_entregadas || 0) >= Number(checkPm.rows[0].cajas_aprobadas_qc || 0)) {
                return res.status(400).json({
                    success: false,
                    error: `Imposible desvincular: la orden ${checkPm.rows[0].codigo_orden} ya completó la entrega de sus cajas aprobadas.`
                });
            }
            await req.db.query(
                `UPDATE public.pool_ordenes
                 SET id_ruta_lamda = NULL,
                     orden_entrega_lamda = 999,
                     estado_logistico_lamda = CASE WHEN cajas_entregadas > 0 THEN 'ENTREGADO_PARCIAL' ELSE 'PENDIENTE_ASIGNAR' END,
                     estado = CASE WHEN cajas_entregadas > 0 THEN 'ENTREGADA_PARCIAL' ELSE 'EN_DEPOSITO_LAMDA' END,
                     updated_at = NOW()
                 WHERE id = $1::bigint AND id_ruta_lamda = $2::int`,
                [idPm, id]
            );
        } else {
            const check = await req.db.query(
                `SELECT estado_logistico, estado FROM presupuestos WHERE id = $1 AND id_ruta = $2`,
                [presupuestoId, id]
            );
            if (check.rows.length === 0) {
                return res.status(404).json({ success: false, error: 'Pedido no encontrado en esta ruta.' });
            }
            const p = check.rows[0];
            if (p.estado_logistico === 'ENTREGADO' || p.estado_logistico === 'RETIRADO' || p.estado === 'Entregado' || p.estado === 'Retirado') {
                return res.status(400).json({ 
                    success: false, 
                    error: 'Imposible desvincular: Este pedido ya fue ENTREGADO/RETIRADO y debe permanecer en la Hoja de Ruta para su asentamiento.' 
                });
            }
            await req.db.query(
                `UPDATE presupuestos 
                 SET id_ruta = NULL,
                     estado = CASE WHEN tipo_comprobante = 'Orden de Retiro' THEN 'Orden de Retiro' ELSE estado END,
                     estado_logistico = 'PENDIENTE_ASIGNAR',
                     secuencia = 'Pedido_Listo',
                     orden_entrega = NULL,
                     fecha_asignacion_ruta = NULL 
                 WHERE id = $1 AND id_ruta = $2`,
                [presupuestoId, id]
            );
        }
        res.json({ success: true, message: 'Excepción de calle: Pedido desvinculado hacia Pendientes' });
    } catch(err) { res.status(500).json({ success: false, error: err.message }); }
});

/**
 * @route DELETE /api/logistica/movil/rutas/:id
 * @desc Eliminar ruta (Solo si está completamente vacía)
 */
router.delete('/rutas/:id', validarTokenMovil, async (req, res) => {
    const { id } = req.params;
    try {
        const result = await req.db.query(`SELECT count(id) as count FROM presupuestos WHERE id_ruta = $1`, [id]);
        if (parseInt(result.rows[0].count) > 0) {
            return res.status(400).json({ success: false, error: 'No se puede eliminar la ruta: Debe vaciarse quitando las paradas primero.' });
        }
        await req.db.query(`DELETE FROM rutas WHERE id = $1`, [id]);
        res.json({ success: true, message: 'Hoja de ruta eliminada exitosamente' });
    } catch(err) { res.status(500).json({ success: false, error: err.message }); }
});

console.log('📋 [MOVIL] Rutas disponibles:');
console.log('   - POST   /api/logistica/movil/login');
console.log('   - GET    /api/logistica/movil/mis-rutas');
console.log('   - GET    /api/logistica/movil/ruta-activa[?id=X]');
console.log('   - GET    /api/logistica/movil/pedidos/:id/detalles');
console.log('   - POST   /api/logistica/movil/entregas/confirmar');
console.log('   - POST   /api/logistica/movil/rutas/finalizar');
console.log('   - PUT    /api/logistica/movil/rutas/:id/reordenar');
console.log('   - PUT    /api/logistica/movil/pedidos/:id/domicilio');

module.exports = router;
