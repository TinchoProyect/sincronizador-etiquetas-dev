/**
 * Controlador de Clientes Búnker
 * Maneja las peticiones HTTP CRUD e implementa la sanitización preventiva del campo lomas_soft_id
 * y cuit_cuil transformando cadenas vacías, indefinidas o con espacios en null absoluto para evitar colisiones
 * del constraint UNIQUE de PostgreSQL.
 */

const ClientesBunkerModel = require('../models/clientesBunkerModel');
const DomiciliosModel = require('../models/domiciliosModel');
const arcaService = require('../services/arcaService');
const { pool } = require('../config/database');
const { createClient } = require('@supabase/supabase-js');
const { sincronizarTodoElDirectorioB2B } = require('../services/b2bDirectorySyncService');
const nodosBarrialesService = require('../../produccion/services/nodosBarrialesService');
const {
    esModoLaboratorioBloqueadoB2B,
    esEmailPlaceholderInterno,
    sanitizarEmailReal,
    normalizarTelefonoCanonicoAR,
    normalizarConfigDestinatariosSaldo,
    resolverDestinatariosSaldoCliente,
    parsearListaWhatsappRaw
} = require('../services/portalB2BAccesoService');
const whatsappMensajesService = require('../../shared/whatsappMensajesService');
const whatsappPermisosService = require('../../shared/whatsappPermisosService');

let _esquemaNodosReadyPromise = null;
let _esquemaNodosReadyDone = false;
function asegurarEsquemaNodosOnce() {
    if (!_esquemaNodosReadyPromise) {
        _esquemaNodosReadyPromise = nodosBarrialesService.asegurarEsquemaNodosBarriales()
            .then(() => { _esquemaNodosReadyDone = true; })
            .catch(err => {
                _esquemaNodosReadyPromise = null;
                console.warn('⚠️ [CLIENTES-BUNKER] No se pudo verificar esquema Nodos Barriales:', err.message);
            });
    }
    return _esquemaNodosReadyPromise;
}

const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY;

const supabaseAdmin = (!esModoLaboratorioBloqueadoB2B() && SUPABASE_URL && SUPABASE_KEY) 
    ? createClient(SUPABASE_URL, SUPABASE_KEY, {
        auth: { autoRefreshToken: false, persistSession: false }
      })
    : null;

const B2B_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutos
let _b2bActiveIdsSet = new Set();
let _b2bCacheLoadedAt = 0;
let _b2bRefreshInFlight = null;

function conTimeoutRemoto(promise, ms = 3500) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('TIMEOUT_REMOTO')), ms))
    ]);
}

async function refrescarClienteIdsActivosB2BEnFondo() {
    if (!supabaseAdmin) return _b2bActiveIdsSet;
    if (_b2bRefreshInFlight) return _b2bRefreshInFlight;

    _b2bRefreshInFlight = (async () => {
        const activeSet = new Set();
        const esEmailFicticio = (em) => {
            const clean = String(em || '').trim().toLowerCase();
            return !clean || clean.endsWith('@lamdaclientes.com') || clean.endsWith('@b2b.lamdaser.com') || clean.endsWith('@lamda.com.ar');
        };

        const [profsRes, usersRes, telemRes] = await Promise.allSettled([
            conTimeoutRemoto(
                supabaseAdmin.from('clientes_b2b_perfiles').select('cliente_id, email'),
                3500
            ),
            conTimeoutRemoto(
                supabaseAdmin.auth.admin.listUsers(),
                3500
            ),
            conTimeoutRemoto(
                supabaseAdmin
                    .from('telemetria_accesos')
                    .select('cliente_nombre')
                    .like('cliente_nombre', 'CB-%')
                    .order('id', { ascending: false })
                    .limit(1000),
                3500
            )
        ]);

        if (profsRes.status === 'fulfilled' && Array.isArray(profsRes.value?.data)) {
            profsRes.value.data.forEach(p => {
                if (p.cliente_id && !esEmailFicticio(p.email)) activeSet.add(p.cliente_id);
            });
        }
        if (usersRes.status === 'fulfilled' && Array.isArray(usersRes.value?.data?.users)) {
            usersRes.value.data.users.forEach(u => {
                const cid = u.app_metadata?.cliente_id || u.user_metadata?.cliente_id;
                if (cid && (u.last_sign_in_at || !esEmailFicticio(u.email))) activeSet.add(cid);
            });
        }
        if (telemRes.status === 'fulfilled' && Array.isArray(telemRes.value?.data)) {
            telemRes.value.data.forEach(t => {
                if (t.cliente_nombre && t.cliente_nombre.startsWith('CB-')) activeSet.add(t.cliente_nombre);
            });
        }

        if (activeSet.size > 0 || _b2bCacheLoadedAt === 0) {
            _b2bActiveIdsSet = activeSet;
            _b2bCacheLoadedAt = Date.now();
        }
        return _b2bActiveIdsSet;
    })()
        .catch(() => _b2bActiveIdsSet)
        .finally(() => { _b2bRefreshInFlight = null; });

    return _b2bRefreshInFlight;
}

function obtenerSetClientesActivosB2BInstantaneo() {
    if (supabaseAdmin && (Date.now() - _b2bCacheLoadedAt > B2B_CACHE_TTL_MS)) {
        refrescarClienteIdsActivosB2BEnFondo().catch(() => {});
    }
    return _b2bActiveIdsSet;
}

// Precalentar esquema de Nodos y caché B2B en segundo plano al iniciar el módulo (cero bloqueo en GET)
setImmediate(() => {
    asegurarEsquemaNodosOnce();
    refrescarClienteIdsActivosB2BEnFondo().catch(() => {});
});

/**
 * Validador oficial de CUIT/CUIL basado en ponderadores de Módulo 11 (Adaptación de Blueprint ARCA).
 * @param {string} cuit - CUIT a validar.
 * @returns {boolean} Verdadero si es válido, falso de lo contrario.
 */
function validarCuit(cuit) {
    if (!cuit) return true; // Tolerancia a nulos/vacíos
    const raw = String(cuit).replace(/[^0-9]/g, '');
    if (raw.length === 0) return true; // Tolerancia a campos vacíos
    if (raw.length !== 11) return false;

    const cuitPre = raw.substring(0, 2);
    const cuitDig = parseInt(raw.substring(10, 11), 10);
    const validPrefixes = ['20', '23', '24', '27', '30', '33', '34'];
    if (!validPrefixes.includes(cuitPre)) return false;

    const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < 10; i++) {
        sum += parseInt(raw[i], 10) * weights[i];
    }
    
    let calculated = 11 - (sum % 11);
    if (calculated === 11) calculated = 0;
    if (calculated === 10) return false;
    
    return calculated === cuitDig;
}

function esCuitPersonaFisica(cuit11) {
    return /^(20|23|24|27)\d{9}$/.test(String(cuit11 || '').replace(/[^0-9]/g, ''));
}

function extraerDniDesdeCuit(cuit11) {
    const raw = String(cuit11 || '').replace(/[^0-9]/g, '');
    if (!esCuitPersonaFisica(raw)) return null;
    const dni = raw.substring(2, 10).replace(/^0+/, '');
    return /^\d{7,8}$/.test(dni) ? dni : null;
}

function validarDni(dni) {
    if (!dni) return true;
    const raw = String(dni).replace(/[^0-9]/g, '');
    if (raw.length === 0) return true;
    return /^\d{7,8}$/.test(raw);
}

/**
 * Normaliza documento fiscal desde los campos cuit_cuil, dni o documento unificado.
 * - Vacío: permitido (Consumidor Final sin documento)
 * - 7–8 dígitos: DNI válido
 * - 11 dígitos (Módulo 11): CUIT/CUIL válido (y si es persona física Consumidor Final, extrae DNI si falta)
 */
function normalizarDocumentoFiscal({ cuit_cuil, dni, documento, condicion_iva }) {
    let cuitClean = cuit_cuil !== undefined && cuit_cuil !== null ? String(cuit_cuil).replace(/[^0-9]/g, '') : '';
    let dniClean = dni !== undefined && dni !== null ? String(dni).replace(/[^0-9]/g, '') : '';
    const docClean = documento !== undefined && documento !== null ? String(documento).replace(/[^0-9]/g, '') : '';

    // Si vino por campo unificado `documento`
    if (docClean.length > 0) {
        if (docClean.length >= 7 && docClean.length <= 8) {
            dniClean = docClean;
            if (!cuitClean) cuitClean = '';
        } else if (docClean.length === 11) {
            cuitClean = docClean;
        } else {
            return {
                valido: false,
                error: 'El documento ingresado no es válido. Ingresá un DNI (7 u 8 dígitos), un CUIT/CUIL de 11 dígitos o dejalo vacío para Consumidor Final.'
            };
        }
    }

    // Compatibilidad: si el frontend envió 7–8 dígitos en `cuit_cuil`, reclasificar limpiamente como DNI
    if (cuitClean.length >= 7 && cuitClean.length <= 8 && dniClean.length === 0) {
        dniClean = cuitClean;
        cuitClean = '';
    }

    if (cuitClean.length > 0 && !validarCuit(cuitClean)) {
        return {
            valido: false,
            error: 'El CUIT/CUIL ingresado no es válido (debe tener 11 dígitos válidos según Módulo 11, o 7–8 dígitos si es DNI).'
        };
    }

    if (dniClean.length > 0 && !validarDni(dniClean)) {
        return {
            valido: false,
            error: 'El DNI ingresado no es válido (debe tener 7 u 8 dígitos).'
        };
    }

    const condNorm = String(condicion_iva || 'Consumidor Final').trim().toLowerCase();
    const esConsumidorFinal = !condNorm || condNorm.includes('consumidor');

    // Si es persona física (20/23/24/27) Consumidor Final con CUIL y sin DNI explícito, autocompletar DNI extraído
    if (cuitClean.length === 11 && dniClean.length === 0 && esConsumidorFinal && esCuitPersonaFisica(cuitClean)) {
        const extraido = extraerDniDesdeCuit(cuitClean);
        if (extraido) dniClean = extraido;
    }

    return {
        valido: true,
        cuit_cuil: cuitClean.length > 0 ? cuitClean : null,
        dni: dniClean.length > 0 ? dniClean : null
    };
}

/**
 * Traduce errores PostgreSQL 23505 (UNIQUE violation) en respuestas HTTP 409 legibles para el operador.
 */
function traducirErrorUniquePg(error) {
    if (!error || error.code !== '23505') return null;
    const constraint = String(error.constraint || '');
    const detail = String(error.detail || '');

    if (constraint.includes('email_portal')) {
        return {
            status: 409,
            code: 'EMAIL_PORTAL_DUPLICADO',
            error: `El correo de acceso al Portal B2B ya está asignado a otro cliente (${detail || 'correo duplicado'}). Verificá la sección "Acceso al Portal B2B".`
        };
    }
    if (constraint.includes('lomas_soft_id')) {
        return {
            status: 409,
            code: 'LOMAS_ID_DUPLICADO',
            error: `El ID externo de Lomas Soft ya está asociado a otro cliente (${detail || 'ID duplicado'}).`
        };
    }
    if (constraint.includes('codigo_bunker_cliente')) {
        return {
            status: 409,
            code: 'CODIGO_BUNKER_DUPLICADO',
            error: `El código Búnker ya está registrado por otro cliente (${detail || 'código duplicado'}).`
        };
    }
    return {
        status: 409,
        code: 'REGISTRO_DUPLICADO',
        error: `Ya existe otro cliente con ese dato único (${constraint || detail || 'clave duplicada'}).`
    };
}

/**
 * Obtener listado de todos los clientes búnker, con soporte opcional de búsqueda por query string.
 */
exports.obtenerTodos = async (req, res) => {
    try {
        const { search } = req.query;
        if (!_esquemaNodosReadyDone) {
            await asegurarEsquemaNodosOnce();
        }
        const clientes = await ClientesBunkerModel.obtenerTodos({ search });
        const activeSet = obtenerSetClientesActivosB2BInstantaneo();

        const dataConOnboarding = clientes.map(c => ({
            ...c,
            onboarding_completado: c.onboarding_completado === true || activeSet.has(c.codigo_bunker_cliente)
        }));

        res.json({ success: true, data: dataConOnboarding });
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error al obtener clientes:', error);
        res.status(500).json({ success: false, error: 'Error al consultar el listado de clientes.' });
    }
};

/**
 * Obtener un cliente búnker específico por su ID secuencial.
 */
exports.obtenerPorId = async (req, res) => {
    try {
        const { id } = req.params;
        const cliente = await ClientesBunkerModel.obtenerPorId(id);
        if (!cliente) {
            return res.status(404).json({ success: false, error: 'Cliente no encontrado.' });
        }

        const activeSet = obtenerSetClientesActivosB2BInstantaneo();
        const onboarding_completado = cliente.onboarding_completado === true || activeSet.has(cliente.codigo_bunker_cliente);

        res.json({ 
            success: true, 
            data: { 
                ...cliente, 
                onboarding_completado 
            } 
        });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error al obtener cliente con ID ${req.params.id}:`, error);
        res.status(500).json({ success: false, error: 'Error al consultar la ficha del cliente.' });
    }
};

/**
 * Sugerir un código legacy (Lomasoft ID) único de 3 dígitos disponible
 */
exports.sugerirLegacy = async (req, res) => {
    try {
        const idsAsignados = await ClientesBunkerModel.obtenerTodosLomasSoftIds();
        
        let maxNum = 0;
        idsAsignados.forEach(id => {
            const num = parseInt(id, 10);
            // Excluir rango reservado 9000+ utilizado por Nodos Barriales (ej: 9001 = Lo de Mati)
            if (!isNaN(num) && num < 9000 && num > maxNum) {
                maxNum = num;
            }
        });

        // Verificar también el máximo existente en public.clientes (< 9000) para garantizar cero colisiones en UPSERT
        try {
            const rLegacy = await pool.query(`SELECT COALESCE(MAX(cliente_id), 0) AS max_legacy FROM public.clientes WHERE cliente_id < 9000`);
            const maxLegacy = parseInt(rLegacy.rows[0]?.max_legacy || 0, 10);
            if (!isNaN(maxLegacy) && maxLegacy > maxNum) {
                maxNum = maxLegacy;
            }
        } catch (errLeg) {
            console.warn('⚠️ [CLIENTES-BUNKER] No se pudo consultar MAX(cliente_id) en public.clientes:', errLeg.message);
        }
        
        // Si el máximo encontrado es mayor a 0, sumamos 1. Si no, empezamos en la base 100.
        let sugerido = maxNum > 0 ? maxNum + 1 : 100;
        
        // Formatear con padding de ceros a la izquierda (mínimo 4 dígitos para consistencia con Lomasoft)
        const codigoSugerido = sugerido.toString().padStart(4, '0');
        console.log(`💡 [CLIENTES-BUNKER] Sugiriendo código legacy disponible (MAX + 1): "${codigoSugerido}"`);
        
        res.json({ success: true, codigoSugerido });
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error al sugerir código legacy:', error);
        res.status(500).json({ success: false, error: 'Error al sugerir código legacy disponible.' });
    }
};

/**
 * Dar de alta un nuevo cliente búnker sanitizando el ID externo de Lomas Soft e información fiscal.
 */
exports.crear = async (req, res) => {
    try {
        const { codigo_bunker_cliente, cliente_nombre, condicion_iva, domicilio_fiscal, provincia, estado_clave, categoria_monotributo, actividad_principal, whatsapp_facturas, email_facturas, canal_envio_preferido, confirmarCuitDuplicado, email_portal, email_portal_nombre, email_portal_cargo, preferencia_facturacion, documento } = req.body;
        let { lomas_soft_id, cuit_cuil, dni, razon_social } = req.body;

        const prefFacturacion = ['ARCA', 'INTERNO', 'PREGUNTAR'].includes(preferencia_facturacion)
            ? preferencia_facturacion
            : 'PREGUNTAR';

        // 1. Validaciones de presencia: único campo humano obligatorio es cliente_nombre
        if (!cliente_nombre || !String(cliente_nombre).trim()) {
            return res.status(400).json({ success: false, error: 'El nombre comercial del cliente es requerido.' });
        }
        const nombreLimpio = String(cliente_nombre).trim();
        const razonSocialLimpia = (razon_social && String(razon_social).trim())
            ? String(razon_social).trim()
            : nombreLimpio;
        const condicionIvaFinal = (condicion_iva && String(condicion_iva).trim())
            ? String(condicion_iva).trim()
            : 'Consumidor Final';

        // 2. Validación y clasificación inteligente de documento (vacío / DNI 7-8 / CUIT-CUIL 11)
        const docRes = normalizarDocumentoFiscal({
            cuit_cuil,
            dni,
            documento,
            condicion_iva: condicionIvaFinal
        });
        if (!docRes.valido) {
            return res.status(400).json({ success: false, error: docRes.error });
        }
        cuit_cuil = docRes.cuit_cuil;
        dni = docRes.dni;

        // 3. Sanitización preventiva de lomas_soft_id (ID externo)
        if (lomas_soft_id === undefined || lomas_soft_id === null || (typeof lomas_soft_id === 'string' && !lomas_soft_id.trim())) {
            lomas_soft_id = null;
        } else {
            lomas_soft_id = String(lomas_soft_id).trim();
            // Alinear códigos numéricos (como los autogenerados de 3 dígitos) a 4 dígitos para compatibilidad legacy
            if (/^[0-9]+$/.test(lomas_soft_id)) {
                lomas_soft_id = lomas_soft_id.padStart(4, '0');
            }
        }

        // 4. Sanitización de email_portal
        const emailPortalLimpio = (email_portal && String(email_portal).trim())
            ? String(email_portal).trim().toLowerCase()
            : null;
        if (emailPortalLimpio && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailPortalLimpio)) {
            return res.status(400).json({ success: false, error: `El correo de acceso al Portal B2B "${emailPortalLimpio}" no tiene un formato válido.` });
        }

        // 5. Sanitizar y validar código local solo si fue provisto
        let codigoLimpio = null;
        if (codigo_bunker_cliente && String(codigo_bunker_cliente).trim()) {
            codigoLimpio = String(codigo_bunker_cliente).trim().toUpperCase();
            
            // Control de unicidad de código búnker local
            const clienteExistenteCodigo = await ClientesBunkerModel.obtenerPorCodigoBunker(codigoLimpio);
            if (clienteExistenteCodigo) {
                return res.status(409).json({
                    success: false,
                    code: 'CODIGO_BUNKER_DUPLICADO',
                    clienteNombre: clienteExistenteCodigo.cliente_nombre,
                    error: `El código búnker "${codigoLimpio}" ya está registrado por el cliente "${clienteExistenteCodigo.cliente_nombre}".`
                });
            }
        }

        // 6. Control de unicidad de lomas_soft_id si no es nulo
        if (lomas_soft_id !== null) {
            const clienteExistenteLomas = await ClientesBunkerModel.obtenerPorLomasSoftId(lomas_soft_id);
            if (clienteExistenteLomas) {
                return res.status(409).json({
                    success: false,
                    code: 'LOMAS_ID_DUPLICADO',
                    clienteNombre: clienteExistenteLomas.cliente_nombre,
                    codigoBunker: clienteExistenteLomas.codigo_bunker_cliente,
                    error: `El ID externo de Lomas Soft "${lomas_soft_id}" ya está asociado al cliente "${clienteExistenteLomas.cliente_nombre}" (${clienteExistenteLomas.codigo_bunker_cliente}).`
                });
            }
        }

        // 6.5. Control preventivo de unicidad de email_portal (evita HTTP 500 por autofill/duplicado)
        if (emailPortalLimpio !== null) {
            const clienteExistenteEmail = await ClientesBunkerModel.obtenerPorEmailPortal(emailPortalLimpio);
            if (clienteExistenteEmail) {
                return res.status(409).json({
                    success: false,
                    code: 'EMAIL_PORTAL_DUPLICADO',
                    clienteNombre: clienteExistenteEmail.cliente_nombre,
                    codigoBunker: clienteExistenteEmail.codigo_bunker_cliente,
                    error: `El correo de portal "${emailPortalLimpio}" ya está asignado al cliente "${clienteExistenteEmail.cliente_nombre}" (${clienteExistenteEmail.codigo_bunker_cliente}). Si no corresponde a este cliente, vaciá el campo "Email de Portal".`
                });
            }
        }

        // 7. Control de unicidad de cuit_cuil si no es nulo (con soporte para bypass por excepción de pantalla)
        if (cuit_cuil !== null && !confirmarCuitDuplicado) {
            const clienteExistenteCuit = await ClientesBunkerModel.obtenerPorCuit(cuit_cuil);
            if (clienteExistenteCuit) {
                return res.status(409).json({ 
                    success: false, 
                    code: 'CUIT_DUPLICADO', 
                    clienteNombre: clienteExistenteCuit.cliente_nombre,
                    codigoBunker: clienteExistenteCuit.codigo_bunker_cliente,
                    error: `El CUIT/CUIL "${cuit_cuil}" ya está registrado por el cliente "${clienteExistenteCuit.cliente_nombre}" (${clienteExistenteCuit.codigo_bunker_cliente}).` 
                });
            }
        }

        // 8. Persistencia
        const nuevoCliente = await ClientesBunkerModel.crear({
            codigo_bunker_cliente: codigoLimpio,
            cliente_nombre: nombreLimpio,
            razon_social: razonSocialLimpia,
            lomas_soft_id,
            cuit_cuil,
            dni,
            condicion_iva: condicionIvaFinal,
            domicilio_fiscal: domicilio_fiscal ? String(domicilio_fiscal).trim() : null,
            provincia: provincia ? String(provincia).trim() : null,
            estado_clave: estado_clave ? String(estado_clave).trim() : null,
            categoria_monotributo: categoria_monotributo ? String(categoria_monotributo).trim() : null,
            actividad_principal: actividad_principal ? String(actividad_principal).trim() : null,
            whatsapp_facturas: whatsapp_facturas ? String(whatsapp_facturas).trim() : null,
            email_facturas: email_facturas ? sanitizarJsonEmailFacturasPreservandoFlags(String(email_facturas).trim()) : null,
            canal_envio_preferido: canal_envio_preferido ? String(canal_envio_preferido).trim() : 'whatsapp',
            email_portal: emailPortalLimpio,
            email_portal_nombre: email_portal_nombre ? String(email_portal_nombre).trim() : null,
            email_portal_cargo: email_portal_cargo ? String(email_portal_cargo).trim() : null,
            preferencia_facturacion: prefFacturacion,
            ver_stock: req.body.ver_stock === true || req.body.ver_stock === 'true'
        });

        // 9. Guardar domicilios precargados (si fueron provistos en el alta)
        const { domicilios } = req.body;
        if (Array.isArray(domicilios) && domicilios.length > 0) {
            console.log(`📍 [CLIENTES-BUNKER] Guardando ${domicilios.length} domicilio(s) precargado(s) para el cliente ID: ${nuevoCliente.id}`);
            const identAlta = await DomiciliosModel.resolverIdentidadCliente(nuevoCliente.id);
            for (let i = 0; i < domicilios.length; i++) {
                const dom = domicilios[i];
                if (dom.alias && dom.direccion) {
                    await DomiciliosModel.crear({
                        id_cliente: identAlta.legacyClientesPk,
                        bunker_cliente_id: nuevoCliente.id,
                        alias: dom.alias.trim(),
                        tipo_lugar: dom.tipo_lugar ? String(dom.tipo_lugar).trim() : null,
                        direccion: dom.direccion.trim(),
                        localidad: dom.localidad ? dom.localidad.trim() : null,
                        provincia: dom.provincia ? dom.provincia.trim() : null,
                        codigo_postal: dom.codigo_postal ? dom.codigo_postal.trim() : null,
                        latitud: dom.latitud ? parseFloat(dom.latitud) : null,
                        longitud: dom.longitud ? parseFloat(dom.longitud) : null,
                        coordenadas_validadas: !!dom.coordenadas_validadas,
                        es_predeterminado: dom.es_predeterminado !== undefined ? !!dom.es_predeterminado : (i === 0),
                        telefono_contacto: dom.telefono_contacto ? dom.telefono_contacto.trim() : null,
                        instrucciones_entrega: dom.instrucciones_entrega ? dom.instrucciones_entrega.trim() : null,
                        horario_atencion_desde: dom.horario_atencion_desde || null,
                        horario_atencion_hasta: dom.horario_atencion_hasta || null
                    });
                }
            }
        }

        console.log(`✅ [CLIENTES-BUNKER] Cliente creado exitosamente: "${nuevoCliente.cliente_nombre}" (ID: ${nuevoCliente.id}, Código: ${nuevoCliente.codigo_bunker_cliente})`);
        await whatsappPermisosService.sincronizarEstadoContactosCliente(nuevoCliente, pool, {
            sincronizarSaldosDesdeFlags: true,
            creadoPor: 'bunker_alta'
        }).catch(errSync => console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando bloqueos en alta:', errSync.message));
        if (supabaseAdmin) {
            sincronizarTodoElDirectorioB2B(pool).catch(() => {});
        }
        res.status(201).json({ success: true, data: nuevoCliente, message: 'Cliente guardado exitosamente.' });

    } catch (error) {
        const dup = traducirErrorUniquePg(error);
        if (dup) {
            console.warn(`⚠️ [CLIENTES-BUNKER] Colisión de unicidad al crear cliente (${dup.code}):`, error.detail || error.message);
            return res.status(dup.status).json({ success: false, code: dup.code, error: dup.error });
        }
        console.error('❌ [CLIENTES-BUNKER] Error al crear cliente:', error);
        res.status(500).json({ success: false, error: 'Error al registrar el cliente en la base de datos.' });
    }
};

/**
 * Actualizar los datos de un cliente búnker existente sanitizando información fiscal.
 */
exports.actualizar = async (req, res) => {
    try {
        const { id } = req.params;
        const { codigo_bunker_cliente, cliente_nombre, condicion_iva, domicilio_fiscal, provincia, estado_clave, categoria_monotributo, actividad_principal, whatsapp_facturas, email_facturas, canal_envio_preferido, confirmarCuitDuplicado, email_portal, email_portal_nombre, email_portal_cargo, preferencia_facturacion, documento } = req.body;
        let { lomas_soft_id, cuit_cuil, dni, razon_social } = req.body;

        const prefFacturacion = ['ARCA', 'INTERNO', 'PREGUNTAR'].includes(preferencia_facturacion)
            ? preferencia_facturacion
            : 'PREGUNTAR';

        // 1. Verificar existencia previa
        const clientePrevio = await ClientesBunkerModel.obtenerPorId(id);
        if (!clientePrevio) {
            return res.status(404).json({ success: false, error: 'El cliente que intenta actualizar no existe.' });
        }

        // 2. Validaciones de presencia
        if (!codigo_bunker_cliente || !String(codigo_bunker_cliente).trim()) {
            return res.status(400).json({ success: false, error: 'El código búnker es requerido.' });
        }
        if (!cliente_nombre || !String(cliente_nombre).trim()) {
            return res.status(400).json({ success: false, error: 'El nombre comercial es requerido.' });
        }
        const nombreLimpio = String(cliente_nombre).trim();
        const razonSocialLimpia = (razon_social && String(razon_social).trim())
            ? String(razon_social).trim()
            : nombreLimpio;
        const condicionIvaFinal = (condicion_iva && String(condicion_iva).trim())
            ? String(condicion_iva).trim()
            : (clientePrevio.condicion_iva || 'Consumidor Final');

        // 3. Validación y clasificación inteligente de documento (vacío / DNI 7-8 / CUIT-CUIL 11)
        const docRes = normalizarDocumentoFiscal({
            cuit_cuil,
            dni,
            documento,
            condicion_iva: condicionIvaFinal
        });
        if (!docRes.valido) {
            return res.status(400).json({ success: false, error: docRes.error });
        }
        cuit_cuil = docRes.cuit_cuil;
        dni = docRes.dni;

        // 4. Sanitización de lomas_soft_id
        if (lomas_soft_id === undefined || lomas_soft_id === null || (typeof lomas_soft_id === 'string' && !lomas_soft_id.trim())) {
            lomas_soft_id = null;
        } else {
            lomas_soft_id = String(lomas_soft_id).trim();
            // Alinear códigos numéricos (como los autogenerados de 3 dígitos) a 4 dígitos para compatibilidad legacy
            if (/^[0-9]+$/.test(lomas_soft_id)) {
                lomas_soft_id = lomas_soft_id.padStart(4, '0');
            }
        }

        // 5. Sanitización de email_portal
        const emailPortalLimpio = (email_portal && String(email_portal).trim())
            ? String(email_portal).trim().toLowerCase()
            : null;
        if (emailPortalLimpio && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailPortalLimpio)) {
            return res.status(400).json({ success: false, error: `El correo de acceso al Portal B2B "${emailPortalLimpio}" no tiene un formato válido.` });
        }

        const codigoLimpio = String(codigo_bunker_cliente).trim().toUpperCase();

        // 6. Control de unicidad de código búnker (excluyendo el registro actual)
        const clienteExistenteCodigo = await ClientesBunkerModel.obtenerPorCodigoBunker(codigoLimpio);
        if (clienteExistenteCodigo && clienteExistenteCodigo.id != id) {
            return res.status(409).json({
                success: false,
                code: 'CODIGO_BUNKER_DUPLICADO',
                clienteNombre: clienteExistenteCodigo.cliente_nombre,
                error: `El código búnker "${codigoLimpio}" ya está registrado por el cliente "${clienteExistenteCodigo.cliente_nombre}".`
            });
        }

        // 7. Control de unicidad de lomas_soft_id (excluyendo el registro actual)
        if (lomas_soft_id !== null) {
            const clienteExistenteLomas = await ClientesBunkerModel.obtenerPorLomasSoftId(lomas_soft_id);
            if (clienteExistenteLomas && clienteExistenteLomas.id != id) {
                return res.status(409).json({
                    success: false,
                    code: 'LOMAS_ID_DUPLICADO',
                    clienteNombre: clienteExistenteLomas.cliente_nombre,
                    codigoBunker: clienteExistenteLomas.codigo_bunker_cliente,
                    error: `El ID externo de Lomas Soft "${lomas_soft_id}" ya está asociado al cliente "${clienteExistenteLomas.cliente_nombre}" (${clienteExistenteLomas.codigo_bunker_cliente}).`
                });
            }
        }

        // 7.5. Control de unicidad de email_portal (excluyendo el registro actual)
        if (emailPortalLimpio !== null) {
            const clienteExistenteEmail = await ClientesBunkerModel.obtenerPorEmailPortal(emailPortalLimpio);
            if (clienteExistenteEmail && Number(clienteExistenteEmail.id) !== Number(id)) {
                return res.status(409).json({
                    success: false,
                    code: 'EMAIL_PORTAL_DUPLICADO',
                    clienteNombre: clienteExistenteEmail.cliente_nombre,
                    codigoBunker: clienteExistenteEmail.codigo_bunker_cliente,
                    error: `El correo de portal "${emailPortalLimpio}" ya está asignado al cliente "${clienteExistenteEmail.cliente_nombre}" (${clienteExistenteEmail.codigo_bunker_cliente}).`
                });
            }
        }

        // 8. Control de unicidad de cuit_cuil (excluyendo el registro actual y pares legítimos Cliente Madre <-> Nodo Barrial)
        if (cuit_cuil !== null && !confirmarCuitDuplicado) {
            const coincidenciasCuit = await ClientesBunkerModel.obtenerTodosPorCuit(cuit_cuil);
            for (const otro of coincidenciasCuit) {
                if (Number(otro.id) === Number(id)) continue;
                const esParMadreNodo = await ClientesBunkerModel.esParMadreNodoVinculado(otro.id, id);
                if (esParMadreNodo) continue;
                return res.status(409).json({ 
                    success: false, 
                    code: 'CUIT_DUPLICADO', 
                    clienteNombre: otro.cliente_nombre,
                    codigoBunker: otro.codigo_bunker_cliente,
                    error: `El CUIT/CUIL "${cuit_cuil}" ya está asociado al cliente "${otro.cliente_nombre}" (${otro.codigo_bunker_cliente}).` 
                });
            }
        }

        // 9. Actualización
        const clienteActualizado = await ClientesBunkerModel.actualizar(id, {
            codigo_bunker_cliente: codigoLimpio,
            cliente_nombre: nombreLimpio,
            razon_social: razonSocialLimpia,
            lomas_soft_id,
            cuit_cuil,
            dni,
            condicion_iva: condicionIvaFinal,
            domicilio_fiscal: domicilio_fiscal ? String(domicilio_fiscal).trim() : null,
            provincia: provincia ? String(provincia).trim() : null,
            estado_clave: estado_clave ? String(estado_clave).trim() : null,
            categoria_monotributo: categoria_monotributo ? String(categoria_monotributo).trim() : null,
            actividad_principal: actividad_principal ? String(actividad_principal).trim() : null,
            whatsapp_facturas: whatsapp_facturas ? String(whatsapp_facturas).trim() : null,
            email_facturas: email_facturas ? sanitizarJsonEmailFacturasPreservandoFlags(String(email_facturas).trim()) : null,
            canal_envio_preferido: canal_envio_preferido ? String(canal_envio_preferido).trim() : 'whatsapp',
            email_portal: emailPortalLimpio,
            email_portal_nombre: email_portal_nombre ? String(email_portal_nombre).trim() : null,
            email_portal_cargo: email_portal_cargo ? String(email_portal_cargo).trim() : null,
            preferencia_facturacion: prefFacturacion,
            ver_stock: req.body.ver_stock === true || req.body.ver_stock === 'true'
        });

        // Sincronizar permiso de ver_stock y perfil en Supabase Cloud de forma INSTANTÁNEA (Perfiles + Auth)
        let b2bSynced = false;
        if (supabaseAdmin) {
            try {
                const targetClienteId = codigoLimpio;
                const deseaVerStock = req.body.ver_stock === true || req.body.ver_stock === 'true';

                // Búsqueda robusta de perfil en Supabase por código búnker, legacy o email
                let prof = null;
                const { data: profByCodigo } = await supabaseAdmin
                    .from('clientes_b2b_perfiles')
                    .select('id, email, permisos')
                    .eq('cliente_id', targetClienteId)
                    .maybeSingle();
                prof = profByCodigo;

                if (!prof && lomas_soft_id) {
                    const { data: profByLomas } = await supabaseAdmin
                        .from('clientes_b2b_perfiles')
                        .select('id, email, permisos')
                        .eq('cliente_id', lomas_soft_id)
                        .maybeSingle();
                    prof = profByLomas;
                }

                if (!prof && email_portal) {
                    const { data: profByEmail } = await supabaseAdmin
                        .from('clientes_b2b_perfiles')
                        .select('id, email, permisos')
                        .ilike('email', email_portal.trim())
                        .maybeSingle();
                    prof = profByEmail;
                }

                let permisos = (prof && Array.isArray(prof.permisos)) ? [...prof.permisos] : ['compras', 'pagos'];
                if (deseaVerStock) {
                    if (!permisos.includes('ver_stock')) permisos.push('ver_stock');
                } else {
                    permisos = permisos.filter(p => p !== 'ver_stock');
                }

                // 1. Actualizar tabla clientes_b2b_perfiles
                if (prof) {
                    const patchData = {
                        nombre_empresa: clienteActualizado.razon_social || clienteActualizado.cliente_nombre,
                        cuit: clienteActualizado.cuit_cuil || null,
                        permisos,
                        updated_at: new Date().toISOString()
                    };
                    try {
                        const { error: errCol } = await supabaseAdmin
                            .from('clientes_b2b_perfiles')
                            .update({ ...patchData, ver_stock: deseaVerStock })
                            .eq('id', prof.id);
                        if (errCol) throw errCol;
                    } catch (eFallback) {
                        await supabaseAdmin
                            .from('clientes_b2b_perfiles')
                            .update(patchData)
                            .eq('id', prof.id);
                    }
                    b2bSynced = true;
                }

                // 2. Actualizar INMEDIATAMENTE en Supabase Auth (auth.users app_metadata)
                const targetEmail = (prof && prof.email) || (email_portal ? email_portal.trim().toLowerCase() : null);
                const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
                const targetUser = usersData?.users?.find(u => 
                    u.app_metadata?.cliente_id === targetClienteId ||
                    (lomas_soft_id && u.app_metadata?.cliente_id === lomas_soft_id) ||
                    (targetEmail && u.email && u.email.toLowerCase() === targetEmail.toLowerCase())
                );

                if (targetUser) {
                    // Si el perfil no existía en clientes_b2b_perfiles pero el usuario existe en Auth, crearlo proactivamente
                    if (!prof) {
                        await supabaseAdmin.from('clientes_b2b_perfiles').upsert({
                            id: targetUser.id,
                            cliente_id: targetClienteId,
                            rol: targetUser.app_metadata?.rol || 'Dueno',
                            permisos: permisos,
                            nombre_completo: clienteActualizado.email_portal_nombre || clienteActualizado.cliente_nombre,
                            nombre_empresa: clienteActualizado.razon_social || clienteActualizado.cliente_nombre,
                            cuit: clienteActualizado.cuit_cuil,
                            email: targetUser.email,
                            updated_at: new Date().toISOString()
                        });
                        console.log(`✨ [SYNC-PROFILE-AUTO] Perfil creado por upsert en Supabase para ${targetUser.email} (${targetClienteId})`);
                    }

                    await supabaseAdmin.auth.admin.updateUserById(targetUser.id, {
                        app_metadata: {
                            ...(targetUser.app_metadata || {}),
                            cliente_id: targetClienteId,
                            permisos: permisos,
                            ver_stock: deseaVerStock
                        }
                    });
                    b2bSynced = true;
                    console.log(`⚡ [SYNC-INSTANT-STOCK] auth.users actualizado para ${targetUser.email}: ver_stock=${deseaVerStock}, permisos=[${permisos.join(',')}]`);
                }

                if (b2bSynced) {
                    console.log(`📡 [CLIENTES-BUNKER] Permiso ver_stock (${deseaVerStock}) sincronizado instantáneamente en Supabase para cliente ${targetClienteId}.`);
                }
            } catch (errSupabase) {
                console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando ver_stock en Supabase:', errSupabase.message);
            }
        }

        // Si este cliente es Cliente Madre de uno o más Nodos Barriales (ej: CB-0006 -> CB-NODO-001),
        // propagar en segundo plano cualquier actualización fiscal/contacto hacia su ficha operativa de Nodo
        if (typeof nodosBarrialesService.sincronizarHerenciaFiscalDesdeMadrePorId === 'function') {
            nodosBarrialesService.sincronizarHerenciaFiscalDesdeMadrePorId(Number(id)).catch(errHer => {
                console.warn('⚠️ [CLIENTES-BUNKER] No se pudo propagar herencia fiscal al Nodo vinculado:', errHer.message);
            });
        }

        console.log(`✅ [CLIENTES-BUNKER] Cliente actualizado exitosamente: "${clienteActualizado.cliente_nombre}" (ID: ${id})`);
        await whatsappPermisosService.sincronizarEstadoContactosCliente(clienteActualizado, pool, {
            sincronizarSaldosDesdeFlags: true,
            creadoPor: 'bunker_ficha'
        }).catch(errSync => console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando bloqueos en actualización:', errSync.message));
        if (supabaseAdmin) {
            sincronizarTodoElDirectorioB2B(pool).catch(() => {});
        }
        res.json({ 
            success: true, 
            data: clienteActualizado, 
            b2b_synced: b2bSynced,
            message: b2bSynced 
                ? 'Ficha de cliente actualizada y permisos B2B sincronizados en la nube.' 
                : 'Ficha de cliente actualizada con éxito.' 
        });

    } catch (error) {
        const dup = traducirErrorUniquePg(error);
        if (dup) {
            console.warn(`⚠️ [CLIENTES-BUNKER] Colisión de unicidad al actualizar cliente ID ${req.params.id} (${dup.code}):`, error.detail || error.message);
            return res.status(dup.status).json({ success: false, code: dup.code, error: dup.error });
        }
        console.error(`❌ [CLIENTES-BUNKER] Error al actualizar cliente con ID ${req.params.id}:`, error);
        res.status(500).json({ success: false, error: 'Error al modificar los datos del cliente.' });
    }
};

/**
 * Eliminar de forma física un cliente búnker.
 */
exports.eliminar = async (req, res) => {
    try {
        const { id } = req.params;
        
        // Verificar existencia previa
        const cliente = await ClientesBunkerModel.obtenerPorId(id);
        if (!cliente) {
            return res.status(404).json({ success: false, error: 'El cliente que intenta eliminar no existe.' });
        }

        await ClientesBunkerModel.eliminar(id);
        console.log(`🗑️ [CLIENTES-BUNKER] Cliente "${cliente.cliente_nombre}" (ID: ${id}) eliminado.`);
        res.json({ success: true, message: 'Cliente eliminado de forma permanente.' });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error al eliminar cliente con ID ${req.params.id}:`, error);
        res.status(500).json({ success: false, error: 'Error al intentar eliminar el cliente.' });
    }
};

/**
 * Consultar los datos de un contribuyente en el padrón de ARCA mediante CUIT/CUIL (Fase 2).
 */
exports.consultarArca = async (req, res) => {
    try {
        const cuit_cuil = (req.body && (req.body.cuit_cuil || req.body.cuit)) || '';
        
        // 1. Validar presencia del CUIT
        if (!cuit_cuil || !cuit_cuil.trim()) {
            return res.status(400).json({ success: false, error: 'El CUIT/CUIL a consultar es requerido.' });
        }
        
        const cuitSanitizado = cuit_cuil.trim().replace(/[^0-9]/g, '');
        
        // 2. Validar matemáticamente (Módulo 11) en backend
        if (!validarCuit(cuitSanitizado)) {
            return res.status(400).json({ success: false, error: 'El CUIT/CUIL no es válido matemáticamente.' });
        }
        
        console.log(`🔍 [CLIENTES-BUNKER] Solicitando consulta a ARCA para CUIT: ${cuitSanitizado}`);
        
        // 3. Consultar a través de arcaService (con contención de excepciones y timeouts)
        const datosFiscales = await arcaService.consultarPadron(cuitSanitizado);
        
        res.json({
            success: true,
            data: {
                ...datosFiscales,
                tipo_comprobante_sugerido: resolverTipoComprobanteDesdeIva(datosFiscales?.condicion_iva)
            }
        });
        
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error en consulta a padrón de ARCA:', error.message);
        
        // Contención de excepciones de red, timeouts, constancia o servicios caídos de ARCA
        let statusCode = 502;
        let mensajeError = 'No se pudo completar la consulta externa con ARCA.';
        if (error.message.includes('no fue encontrado')) {
            statusCode = 404;
            mensajeError = 'El contribuyente (CUIT) no se encuentra registrado en el padrón de ARCA.';
        } else if (error.message.includes('Fallo de Padrón ARCA')) {
            statusCode = 422;
            mensajeError = error.message;
        } else if (error.message.includes('timeout') || error.code === 'ECONNABORTED') {
            statusCode = 504;
            mensajeError = 'Tiempo de espera agotado. Los servidores de ARCA no responden.';
        } else if (error.message.includes('Fallo del Web Service ARCA')) {
            mensajeError = error.message; // Pasar el mensaje de error de ARCA
        }
        
        res.status(statusCode).json({
            success: false,
            error: mensajeError,
            details: error.message
        });
    }
};

/**
 * Actualizar las listas de precios Bunker asignadas a un cliente.
 * PUT /api/logistica/bunker/clientes/:id/listas
 */
exports.actualizarListas = async (req, res) => {
    try {
        const { id } = req.params;
        const { listaIds } = req.body; // Array de IDs de listas

        console.log(`🏷️ [CLIENTES-BUNKER] Asignando listas de precios al cliente ID ${id}:`, listaIds);

        // 1. Validar existencia del cliente
        const cliente = await ClientesBunkerModel.obtenerPorId(id);
        if (!cliente) {
            return res.status(404).json({ success: false, error: 'El cliente no existe.' });
        }

        // 2. Validar que listaIds sea un array
        if (!Array.isArray(listaIds)) {
            return res.status(400).json({ success: false, error: 'El parámetro listaIds debe ser un array.' });
        }

        // 3. Ejecutar desvinculación y re-vinculación en lote
        await ClientesBunkerModel.desvincularListas(id);

        for (const listaId of listaIds) {
            await ClientesBunkerModel.vincularLista(id, parseInt(listaId, 10));
        }

        // 4. Obtener cliente actualizado para retornar
        const clienteActualizado = await ClientesBunkerModel.obtenerPorId(id);

        // 5. Sincronización instantánea con Supabase Cloud (clientes_b2b_perfiles_listas + auth.users.app_metadata + perfiles)
        let b2bSynced = false;
        if (supabaseAdmin && clienteActualizado.codigo_bunker_cliente) {
            try {
                const targetClienteId = clienteActualizado.codigo_bunker_cliente;
                const cleanListaIds = listaIds.map(lid => parseInt(lid, 10)).filter(lid => !isNaN(lid));

                // A. Limpiar asignaciones previas en Supabase para este cliente
                await supabaseAdmin
                    .from('clientes_b2b_perfiles_listas')
                    .delete()
                    .eq('cliente_id', targetClienteId);

                // B. Insertar las listas asignadas
                if (cleanListaIds.length > 0) {
                    const rowsToInsert = cleanListaIds.map((lid, idx) => ({
                        cliente_id: targetClienteId,
                        lista_id: lid,
                        es_principal: idx === 0,
                        permitir_toggle_iva: false,
                        created_at: new Date().toISOString()
                    }));
                    await supabaseAdmin
                        .from('clientes_b2b_perfiles_listas')
                        .insert(rowsToInsert);
                }

                // C. Actualizar app_metadata y asegurar perfil en clientes_b2b_perfiles
                const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
                const targetEmail = clienteActualizado.email_portal ? clienteActualizado.email_portal.trim().toLowerCase() : null;
                const targetUser = usersData?.users?.find(u => 
                    u.app_metadata?.cliente_id === targetClienteId ||
                    (clienteActualizado.lomas_soft_id && u.app_metadata?.cliente_id === clienteActualizado.lomas_soft_id) ||
                    (targetEmail && u.email && u.email.toLowerCase() === targetEmail)
                );

                if (targetUser) {
                    const permisos = ['compras', 'pagos'];
                    if (clienteActualizado.ver_stock) {
                        permisos.push('ver_stock');
                    }

                    // Asegurar perfil
                    await supabaseAdmin.from('clientes_b2b_perfiles').upsert({
                        id: targetUser.id,
                        cliente_id: targetClienteId,
                        rol: targetUser.app_metadata?.rol || 'Dueno',
                        permisos: permisos,
                        nombre_completo: clienteActualizado.email_portal_nombre || clienteActualizado.cliente_nombre,
                        nombre_empresa: clienteActualizado.razon_social || clienteActualizado.cliente_nombre,
                        cuit: clienteActualizado.cuit_cuil,
                        email: targetUser.email,
                        ver_stock: !!clienteActualizado.ver_stock,
                        updated_at: new Date().toISOString()
                    });

                    // Actualizar auth app_metadata
                    await supabaseAdmin.auth.admin.updateUserById(targetUser.id, {
                        app_metadata: {
                            ...(targetUser.app_metadata || {}),
                            cliente_id: targetClienteId,
                            listas_precios: cleanListaIds,
                            permisos: permisos,
                            rol: targetUser.app_metadata?.rol || 'Dueno',
                            ver_stock: !!clienteActualizado.ver_stock
                        }
                    });
                    console.log(`⚡ [SYNC-INSTANT-LISTAS] Supabase sincronizado para ${targetUser.email}: listas=[${cleanListaIds.join(',')}]`);
                }
                b2bSynced = true;
                console.log(`📡 [CLIENTES-BUNKER] Listas de precios sincronizadas instantáneamente en Supabase para cliente ${targetClienteId}.`);
            } catch (errSupabase) {
                console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando listas en Supabase:', errSupabase.message);
            }
        }

        res.json({
            success: true,
            data: clienteActualizado,
            b2b_synced: b2bSynced,
            message: b2bSynced
                ? 'Listas de precios actualizadas y sincronizadas instantáneamente con el portal B2B.'
                : 'Listas de precios actualizadas exitosamente.'
        });

    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error al actualizar listas de precios del cliente:`, error);
        res.status(500).json({ success: false, error: 'Error al asociar las listas de precios.' });
    }
};

/**
 * Sanitiza un string JSON de email_facturas preservando todos los flags legítimos
 * y descartando correos internos ficticios (@lamdaclientes.com) o entradas malformadas ("[]").
 */
function sanitizarJsonEmailFacturasPreservandoFlags(rawStr) {
    if (rawStr === undefined) return undefined;
    if (rawStr === null) return null;
    const str = String(rawStr).trim();
    if (!str) return null;
    if (str.startsWith('[')) {
        try {
            const parsed = JSON.parse(str);
            if (!Array.isArray(parsed)) return null;
            const seen = new Set();
            const cleaned = [];
            for (const item of parsed) {
                if (!item || typeof item !== 'object') continue;
                const em = sanitizarEmailReal(item.email);
                if (!em || seen.has(em)) continue;
                seen.add(em);
                cleaned.push({ ...item, email: em });
            }
            return cleaned.length > 0 ? JSON.stringify(cleaned) : '[]';
        } catch (_) {
            return str;
        }
    }
    const parts = str.split(',').map(sanitizarEmailReal).filter(Boolean);
    return parts.length > 0 ? parts.join(', ') : null;
}

/**
 * Actualizar solo contactos de WhatsApp / Email de un cliente (acoplamiento flexible)
 */
exports.actualizarContactosWhatsapp = async (req, res) => {
    try {
        const { id } = req.params;
        const { whatsapp_facturas, email_facturas, canal_envio_preferido, destinatarios_saldo_config } = req.body;

        console.log(`📱 [CLIENTES-BUNKER] Actualizando destinatarios de facturación para cliente ID: ${id}...`);

        const fields = [];
        const values = [];
        let idx = 1;

        if (whatsapp_facturas !== undefined) {
            fields.push(`whatsapp_facturas = $${idx++}`);
            values.push(whatsapp_facturas);
        }
        if (email_facturas !== undefined) {
            fields.push(`email_facturas = $${idx++}`);
            values.push(sanitizarJsonEmailFacturasPreservandoFlags(email_facturas));
        }
        if (canal_envio_preferido !== undefined) {
            fields.push(`canal_envio_preferido = $${idx++}`);
            values.push(canal_envio_preferido);
        }
        if (destinatarios_saldo_config !== undefined) {
            const cfgNorm = normalizarConfigDestinatariosSaldo(destinatarios_saldo_config);
            fields.push(`destinatarios_saldo_config = $${idx++}::jsonb`);
            values.push(cfgNorm ? JSON.stringify(cfgNorm) : null);
        }

        if (fields.length === 0) {
            return res.status(400).json({ success: false, error: 'No se enviaron campos para actualizar.' });
        }

        fields.push(`updated_at = NOW()`);
        values.push(parseInt(id, 10));

        const query = `UPDATE public.bunker_clientes SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`;
        const result = await pool.query(query, values);

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'El cliente que intenta actualizar no existe.' });
        }

        const clienteActualizado = result.rows[0];
        await whatsappPermisosService.sincronizarEstadoContactosCliente(clienteActualizado, pool, {
            creadoPor: 'bunker_patch_contacts'
        }).catch(errSync => console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando bloqueos en PATCH contactos:', errSync.message));

        res.json({
            success: true,
            data: clienteActualizado,
            message: 'Destinatarios de facturación actualizados exitosamente.'
        });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error al actualizar destinatarios de facturación:`, error);
        res.status(500).json({ success: false, error: 'Error al actualizar destinatarios de facturación.' });
    }
};

/**
 * Guardar permanentemente la selección de destinatarios y canales para Reportes de Saldo
 * PUT /api/logistica/bunker/clientes/:id/destinatarios-saldo
 *
 * - Persiste en bunker_clientes.destinatarios_saldo_config (JSONB).
 * - Sincroniza únicamente `default_resumen` en whatsapp_facturas y email_facturas
 *   SIN alterar jamás `default_factura`, `default_presupuesto`, `default_difusion` ni `enviar_alerta`.
 * - Filtra cualquier correo placeholder interno (@lamdaclientes.com) y normaliza teléfonos con prefijo 549.
 */
exports.actualizarDestinatariosSaldo = async (req, res) => {
    try {
        const clienteId = parseInt(req.params.id, 10);
        if (isNaN(clienteId)) {
            return res.status(400).json({ success: false, error: 'ID de cliente inválido.' });
        }

        const clienteActual = await ClientesBunkerModel.obtenerPorId(clienteId);
        if (!clienteActual) {
            return res.status(404).json({ success: false, error: 'El cliente especificado no existe.' });
        }

        const rawWps = Array.isArray(req.body?.whatsapp) ? req.body.whatsapp : [];
        const rawEmails = Array.isArray(req.body?.email) ? req.body.email : [];

        const mapaBloqueos = await whatsappPermisosService.obtenerMapaBloqueosActivos(pool);
        const wpsExistentes = whatsappPermisosService.parsearListaJsonContactos(clienteActual.whatsapp_facturas, 'whatsapp');
        const emailsExistentes = whatsappPermisosService.parsearListaJsonContactos(clienteActual.email_facturas, 'email');
        const silWpSet = new Set(wpsExistentes.filter(c => c.silenciado_global === true).map(c => c.numero));
        const silEmSet = new Set(emailsExistentes.filter(e => e.silenciado_global === true).map(e => e.email));

        const wpsNorm = Array.from(new Set(rawWps.map(normalizarTelefonoCanonicoAR).filter(Boolean)))
            .filter(n => !silWpSet.has(n) && !whatsappPermisosService.buscarBloqueoEnMapa(mapaBloqueos, n));
        const emailsNorm = Array.from(new Set(rawEmails.map(sanitizarEmailReal).filter(Boolean)))
            .filter(em => !silEmSet.has(em));

        // Validar si se intentó pasar un correo placeholder interno explícitamente
        const emailsRechazados = rawEmails
            .map(e => String(e || '').trim())
            .filter(e => e && esEmailPlaceholderInterno(e));
        if (emailsRechazados.length > 0 && emailsNorm.length === 0 && wpsNorm.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'No se pueden configurar correos internos ficticios (@lamdaclientes.com) ni direcciones inválidas.'
            });
        }

        const wpSet = new Set(wpsNorm);
        const emailSet = new Set(emailsNorm);

        // 1. Sincronizar solo `default_resumen` en whatsapp_facturas preservando todos los demás flags y metadatos
        let nextWhatsappFacturas = clienteActual.whatsapp_facturas;
        if (clienteActual.whatsapp_facturas && String(clienteActual.whatsapp_facturas).trim()) {
            const rawStr = String(clienteActual.whatsapp_facturas).trim();
            let arrWp = [];
            if (rawStr.startsWith('[')) {
                try {
                    const parsed = JSON.parse(rawStr);
                    if (Array.isArray(parsed)) arrWp = parsed;
                } catch (_) {}
            } else {
                arrWp = rawStr.split(',').map(n => ({ numero: n.trim(), nombre: '', cargo: '', enviar_alerta: true }));
            }

            if (arrWp.length > 0) {
                const seenWp = new Set();
                const syncedWp = [];
                for (const c of arrWp) {
                    if (!c || typeof c !== 'object') continue;
                    const numCanon = normalizarTelefonoCanonicoAR(c.numero);
                    if (!numCanon || seenWp.has(numCanon)) continue;
                    seenWp.add(numCanon);
                    syncedWp.push({
                        ...c,
                        numero: numCanon,
                        default_resumen: wpSet.has(numCanon)
                    });
                }
                nextWhatsappFacturas = JSON.stringify(syncedWp);
            }
        }

        // 2. Sincronizar solo `default_resumen` en email_facturas preservando todos los demás flags y limpiando placeholders/basura
        let nextEmailFacturas = clienteActual.email_facturas;
        if (clienteActual.email_facturas && String(clienteActual.email_facturas).trim()) {
            const rawStr = String(clienteActual.email_facturas).trim();
            let arrEm = [];
            if (rawStr.startsWith('[')) {
                try {
                    const parsed = JSON.parse(rawStr);
                    if (Array.isArray(parsed)) arrEm = parsed;
                } catch (_) {}
            } else {
                arrEm = rawStr.split(',').map(e => ({ email: e.trim(), nombre: '', cargo: '', enviar_alerta: true }));
            }

            const seenEm = new Set();
            const syncedEm = [];
            for (const e of arrEm) {
                if (!e || typeof e !== 'object') continue;
                const emClean = sanitizarEmailReal(e.email);
                if (!emClean || seenEm.has(emClean)) continue;
                seenEm.add(emClean);
                syncedEm.push({
                    ...e,
                    email: emClean,
                    default_resumen: emailSet.has(emClean)
                });
            }
            nextEmailFacturas = JSON.stringify(syncedEm);
        }

        const nuevaConfig = {
            configurado: true,
            whatsapp: wpsNorm,
            email: emailsNorm,
            actualizado_en: new Date().toISOString()
        };

        const clienteActualizado = await ClientesBunkerModel.actualizarDestinatariosSaldo(clienteId, {
            destinatarios_saldo_config: nuevaConfig,
            whatsapp_facturas: nextWhatsappFacturas,
            email_facturas: nextEmailFacturas
        });
        await whatsappPermisosService.sincronizarEstadoContactosCliente(clienteActualizado, pool, {
            creadoPor: 'bunker_dest_saldo'
        }).catch(() => {});

        console.log(`✅ [CLIENTES-BUNKER] Destinatarios de saldo guardados permanentemente para ${clienteActual.codigo_bunker_cliente}: WA=[${wpsNorm.join(', ')}] | Email=[${emailsNorm.join(', ')}]`);

        res.json({
            success: true,
            data: clienteActualizado,
            destinatarios_saldo_config: nuevaConfig,
            resumen_destinatarios: resolverDestinatariosSaldoCliente(clienteActualizado),
            message: 'Destinatarios de reportes de saldo guardados permanentemente.'
        });
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error al guardar destinatarios de saldo:', error);
        res.status(500).json({ success: false, error: 'Error al guardar los destinatarios de saldo del cliente.' });
    }
};

/**
 * Obtener artículos comprados/facturados históricamente a un cliente B2B
 * GET /api/logistica/bunker/clientes/:id/articulos-comprados
 */
exports.obtenerArticulosComprados = async (req, res) => {
    try {
        const { id } = req.params;
        console.log(`🛒 [CLIENTES-BUNKER] Obteniendo historial relacional de artículos comprados para cliente ID: ${id}`);

        const cliente = await ClientesBunkerModel.obtenerPorId(id);
        if (!cliente) {
            return res.status(404).json({ success: false, error: 'El cliente especificado no existe.' });
        }

        const articulosComprados = await ClientesBunkerModel.obtenerArticulosComprados(id);

        res.json({
            success: true,
            cliente: {
                id: cliente.id,
                codigo_bunker_cliente: cliente.codigo_bunker_cliente,
                cliente_nombre: cliente.cliente_nombre,
                razon_social: cliente.razon_social || cliente.cliente_nombre,
                lomas_soft_id: cliente.lomas_soft_id,
                cuit_cuil: cliente.cuit_cuil,
                whatsapp_facturas: cliente.whatsapp_facturas,
                email_facturas: cliente.email_facturas,
                email_portal: cliente.email_portal,
                email_portal_nombre: cliente.email_portal_nombre,
                email_portal_cargo: cliente.email_portal_cargo,
                preferencia_facturacion: cliente.preferencia_facturacion,
                listas_precios: cliente.listas_precios || []
            },
            total: articulosComprados.length,
            data: articulosComprados
        });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error al obtener artículos comprados del cliente:`, error);
        res.status(500).json({ success: false, error: 'Error al consultar historial de artículos del cliente.' });
    }
};

/**
 * Obtener estructura en Árbol de un Nodo Barrial (cuadratura en vivo + subcuentas de vecinos)
 * GET /api/logistica/bunker/clientes/:id/arbol-nodo
 */
exports.obtenerArbolNodo = async (req, res) => {
    try {
        const data = await nodosBarrialesService.obtenerArbolNodoClientesBunker(req.params.id, {
            search: req.query.search || ''
        });
        res.json({ success: true, ok: true, ...data });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en obtenerArbolNodo (${req.params.id}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Obtener ficha integral de la Subcuenta de un Vecino comprador del Nodo
 * GET /api/logistica/bunker/clientes/nodos-vecinos/:vecinoId/subcuenta
 */
exports.obtenerSubcuentaVecinoNodo = async (req, res) => {
    try {
        const data = await nodosBarrialesService.obtenerSubcuentaVecinoDetalle(req.params.vecinoId);
        res.json({ success: true, ok: true, ...data });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en obtenerSubcuentaVecinoNodo (${req.params.vecinoId}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Conciliar pago de un pedido vecinal desde Clientes Búnker / Subcuenta del Vecino
 * POST /api/logistica/bunker/clientes/nodos-pedidos/:pedidoId/conciliar-pago
 */
exports.conciliarPagoPedidoVecinoNodo = async (req, res) => {
    try {
        const tablero = await nodosBarrialesService.conciliarPagoPedidoVecino(req.params.pedidoId, req.body || {});
        res.json({ success: true, ok: true, tablero });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en conciliarPagoPedidoVecinoNodo (${req.params.pedidoId}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Anular un pedido vecinal antes de su despacho/entrega desde Clientes Búnker / Subcuenta del Vecino
 * POST /api/logistica/bunker/clientes/nodos-pedidos/:pedidoId/anular
 */
exports.anularPedidoVecinoNodo = async (req, res) => {
    try {
        const resultado = await nodosBarrialesService.anularPedidoVecinoNodo(req.params.pedidoId, req.body || {});
        res.json({ success: true, ...resultado });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en anularPedidoVecinoNodo (${req.params.pedidoId}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Aplicar Nota de Crédito / ajuste parcial sobre pedido vecinal desde Clientes Búnker / Subcuenta del Vecino
 * POST /api/logistica/bunker/clientes/nodos-pedidos/:pedidoId/nota-credito
 */
exports.aplicarNotaCreditoPedidoVecinoNodo = async (req, res) => {
    try {
        const resultado = await nodosBarrialesService.aplicarNotaCreditoPedidoVecino(req.params.pedidoId, req.body || {});
        res.json({ success: true, ...resultado });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en aplicarNotaCreditoPedidoVecinoNodo (${req.params.pedidoId}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Obtener QR y enlaces móviles del Gestor y Tienda Pública de un Nodo Barrial (:3005 -> :3002 túnel Cloudflare)
 * GET /api/logistica/bunker/clientes/:id/qr-nodo
 */
exports.obtenerQrAccesoNodo = async (req, res) => {
    try {
        const idEnc = encodeURIComponent(req.params.id);
        const upstream = await fetch(`http://127.0.0.1:3002/api/produccion/nodos/accesos-qr/nodo/${idEnc}`, {
            signal: AbortSignal.timeout(12000)
        });
        const data = await upstream.json();
        if (!upstream.ok || !data.ok) {
            throw new Error(data.error || 'No se pudo generar el acceso QR del Nodo.');
        }
        res.json({ success: true, ...data });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en obtenerQrAccesoNodo (${req.params.id}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

exports.rotarQrAccesoNodo = async (req, res) => {
    try {
        const idEnc = encodeURIComponent(req.params.id);
        const upstream = await fetch(`http://127.0.0.1:3002/api/produccion/nodos/accesos-qr/nodo/${idEnc}/rotar-token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(12000)
        });
        const data = await upstream.json();
        if (!upstream.ok || !data.ok) {
            throw new Error(data.error || 'No se pudo rotar el acceso QR del Nodo.');
        }
        res.json({ success: true, ...data });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en rotarQrAccesoNodo (${req.params.id}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

/**
 * Obtener QR personal y enlace móvil Marca Blanca "Ver como Cliente" de un Vecino comprador (:3005 -> :3002 túnel Cloudflare)
 * GET /api/logistica/bunker/clientes/nodos-vecinos/:vecinoId/qr-acceso
 */
exports.obtenerQrAccesoVecinoNodo = async (req, res) => {
    try {
        const vecEnc = encodeURIComponent(req.params.vecinoId);
        const upstream = await fetch(`http://127.0.0.1:3002/api/produccion/nodos/accesos-qr/vecino/${vecEnc}`, {
            signal: AbortSignal.timeout(12000)
        });
        const data = await upstream.json();
        if (!upstream.ok || !data.ok) {
            throw new Error(data.error || 'No se pudo generar el acceso QR del vecino.');
        }
        res.json({ success: true, ...data });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en obtenerQrAccesoVecinoNodo (${req.params.vecinoId}):`, error.message);
        res.status(400).json({ success: false, ok: false, error: error.message });
    }
};

function resolverTipoComprobanteDesdeIva(condicionIva) {
    const clean = String(condicionIva || '').trim().toLowerCase();
    if (clean.includes('inscripto')) {
        return { tipo_cbte: 1, label: 'Factura A', doc_tipo: 80, condicion_iva_id: 1 };
    }
    if (clean.includes('monotributo')) {
        return { tipo_cbte: 6, label: 'Factura B', doc_tipo: 80, condicion_iva_id: 6 };
    }
    if (clean.includes('exento')) {
        return { tipo_cbte: 6, label: 'Factura B', doc_tipo: 80, condicion_iva_id: 4 };
    }
    return { tipo_cbte: 6, label: 'Factura B', doc_tipo: 99, condicion_iva_id: 5 };
}

function resolverDocTipoYDocNroParaBorrador(condicionIva, cuitCuil, dni) {
    const info = resolverTipoComprobanteDesdeIva(condicionIva);
    const cuitStr = String(cuitCuil || '').replace(/\D/g, '');
    const dniStr = String(dni || '').replace(/\D/g, '');
    if (info.condicion_iva_id === 1 || info.condicion_iva_id === 6 || info.condicion_iva_id === 4) {
        if (/^\d{11}$/.test(cuitStr)) {
            return { tipo_cbte: info.tipo_cbte, doc_tipo: 80, doc_nro: cuitStr, condicion_iva_id: info.condicion_iva_id };
        }
    }
    if (/^\d{7,8}$/.test(dniStr)) {
        return { tipo_cbte: info.tipo_cbte, doc_tipo: 96, doc_nro: dniStr, condicion_iva_id: info.condicion_iva_id };
    }
    if (/^(20|23|24|27)\d{9}$/.test(cuitStr)) {
        return { tipo_cbte: info.tipo_cbte, doc_tipo: 86, doc_nro: cuitStr, condicion_iva_id: info.condicion_iva_id };
    }
    return { tipo_cbte: info.tipo_cbte, doc_tipo: 99, doc_nro: '0', condicion_iva_id: info.condicion_iva_id };
}

function parsearLomasSoftIdNumerico(lomasSoftId) {
    const str = String(lomasSoftId || '').trim();
    if (!/^\d+$/.test(str) || str.length >= 10) return null;
    const num = parseInt(str, 10);
    return Number.isInteger(num) && num > 0 ? num : null;
}

async function consultarBorradoresAbiertosCliente(lomasSoftId, db = pool) {
    const lomasNum = parsearLomasSoftIdNumerico(lomasSoftId);
    if (!lomasNum) return [];
    const res = await db.query(
        `SELECT id, estado, tipo_cbte, pto_vta, doc_tipo, doc_nro, imp_total, fecha_emision
         FROM public.factura_facturas
         WHERE cliente_id = $1
           AND COALESCE(es_venta_nodo_b2c, false) = false
           AND factura_asociada_id IS NULL
           AND estado IN ('BORRADOR', 'PENDIENTE_FACTURACION', 'RECHAZADA')
         ORDER BY id DESC`,
        [lomasNum]
    );
    return res.rows;
}

function resolverDestinatariosDefaultFacturaWhatsapp(clienteObj) {
    const contactos = parsearListaWhatsappRaw(clienteObj?.whatsapp_facturas)
        .filter(c => c.silenciado_global !== true);
    if (contactos.length === 0) return [];
    const principales = contactos.filter(c => c.default_factura === true).map(c => c.numero);
    if (principales.length > 0) return principales;
    if (contactos.length === 1) return [contactos[0].numero];
    return [];
}

async function enviarConfirmacionWhatsappCambioTitularidad({ destinatarios, mensajeTexto, fetchImpl = fetch }) {
    const listaStr = Array.isArray(destinatarios)
        ? destinatarios.join(', ')
        : String(destinatarios || '').trim();
    if (!listaStr) {
        return {
            solicitado: true,
            enviado: false,
            error: 'No hay teléfonos válidos seleccionados para notificar.'
        };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);
    try {
        const resp = await fetchImpl('http://127.0.0.1:3004/facturacion/whatsapp/enviar-mensaje', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destinatarios: listaStr,
                mensajeTexto
            }),
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const raw = await resp.text().catch(() => '');
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch (_) {}

        if (!resp.ok || !parsed?.success) {
            return {
                solicitado: true,
                enviado: false,
                destinatarios: listaStr,
                mensajeTexto,
                error: parsed?.message || parsed?.error || `HTTP ${resp.status}`
            };
        }

        const simulated = Boolean(
            parsed?.simulated ||
            (Array.isArray(parsed?.data) && parsed.data.some(d => d?.simulated))
        );
        return {
            solicitado: true,
            enviado: true,
            simulated,
            destinatarios: listaStr,
            mensajeTexto,
            data: parsed?.data || null
        };
    } catch (err) {
        clearTimeout(timeoutId);
        return {
            solicitado: true,
            enviado: false,
            destinatarios: listaStr,
            mensajeTexto,
            error: err.name === 'AbortError' ? 'Timeout al contactar servicio WhatsApp (:3004)' : err.message
        };
    }
}

async function sincronizarPerfilB2BTitularidad(clienteActualizado) {
    if (!supabaseAdmin || !clienteActualizado) return false;
    try {
        const targetClienteId = clienteActualizado.codigo_bunker_cliente;
        const lomasSoftId = clienteActualizado.lomas_soft_id;
        const emailPortal = clienteActualizado.email_portal;

        let prof = null;
        const { data: profByCodigo } = await supabaseAdmin
            .from('clientes_b2b_perfiles')
            .select('id, email')
            .eq('cliente_id', targetClienteId)
            .maybeSingle();
        prof = profByCodigo;

        if (!prof && lomasSoftId) {
            const { data: profByLomas } = await supabaseAdmin
                .from('clientes_b2b_perfiles')
                .select('id, email')
                .eq('cliente_id', lomasSoftId)
                .maybeSingle();
            prof = profByLomas;
        }

        if (!prof && emailPortal) {
            const { data: profByEmail } = await supabaseAdmin
                .from('clientes_b2b_perfiles')
                .select('id, email')
                .ilike('email', String(emailPortal).trim())
                .maybeSingle();
            prof = profByEmail;
        }

        if (prof) {
            await supabaseAdmin
                .from('clientes_b2b_perfiles')
                .update({
                    nombre_empresa: clienteActualizado.razon_social || clienteActualizado.cliente_nombre,
                    cuit: clienteActualizado.cuit_cuil || null,
                    updated_at: new Date().toISOString()
                })
                .eq('id', prof.id);
            return true;
        }
    } catch (err) {
        console.warn('⚠️ [CLIENTES-BUNKER] Error sincronizando perfil B2B tras cambio fiscal:', err.message);
    }
    return false;
}

/**
 * Consultar historial ("cajón") de titularidades fiscales anteriores y borradores abiertos del cliente.
 * GET /api/logistica/bunker/clientes/:id/historial-fiscal
 */
exports.obtenerHistorialFiscal = async (req, res) => {
    try {
        const { id } = req.params;
        const cliente = await ClientesBunkerModel.obtenerPorId(id);
        if (!cliente) {
            return res.status(404).json({ success: false, error: 'Cliente no encontrado.' });
        }

        const historial = await ClientesBunkerModel.obtenerHistorialFiscal(cliente.id, pool);
        const borradoresAbiertos = await consultarBorradoresAbiertosCliente(cliente.lomas_soft_id, pool);

        return res.json({
            success: true,
            data: {
                cliente_id: Number(cliente.id),
                codigo_bunker_cliente: cliente.codigo_bunker_cliente,
                cliente_nombre: cliente.cliente_nombre,
                titularidad_actual: {
                    cuit_cuil: cliente.cuit_cuil || null,
                    dni: cliente.dni || null,
                    razon_social: cliente.razon_social || cliente.cliente_nombre,
                    condicion_iva: cliente.condicion_iva || 'Consumidor Final',
                    domicilio_fiscal: cliente.domicilio_fiscal || null,
                    provincia: cliente.provincia || null,
                    estado_clave: cliente.estado_clave || null,
                    categoria_monotributo: cliente.categoria_monotributo || null,
                    actividad_principal: cliente.actividad_principal || null,
                    tipo_comprobante_sugerido: resolverTipoComprobanteDesdeIva(cliente.condicion_iva)
                },
                historial,
                borradores_abiertos: borradoresAbiertos
            }
        });
    } catch (error) {
        console.error(`❌ [CLIENTES-BUNKER] Error en obtenerHistorialFiscal (${req.params.id}):`, error);
        return res.status(500).json({ success: false, error: 'Error consultando el historial fiscal del cliente.' });
    }
};

/**
 * Cambio asistido de titularidad fiscal / razón social por CUIT (o restauración desde historial).
 * Archiva la titularidad anterior en bunker_clientes_historial_fiscal, sella receptor_snapshot_json
 * en facturas históricas ya emitidas, actualiza ficha fiscal + public.clientes + B2B y despacha WhatsApp sobrio.
 * POST /api/logistica/bunker/clientes/:id/cambio-titularidad-fiscal
 */
exports.cambiarTitularidadFiscal = async (req, res) => {
    const client = await pool.connect();
    let txAbierta = false;
    try {
        const clienteIdParam = parseInt(req.params.id, 10);
        if (!Number.isInteger(clienteIdParam) || clienteIdParam <= 0) {
            return res.status(400).json({ success: false, error: 'ID de cliente inválido.' });
        }

        const body = req.body || {};
        const restaurarHistorialId = body.restaurar_historial_id ? parseInt(body.restaurar_historial_id, 10) : null;
        const confirmarCuitInactivo = body.confirmar_cuit_inactivo === true || body.confirmar_cuit_inactivo === 'true';
        const confirmarCuitDuplicado = body.confirmar_cuit_duplicado === true || body.confirmar_cuit_duplicado === 'true';
        const actualizarBorradores = body.actualizar_borradores === true || body.actualizar_borradores === 'true';
        const enviarWhatsapp = body.enviar_whatsapp === true || body.enviar_whatsapp === 'true';
        const usuarioCambio = String(req.user?.usuario || body.usuario_cambio || 'operador').trim().slice(0, 120);

        await ClientesBunkerModel.asegurarTablaHistorialFiscal(pool);

        const clientePrevioPre = await ClientesBunkerModel.obtenerPorId(clienteIdParam);
        if (!clientePrevioPre) {
            return res.status(404).json({ success: false, error: 'El cliente no existe.' });
        }

        let nuevaTitularidad = null;
        let motivoFinal = String(body.motivo || '').trim();

        if (restaurarHistorialId) {
            const histRow = await ClientesBunkerModel.obtenerRegistroHistorialFiscalPorId(restaurarHistorialId, clientePrevioPre.id, pool);
            if (!histRow) {
                return res.status(404).json({ success: false, error: 'El registro de historial fiscal no pertenece a este cliente o no existe.' });
            }
            if (!histRow.cuit_cuil && !histRow.dni) {
                return res.status(400).json({ success: false, error: 'El registro histórico seleccionado no contiene CUIT ni DNI válido para restaurar.' });
            }
            nuevaTitularidad = {
                cuit_cuil: histRow.cuit_cuil || null,
                dni: histRow.dni || null,
                razon_social: histRow.razon_social || clientePrevioPre.cliente_nombre,
                condicion_iva: histRow.condicion_iva || 'Consumidor Final',
                domicilio_fiscal: histRow.domicilio_fiscal || null,
                provincia: histRow.provincia || null,
                estado_clave: histRow.estado_clave || null,
                categoria_monotributo: histRow.categoria_monotributo || null,
                actividad_principal: histRow.actividad_principal || null
            };
            if (!motivoFinal) {
                motivoFinal = `Restauración desde historial fiscal (#${histRow.id})`;
            }
        } else {
            const cuitRaw = String(body.nuevo_cuit || body.cuit_cuil || body.cuit || '').trim();
            const cuitLimpio = cuitRaw.replace(/[^0-9]/g, '');
            if (cuitLimpio.length !== 11 || !validarCuit(cuitLimpio)) {
                return res.status(400).json({
                    success: false,
                    error: 'El nuevo CUIT/CUIL debe tener 11 dígitos válidos según Módulo 11.'
                });
            }

            if (clientePrevioPre.cuit_cuil && String(clientePrevioPre.cuit_cuil).replace(/\D/g, '') === cuitLimpio) {
                return res.status(400).json({
                    success: false,
                    error: `El cliente ya posee el CUIT ${whatsappMensajesService.formatearCuitAR(cuitLimpio)} como titularidad activa.`
                });
            }

            // Verificar unicidad de CUIT contra otros clientes (respetando par Cliente Madre <-> Nodo)
            if (!confirmarCuitDuplicado) {
                const coincidenciasCuit = await ClientesBunkerModel.obtenerTodosPorCuit(cuitLimpio);
                for (const otro of coincidenciasCuit) {
                    if (Number(otro.id) === Number(clientePrevioPre.id)) continue;
                    const esParMadreNodo = await ClientesBunkerModel.esParMadreNodoVinculado(otro.id, clientePrevioPre.id);
                    if (esParMadreNodo) continue;
                    return res.status(409).json({
                        success: false,
                        code: 'CUIT_DUPLICADO',
                        clienteNombre: otro.cliente_nombre,
                        codigoBunker: otro.codigo_bunker_cliente,
                        error: `El CUIT ${whatsappMensajesService.formatearCuitAR(cuitLimpio)} ya está asignado a "${otro.cliente_nombre}" (${otro.codigo_bunker_cliente}).`
                    });
                }
            }

            // Consultar padrón ARCA en backend si no vino una verificación previa del mismo CUIT
            const datosArcaReq = body.datos_arca && typeof body.datos_arca === 'object' ? body.datos_arca : null;
            const cuitDatosArca = datosArcaReq?.cuit ? String(datosArcaReq.cuit).replace(/\D/g, '') : '';
            let datosFiscales = null;
            if (datosArcaReq && datosArcaReq.verificado_arca === true && cuitDatosArca === cuitLimpio && datosArcaReq.razon_social) {
                datosFiscales = datosArcaReq;
            } else {
                try {
                    datosFiscales = await arcaService.consultarPadron(cuitLimpio);
                } catch (arcaErr) {
                    let statusArca = 502;
                    let msgArca = arcaErr.message || 'No se pudo consultar el padrón de ARCA.';
                    if (msgArca.includes('no fue encontrado')) {
                        statusArca = 404;
                        msgArca = 'El contribuyente (CUIT) no se encuentra registrado en el padrón de ARCA.';
                    } else if (msgArca.includes('Fallo de Padrón ARCA')) {
                        statusArca = 422;
                    } else if (msgArca.includes('timeout') || arcaErr.code === 'ECONNABORTED') {
                        statusArca = 504;
                        msgArca = 'Tiempo de espera agotado al consultar ARCA.';
                    }
                    return res.status(statusArca).json({ success: false, error: msgArca });
                }
            }

            const estadoClaveNorm = String(datosFiscales.estado_clave || '').trim().toUpperCase();
            if (estadoClaveNorm && !estadoClaveNorm.includes('ACTIVO') && !confirmarCuitInactivo) {
                return res.status(422).json({
                    success: false,
                    code: 'CUIT_NO_ACTIVO_ARCA',
                    estado_clave: datosFiscales.estado_clave,
                    error: `ARCA reporta el estado "${datosFiscales.estado_clave}" para el CUIT ${whatsappMensajesService.formatearCuitAR(cuitLimpio)}. Confirmá explícitamente si igual querés asignarlo.`
                });
            }

            const docNorm = normalizarDocumentoFiscal({
                cuit_cuil: cuitLimpio,
                dni: datosFiscales.dni || null,
                condicion_iva: datosFiscales.condicion_iva || 'Consumidor Final'
            });
            if (!docNorm.valido) {
                return res.status(400).json({ success: false, error: docNorm.error });
            }

            nuevaTitularidad = {
                cuit_cuil: docNorm.cuit_cuil,
                dni: docNorm.dni,
                razon_social: String(datosFiscales.razon_social || '').trim() || clientePrevioPre.cliente_nombre,
                condicion_iva: String(datosFiscales.condicion_iva || 'Consumidor Final').trim(),
                domicilio_fiscal: datosFiscales.domicilio_fiscal ? String(datosFiscales.domicilio_fiscal).trim() : null,
                provincia: datosFiscales.provincia ? String(datosFiscales.provincia).trim() : null,
                estado_clave: datosFiscales.estado_clave ? String(datosFiscales.estado_clave).trim() : null,
                categoria_monotributo: datosFiscales.categoria_monotributo ? String(datosFiscales.categoria_monotributo).trim() : null,
                actividad_principal: datosFiscales.actividad_principal ? String(datosFiscales.actividad_principal).trim() : null
            };
            if (!motivoFinal) {
                motivoFinal = 'Cambio de titularidad fiscal asistido por ARCA';
            }
        }

        // Transacción atómica PostgreSQL: historial + sellado de facturas históricas + actualización fiscal
        await client.query('BEGIN');
        txAbierta = true;

        const lockRes = await client.query(
            'SELECT * FROM public.bunker_clientes WHERE id = $1 FOR UPDATE',
            [clientePrevioPre.id]
        );
        const clientePrevio = lockRes.rows[0];
        if (!clientePrevio) {
            throw new Error('El cliente fue eliminado durante la operación.');
        }

        const ultHistRes = await client.query(
            `SELECT vigente_hasta
             FROM public.bunker_clientes_historial_fiscal
             WHERE bunker_cliente_id = $1
             ORDER BY vigente_hasta DESC, id DESC
             LIMIT 1`,
            [clientePrevio.id]
        );
        const vigenteDesde = ultHistRes.rows[0]?.vigente_hasta || clientePrevio.created_at || new Date();

        let historialRegistrado = null;
        if (clientePrevio.cuit_cuil || clientePrevio.dni || clientePrevio.razon_social) {
            const tipoCompPrevio = resolverTipoComprobanteDesdeIva(clientePrevio.condicion_iva).label;
            const insHist = await client.query(
                `INSERT INTO public.bunker_clientes_historial_fiscal (
                    bunker_cliente_id, codigo_bunker_cliente, cuit_cuil, dni,
                    razon_social, condicion_iva, domicilio_fiscal, provincia,
                    estado_clave, categoria_monotributo, actividad_principal,
                    tipo_comprobante_sugerido, vigente_desde, vigente_hasta,
                    cuit_reemplazante, motivo, usuario_cambio
                ) VALUES (
                    $1, $2, $3, $4,
                    $5, $6, $7, $8,
                    $9, $10, $11,
                    $12, $13, NOW(),
                    $14, $15, $16
                )
                RETURNING *`,
                [
                    clientePrevio.id,
                    clientePrevio.codigo_bunker_cliente,
                    clientePrevio.cuit_cuil || null,
                    clientePrevio.dni || null,
                    clientePrevio.razon_social || clientePrevio.cliente_nombre,
                    clientePrevio.condicion_iva || 'Consumidor Final',
                    clientePrevio.domicilio_fiscal || null,
                    clientePrevio.provincia || null,
                    clientePrevio.estado_clave || null,
                    clientePrevio.categoria_monotributo || null,
                    clientePrevio.actividad_principal || null,
                    tipoCompPrevio,
                    vigenteDesde,
                    nuevaTitularidad.cuit_cuil || nuevaTitularidad.dni || null,
                    motivoFinal,
                    usuarioCambio
                ]
            );
            historialRegistrado = insHist.rows[0];
        }

        // Blindaje #1: Sellar receptor_snapshot_json en todas las facturas ya emitidas del titular anterior
        const lomasNum = parsearLomasSoftIdNumerico(clientePrevio.lomas_soft_id);
        let facturasHistoricasSelladas = 0;
        if (lomasNum && (clientePrevio.cuit_cuil || clientePrevio.razon_social)) {
            const snapshotPrevio = {
                origen: 'cambio_titularidad_fiscal',
                razon_social: clientePrevio.razon_social || clientePrevio.cliente_nombre,
                nombre: clientePrevio.razon_social || clientePrevio.cliente_nombre,
                cuit_cuil: clientePrevio.cuit_cuil || null,
                dni: clientePrevio.dni || null,
                condicion_iva: clientePrevio.condicion_iva || 'Consumidor Final',
                domicilio_fiscal: clientePrevio.domicilio_fiscal || null,
                direccion: clientePrevio.domicilio_fiscal || null,
                provincia: clientePrevio.provincia || null,
                sellado_en: new Date().toISOString()
            };
            const docPrevio = clientePrevio.cuit_cuil || clientePrevio.dni || null;
            const sellarRes = await client.query(
                `UPDATE public.factura_facturas
                 SET receptor_snapshot_json = $1::jsonb
                 WHERE COALESCE(es_venta_nodo_b2c, false) = false
                   AND receptor_snapshot_json IS NULL
                   AND estado NOT IN ('BORRADOR', 'PENDIENTE_FACTURACION', 'RECHAZADA')
                   AND cliente_id = $2
                   AND ($3::text IS NULL OR doc_nro::text = $3::text OR doc_nro IS NULL OR doc_nro::text = '0')`,
                [JSON.stringify(snapshotPrevio), lomasNum, docPrevio]
            );
            facturasHistoricasSelladas = sellarRes.rowCount || 0;
        }

        // Actualizar únicamente campos fiscales en bunker_clientes (preservar nombre comercial, CC, contactos y Portal B2B)
        const updRes = await client.query(
            `UPDATE public.bunker_clientes
             SET razon_social = $1,
                 cuit_cuil = $2,
                 dni = $3,
                 condicion_iva = $4,
                 domicilio_fiscal = $5,
                 provincia = $6,
                 estado_clave = $7,
                 categoria_monotributo = $8,
                 actividad_principal = $9,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $10
             RETURNING *`,
            [
                nuevaTitularidad.razon_social,
                nuevaTitularidad.cuit_cuil,
                nuevaTitularidad.dni,
                nuevaTitularidad.condicion_iva,
                nuevaTitularidad.domicilio_fiscal,
                nuevaTitularidad.provincia,
                nuevaTitularidad.estado_clave,
                nuevaTitularidad.categoria_monotributo,
                nuevaTitularidad.actividad_principal,
                clientePrevio.id
            ]
        );
        const clienteActualizado = updRes.rows[0];

        // Sincronizar tabla legacy public.clientes (si existe por lomas_soft_id)
        let clientesLegacyActualizados = 0;
        if (lomasNum) {
            const legRes = await client.query(
                `UPDATE public.clientes
                 SET cuit = $1,
                     dni = COALESCE($2, dni),
                     condicion_iva = $3,
                     domicilio = COALESCE($4, domicilio),
                     provincia = COALESCE($5, provincia),
                     updated_at = NOW()
                 WHERE cliente_id = $6`,
                [
                    nuevaTitularidad.cuit_cuil,
                    nuevaTitularidad.dni,
                    nuevaTitularidad.condicion_iva,
                    nuevaTitularidad.domicilio_fiscal,
                    nuevaTitularidad.provincia,
                    lomasNum
                ]
            );
            clientesLegacyActualizados = legRes.rowCount || 0;
        }

        // Actualizar borradores / pendientes abiertos si el operador lo solicitó explícitamente
        let borradoresActualizados = 0;
        if (actualizarBorradores && lomasNum) {
            const borSpec = resolverDocTipoYDocNroParaBorrador(
                nuevaTitularidad.condicion_iva,
                nuevaTitularidad.cuit_cuil,
                nuevaTitularidad.dni
            );
            const updBorrRes = await client.query(
                `UPDATE public.factura_facturas
                 SET doc_tipo = $1,
                     doc_nro = $2,
                     condicion_iva_id = $3,
                     tipo_cbte = CASE WHEN tipo_cbte IN (1, 6, 11) THEN $4 ELSE tipo_cbte END,
                     updated_at = NOW()
                 WHERE cliente_id = $5
                   AND COALESCE(es_venta_nodo_b2c, false) = false
                   AND factura_asociada_id IS NULL
                   AND estado IN ('BORRADOR', 'PENDIENTE_FACTURACION', 'RECHAZADA')`,
                [
                    borSpec.doc_tipo,
                    borSpec.doc_nro,
                    borSpec.condicion_iva_id,
                    borSpec.tipo_cbte,
                    lomasNum
                ]
            );
            borradoresActualizados = updBorrRes.rowCount || 0;
        }

        await client.query('COMMIT');
        txAbierta = false;

        // Post-commit: sincronización B2B (solo Producción), herencia Nodo Madre y WhatsApp sobrio (:3004)
        const b2bSynced = await sincronizarPerfilB2BTitularidad(clienteActualizado);
        if (supabaseAdmin) {
            sincronizarTodoElDirectorioB2B(pool).catch(() => {});
        }
        if (typeof nodosBarrialesService.sincronizarHerenciaFiscalDesdeMadrePorId === 'function') {
            nodosBarrialesService.sincronizarHerenciaFiscalDesdeMadrePorId(Number(clienteActualizado.id)).catch(errHer => {
                console.warn('⚠️ [CLIENTES-BUNKER] Error propagando herencia fiscal al Nodo:', errHer.message);
            });
        }

        let whatsappResultado = { solicitado: false, enviado: false };
        if (enviarWhatsapp) {
            let destinatariosLista = [];
            if (body.destinatarios_whatsapp !== undefined) {
                const rawArr = Array.isArray(body.destinatarios_whatsapp)
                    ? body.destinatarios_whatsapp
                    : String(body.destinatarios_whatsapp || '').split(',');
                destinatariosLista = Array.from(new Set(rawArr.map(normalizarTelefonoCanonicoAR).filter(Boolean)));
            } else {
                destinatariosLista = resolverDestinatariosDefaultFacturaWhatsapp(clienteActualizado);
            }

            const mensajeTexto = (body.mensaje_whatsapp && String(body.mensaje_whatsapp).trim())
                ? String(body.mensaje_whatsapp).trim()
                : whatsappMensajesService.construirMensajeCambioTitularidadFiscal({
                    razonSocial: clienteActualizado.razon_social,
                    cuit: clienteActualizado.cuit_cuil || clienteActualizado.dni
                });

            whatsappResultado = await enviarConfirmacionWhatsappCambioTitularidad({
                destinatarios: destinatariosLista,
                mensajeTexto,
                fetchImpl: req._fetchImpl || fetch
            });
        }

        console.log(
            `🏛️ [CLIENTES-BUNKER] Cambio de titularidad fiscal completado para "${clienteActualizado.cliente_nombre}" (${clienteActualizado.codigo_bunker_cliente}): ` +
            `${clientePrevio.cuit_cuil || 'S/D'} -> ${clienteActualizado.cuit_cuil || clienteActualizado.dni} | ` +
            `Facturas selladas: ${facturasHistoricasSelladas} | Borradores act.: ${borradoresActualizados} | WA enviado: ${whatsappResultado.enviado}`
        );

        return res.json({
            success: true,
            data: clienteActualizado,
            historial_registrado: historialRegistrado,
            facturas_historicas_selladas: facturasHistoricasSelladas,
            clientes_legacy_actualizados: clientesLegacyActualizados,
            borradores_actualizados: borradoresActualizados,
            b2b_synced: b2bSynced,
            whatsapp_resultado: whatsappResultado,
            tipo_comprobante_sugerido: resolverTipoComprobanteDesdeIva(clienteActualizado.condicion_iva),
            message: 'Datos de facturación actualizados y titularidad anterior archivada en el historial fiscal.'
        });
    } catch (error) {
        if (txAbierta) {
            try { await client.query('ROLLBACK'); } catch (_) {}
        }
        console.error(`❌ [CLIENTES-BUNKER] Error en cambiarTitularidadFiscal (${req.params.id}):`, error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Error interno al cambiar la titularidad fiscal del cliente.'
        });
    } finally {
        client.release();
    }
};

/**
 * GET /api/logistica/bunker/clientes/permisos-notificaciones
 * Retorna el directorio unificado de contactos WhatsApp y Email de todos los clientes Búnker
 * con sus 5 categorías de permisos + estado maestro `silenciado_global`.
 */
exports.obtenerDirectorioPermisosNotificaciones = async (req, res) => {
    try {
        await whatsappPermisosService.asegurarTablaBloqueosAutomaticos(pool);
        const [resClientes, mapaBloqueos] = await Promise.all([
            pool.query(`
                SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, lomas_soft_id,
                       whatsapp_facturas, email_facturas, destinatarios_saldo_config,
                       updated_at
                FROM public.bunker_clientes
                ORDER BY cliente_nombre ASC, id ASC
            `),
            whatsappPermisosService.obtenerMapaBloqueosActivos(pool, { forceRefresh: true })
        ]);

        const filasWhatsapp = [];
        const filasEmails = [];
        let clientesMultiWp = 0;

        for (const cli of resClientes.rows) {
            const wpList = whatsappPermisosService.parsearListaJsonContactos(cli.whatsapp_facturas, 'whatsapp');
            const emList = whatsappPermisosService.parsearListaJsonContactos(cli.email_facturas, 'email');

            if (wpList.length > 1) clientesMultiWp++;

            const cfgSaldo = cli.destinatarios_saldo_config && typeof cli.destinatarios_saldo_config === 'object'
                && cli.destinatarios_saldo_config.configurado === true
                ? cli.destinatarios_saldo_config
                : null;
            const saldoWpActivos = cfgSaldo && Array.isArray(cfgSaldo.whatsapp)
                ? cfgSaldo.whatsapp.map(normalizarTelefonoCanonicoAR).filter(Boolean)
                : [];
            const saldoEmActivos = cfgSaldo && Array.isArray(cfgSaldo.email)
                ? cfgSaldo.email.map(sanitizarEmailReal).filter(Boolean)
                : [];

            for (const ct of wpList) {
                const bloqueo = whatsappPermisosService.buscarBloqueoEnMapa(mapaBloqueos, ct.numero);
                const permisos = whatsappPermisosService.extraerPermisosContacto(ct, 'whatsapp', {
                    bloqueoActivo: Boolean(bloqueo),
                    saldoConfigExplicita: Boolean(cfgSaldo),
                    saldoListaActiva: saldoWpActivos
                });
                filasWhatsapp.push({
                    cliente_id: cli.id,
                    codigo_bunker_cliente: cli.codigo_bunker_cliente,
                    cliente_nombre: cli.cliente_nombre,
                    razon_social: cli.razon_social,
                    lomas_soft_id: cli.lomas_soft_id,
                    canal: 'whatsapp',
                    contact_id: ct.id,
                    identificador: ct.numero,
                    nombre: ct.nombre || '',
                    cargo: ct.cargo || '',
                    cantidad_contactos_cliente: wpList.length,
                    permisos,
                    motivo_bloqueo: bloqueo?.motivo || null,
                    updated_at: cli.updated_at
                });
            }

            for (const em of emList) {
                const permisos = whatsappPermisosService.extraerPermisosContacto(em, 'email', {
                    bloqueoActivo: false,
                    saldoConfigExplicita: Boolean(cfgSaldo),
                    saldoListaActiva: saldoEmActivos
                });
                filasEmails.push({
                    cliente_id: cli.id,
                    codigo_bunker_cliente: cli.codigo_bunker_cliente,
                    cliente_nombre: cli.cliente_nombre,
                    razon_social: cli.razon_social,
                    lomas_soft_id: cli.lomas_soft_id,
                    canal: 'email',
                    contact_id: em.id,
                    identificador: em.email,
                    nombre: em.nombre || '',
                    cargo: em.cargo || '',
                    cantidad_contactos_cliente: emList.length,
                    permisos,
                    motivo_bloqueo: null,
                    updated_at: cli.updated_at
                });
            }
        }

        const totalSilenciadosWp = filasWhatsapp.filter(f => f.permisos.silenciado_global).length;
        const totalSilenciadosEmail = filasEmails.filter(f => f.permisos.silenciado_global).length;

        res.json({
            success: true,
            whatsapp: filasWhatsapp,
            emails: filasEmails,
            resumen: {
                total_clientes: resClientes.rows.length,
                total_wp: filasWhatsapp.length,
                total_silenciados_wp: totalSilenciadosWp,
                clientes_multi_wp: clientesMultiWp,
                total_emails: filasEmails.length,
                total_silenciados_email: totalSilenciadosEmail
            }
        });
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error obteniendo directorio de permisos:', error);
        res.status(500).json({ success: false, error: 'Error al cargar el directorio de permisos.' });
    }
};

/**
 * PUT /api/logistica/bunker/clientes/:id/permisos-contacto
 * Actualiza en un paso los 5 permisos + switch maestro (`silenciado_global`) de un contacto
 * WhatsApp o Email, sincronizando `public.whatsapp_bloqueos_automaticos` y `destinatarios_saldo_config`.
 */
exports.actualizarPermisosContacto = async (req, res) => {
    try {
        const clienteId = parseInt(req.params.id, 10);
        if (isNaN(clienteId)) {
            return res.status(400).json({ success: false, error: 'ID de cliente inválido.' });
        }

        const canal = String(req.body?.canal || 'whatsapp').trim().toLowerCase();
        if (!['whatsapp', 'email'].includes(canal)) {
            return res.status(400).json({ success: false, error: 'Canal inválido (usar whatsapp o email).' });
        }

        const contactId = req.body?.contact_id ? String(req.body.contact_id).trim() : '';
        const identificadorRaw = String(req.body?.identificador || '').trim();
        const permisosReq = req.body?.permisos && typeof req.body.permisos === 'object' ? req.body.permisos : {};
        const motivoBloqueo = req.body?.motivo_bloqueo ? String(req.body.motivo_bloqueo).trim() : undefined;

        if (!contactId && !identificadorRaw) {
            return res.status(400).json({ success: false, error: 'Se requiere identificador o contact_id del contacto.' });
        }

        const clienteActual = await ClientesBunkerModel.obtenerPorId(clienteId);
        if (!clienteActual) {
            return res.status(404).json({ success: false, error: 'Cliente no encontrado.' });
        }

        const campoCol = canal === 'whatsapp' ? 'whatsapp_facturas' : 'email_facturas';
        const listaActual = whatsappPermisosService.parsearListaJsonContactos(clienteActual[campoCol], canal);
        const identNorm = canal === 'whatsapp'
            ? normalizarTelefonoCanonicoAR(identificadorRaw)
            : sanitizarEmailReal(identificadorRaw);

        const cfgSaldo = clienteActual.destinatarios_saldo_config && typeof clienteActual.destinatarios_saldo_config === 'object'
            && clienteActual.destinatarios_saldo_config.configurado === true
            ? clienteActual.destinatarios_saldo_config
            : null;
        const saldoListaActiva = cfgSaldo
            ? (canal === 'whatsapp'
                ? (cfgSaldo.whatsapp || []).map(normalizarTelefonoCanonicoAR).filter(Boolean)
                : (cfgSaldo.email || []).map(sanitizarEmailReal).filter(Boolean))
            : [];

        const mapaBloqueos = canal === 'whatsapp'
            ? await whatsappPermisosService.obtenerMapaBloqueosActivos(pool)
            : null;

        let idxEncontrado = -1;
        const listaActualizada = listaActual.map((ct, idx) => {
            const ctIdent = canal === 'whatsapp' ? ct.numero : ct.email;
            const coincide = (contactId && ct.id === contactId) || (identNorm && ctIdent === identNorm);
            if (!coincide) {
                // Asegurar coherencia de default_resumen si destinatarios_saldo_config era explícito y vamos a sincronizar
                if (cfgSaldo && permisosReq.saldos !== undefined) {
                    const enSaldo = Boolean(ctIdent && saldoListaActiva.includes(ctIdent));
                    return { ...ct, default_resumen: enSaldo && ct.silenciado_global !== true };
                }
                return ct;
            }
            idxEncontrado = idx;
            const bloqueoPrevio = canal === 'whatsapp' ? Boolean(whatsappPermisosService.buscarBloqueoEnMapa(mapaBloqueos, ct.numero)) : false;
            const permsPrev = whatsappPermisosService.extraerPermisosContacto(ct, canal, {
                bloqueoActivo: bloqueoPrevio,
                saldoConfigExplicita: Boolean(cfgSaldo),
                saldoListaActiva
            });
            const permsMerged = { ...permsPrev, ...permisosReq };
            if (permisosReq.silenciado_global === true) {
                permsMerged.silenciado_global = true;
            }
            return whatsappPermisosService.aplicarPermisosAContacto(ct, permsMerged, canal);
        });

        if (idxEncontrado === -1) {
            return res.status(404).json({ success: false, error: 'Contacto no encontrado dentro de la ficha del cliente.' });
        }

        const updRes = await pool.query(
            `UPDATE public.bunker_clientes
             SET ${campoCol} = $1,
                 updated_at = NOW()
             WHERE id = $2
             RETURNING *`,
            [JSON.stringify(listaActualizada), clienteId]
        );
        const clienteActualizado = updRes.rows[0];

        const debeSincronizarSaldos = permisosReq.saldos !== undefined || permisosReq.silenciado_global !== undefined;
        await whatsappPermisosService.sincronizarEstadoContactosCliente(clienteActualizado, pool, {
            sincronizarSaldosDesdeFlags: debeSincronizarSaldos,
            canalEditado: debeSincronizarSaldos ? canal : undefined,
            motivoBloqueo,
            creadoPor: 'bunker_tablero_permisos'
        });

        const contactoFinal = listaActualizada[idxEncontrado];
        const cfgPost = clienteActualizado.destinatarios_saldo_config && typeof clienteActualizado.destinatarios_saldo_config === 'object'
            && clienteActualizado.destinatarios_saldo_config.configurado === true
            ? clienteActualizado.destinatarios_saldo_config
            : null;
        const permsFinal = whatsappPermisosService.extraerPermisosContacto(contactoFinal, canal, {
            bloqueoActivo: contactoFinal.silenciado_global === true,
            saldoConfigExplicita: Boolean(cfgPost),
            saldoListaActiva: cfgPost
                ? (canal === 'whatsapp'
                    ? (cfgPost.whatsapp || []).map(normalizarTelefonoCanonicoAR).filter(Boolean)
                    : (cfgPost.email || []).map(sanitizarEmailReal).filter(Boolean))
                : []
        });

        res.json({
            success: true,
            cliente: clienteActualizado,
            item: {
                cliente_id: clienteActualizado.id,
                codigo_bunker_cliente: clienteActualizado.codigo_bunker_cliente,
                cliente_nombre: clienteActualizado.cliente_nombre,
                canal,
                contact_id: contactoFinal.id,
                identificador: canal === 'whatsapp' ? contactoFinal.numero : contactoFinal.email,
                nombre: contactoFinal.nombre || '',
                cargo: contactoFinal.cargo || '',
                permisos: permsFinal
            },
            message: 'Permisos de contacto actualizados correctamente.'
        });
    } catch (error) {
        console.error('❌ [CLIENTES-BUNKER] Error actualizando permisos de contacto:', error);
        res.status(500).json({ success: false, error: 'Error al actualizar permisos del contacto.' });
    }
};

exports._testHelpers = {
    resolverTipoComprobanteDesdeIva,
    resolverDestinatariosDefaultFacturaWhatsapp,
    enviarConfirmacionWhatsappCambioTitularidad
};


