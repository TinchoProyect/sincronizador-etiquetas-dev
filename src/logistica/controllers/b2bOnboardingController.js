const crypto = require('crypto');
const QRCode = require('qrcode');
const { pool } = require('../config/database');
const { createClient } = require('@supabase/supabase-js');
const {
    parsearContactoWhatsapp,
    sincronizarTodoElDirectorioB2B,
    sincronizarListasClienteEnNube
} = require('../services/b2bDirectorySyncService');
const { getPortalB2BUrl, resolverRedirectOriginB2B } = require('../../shared/portalUrlHelper');
const b2bWhatsappAuthService = require('../services/b2bWhatsappAuthService');
const {
    esModoLaboratorioBloqueadoB2B,
    sanitizarEmailReal,
    esEmailPlaceholderInterno,
    asegurarEsquemaPortalInvitaciones,
    revocarInvitacionesPreviasCliente
} = require('../services/portalB2BAccesoService');

// Configuración de Supabase B2B (obtenidas del .env)
const SUPABASE_URL = process.env.SUPABASE_B2B_URL;
const SUPABASE_KEY = process.env.SUPABASE_B2B_SERVICE_KEY; // Service Role Key para crear usuarios y perfiles

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
        autoRefreshToken: false,
        persistSession: false
    }
});

/**
 * Helper para normalizar y limpiar números telefónicos
 */
function sanitizarNumero(numero) {
    if (!numero) return '';
    return String(numero).replace(/[^0-9]/g, '').trim();
}

/**
 * Helper para validar coincidencia de número ingresado contra contactos del cliente
 */
function verificarCoincidenciaTelefono(rawContactos, numeroIngresado) {
    const ingresadoSanitizado = sanitizarNumero(numeroIngresado);
    if (!ingresadoSanitizado) return false;

    if (!rawContactos) return false;
    const val = rawContactos.trim();

    if (val.startsWith('[')) {
        try {
            const contactos = JSON.parse(val);
            return contactos.some(c => {
                const numSanitizado = sanitizarNumero(c.numero);
                // Compara si el ingresado termina con el número del contacto (tolerando prefijos de país)
                return numSanitizado && (ingresadoSanitizado.endsWith(numSanitizado) || numSanitizado.endsWith(ingresadoSanitizado));
            });
        } catch (err) {
            console.error('❌ [B2B-ONBOARDING] Error al parsear contactos del cliente:', err.message);
        }
    }

    const numSanitizado = sanitizarNumero(val);
    return numSanitizado && (ingresadoSanitizado.endsWith(numSanitizado) || numSanitizado.endsWith(ingresadoSanitizado));
}

/**
 * Helper para agregar un contacto a la lista JSON de email_facturas
 */
function agregarContactoEmail(emailFacturasOriginal, nuevoEmail, nombre = '', cargo = '') {
    if (!nuevoEmail || !nuevoEmail.trim()) return emailFacturasOriginal;
    const cleanEmail = nuevoEmail.trim().toLowerCase();
    
    let contacts = [];
    const original = (emailFacturasOriginal || '').trim();
    if (original) {
        if (original.startsWith('[')) {
            try {
                contacts = JSON.parse(original);
            } catch (e) {
                // Fallback si no es JSON válido
            }
        } else {
            // Fallback para lista separada por comas
            contacts = original.split(',').map(em => ({
                email: em.trim().toLowerCase(),
                nombre: '',
                cargo: ''
            })).filter(c => c.email);
        }
    }
    
    if (!Array.isArray(contacts)) {
        contacts = [];
    }
    
    const exists = contacts.some(c => c.email && c.email.toLowerCase() === cleanEmail);
    if (!exists) {
        contacts.push({
            email: cleanEmail,
            nombre: (nombre || '').trim(),
            cargo: (cargo || '').trim()
        });
    } else {
        contacts = contacts.map(c => {
            if (c.email && c.email.toLowerCase() === cleanEmail) {
                return {
                    email: cleanEmail,
                    nombre: (nombre || c.nombre || '').trim(),
                    cargo: (cargo || c.cargo || '').trim()
                };
            }
            return c;
        });
    }
    
    return JSON.stringify(contacts);
}

/**
 * Helper Ownership Lock: determina si un cliente ya posee una cuenta B2B activa
 * (invitación realmente consumida en onboarding/primer login, email real en ficha distinto al nuevo,
 * o usuario Auth activo con login previo / email real en Supabase Producción).
 */
async function verificarCuentaYaActivaParaOnboarding({
    dbPool = pool,
    supabaseAdminClient = supabaseAdmin,
    clienteRow,
    emailNuevo = ''
}) {
    const cid = String(clienteRow?.codigo_bunker_cliente || '').trim();
    if (!cid) return { activa: false, motivo: null };

    const nuevoMailNorm = String(emailNuevo || '').trim().toLowerCase();

    // 1. Invitación realmente consumida en onboarding o primer login (ignora REVOCADA/EXPIRADA)
    await asegurarEsquemaPortalInvitaciones(dbPool);
    const resUsada = await dbPool.query(
        `SELECT 1
         FROM public.portal_invitaciones
         WHERE cliente_id = $1
           AND usado = TRUE
           AND COALESCE(motivo_cierre, 'ONBOARDING') NOT IN ('REVOCADA', 'EXPIRADA')
         LIMIT 1`,
        [cid]
    );
    if (resUsada.rows.length > 0) {
        return { activa: true, motivo: 'INVITACION_CONSUMIDA' };
    }

    // 2. Email real ya asignado al titular en bunker_clientes distinto al nuevo
    const emailRealFicha = sanitizarEmailReal(clienteRow?.email_portal);
    if (emailRealFicha && nuevoMailNorm && emailRealFicha !== nuevoMailNorm) {
        return { activa: true, motivo: 'EMAIL_TITULAR_DIFERENTE' };
    }

    // 3. Verificación cloud en Producción
    if (!esModoLaboratorioBloqueadoB2B() && supabaseAdminClient) {
        try {
            const { data: prof } = await supabaseAdminClient
                .from('clientes_b2b_perfiles')
                .select('id, email')
                .eq('cliente_id', cid)
                .maybeSingle();

            if (prof?.id) {
                const { data: authWrap } = await supabaseAdminClient.auth.admin.getUserById(prof.id);
                const authUser = authWrap?.user;
                const authMailReal = sanitizarEmailReal(authUser?.email || prof.email);

                if (authUser?.last_sign_in_at) {
                    return { activa: true, motivo: 'AUTH_CON_INGRESO_PREVIO', uuid: prof.id };
                }
                if (authMailReal && (!nuevoMailNorm || authMailReal !== nuevoMailNorm)) {
                    return { activa: true, motivo: 'PERFIL_EMAIL_REAL_ACTIVO', uuid: prof.id };
                }
            }
        } catch (_) {}
    }

    return { activa: false, motivo: null };
}

/**
 * 1. Generar Invitación de Onboarding por WhatsApp
 * POST /api/logistica/b2b-onboarding/invitar
 */
exports.invitarCliente = async (req, res) => {
    try {
        const { cliente_id, codigo_bunker_cliente, id, canal, destino, mensajeTexto } = req.body;
        const resolvedId = cliente_id || codigo_bunker_cliente || id;
        if (!resolvedId) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El ID de cliente es obligatorio.' });
        }
        const clienteIdStr = String(resolvedId).trim();
        const canalSeleccionado = (canal === 'email') ? 'email' : 'whatsapp';

        console.log(`📡 [B2B-ONBOARDING] Generando invitación para cliente: ${clienteIdStr} | Canal: ${canalSeleccionado}`);

        // 1. Buscar cliente en la base de datos local
        const queryCliente = `
            SELECT id, codigo_bunker_cliente, lomas_soft_id, cuit_cuil, cliente_nombre, razon_social, whatsapp_facturas, email_portal, email_portal_nombre, email_portal_cargo, email_facturas
            FROM public.bunker_clientes 
            WHERE codigo_bunker_cliente = $1 
               OR lomas_soft_id = $1 
               OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
               OR id::text = $1
            LIMIT 1
        `;
        const resCliente = await pool.query(queryCliente, [clienteIdStr]);
        if (resCliente.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'No encontrado', message: 'El cliente no se encuentra registrado en el sistema Búnker.' });
        }

        const cliente = resCliente.rows[0];

        // 2. Extraer destino según el canal
        let whatsappDestino = '';
        let emailDestino = '';

        if (canalSeleccionado === 'email') {
            emailDestino = String(destino || cliente.email_portal || '').trim();
            if (!emailDestino) {
                return res.status(400).json({ 
                    success: false, 
                    error: 'Sin contacto email', 
                    message: 'La dirección de correo electrónico es obligatoria para enviar la invitación por Email.' 
                });
            }
        } else {
            // Canal WhatsApp
            if (destino) {
                whatsappDestino = sanitizarNumero(destino);
            } else {
                if (cliente.whatsapp_facturas && cliente.whatsapp_facturas.trim()) {
                    const val = cliente.whatsapp_facturas.trim();
                    if (val.startsWith('[')) {
                        try {
                            const contactosRaw = JSON.parse(val);
                            const contactos = Array.isArray(contactosRaw)
                                ? contactosRaw.filter(c => c && c.silenciado_global !== true)
                                : [];
                            const defaultContact = contactos.find(c => c.default_resumen === true) || 
                                                   contactos.find(c => c.default === true) || 
                                                   contactos[0];
                            if (defaultContact) whatsappDestino = defaultContact.numero;
                        } catch (e) {
                            whatsappDestino = val;
                        }
                    } else {
                        whatsappDestino = val;
                    }
                }
            }

            whatsappDestino = sanitizarNumero(whatsappDestino);
            if (!whatsappDestino) {
                return res.status(400).json({ 
                    success: false, 
                    error: 'Sin contacto móvil', 
                    message: 'El cliente no posee un número de WhatsApp configurado en su ficha.' 
                });
            }
        }
 
        // --- 2c. AUTO-LIMPIEZA SEGURA EN SUPABASE (solo fuera de Laboratorio y solo del MISMO cliente_id) ---
        if (!esModoLaboratorioBloqueadoB2B()) {
            try {
                const targetEmail = (emailDestino || cliente.email_portal || '').trim().toLowerCase();

                // A. Buscar si el cliente ya tiene un perfil registrado en Supabase
                const { data: profile } = await supabaseAdmin
                    .from('clientes_b2b_perfiles')
                    .select('id, email, cliente_id')
                    .eq('cliente_id', cliente.codigo_bunker_cliente)
                    .maybeSingle();

                if (profile && profile.cliente_id === cliente.codigo_bunker_cliente) {
                    console.log(`🧹 [B2B-ONBOARDING] Usuario previo encontrado para cliente ${cliente.codigo_bunker_cliente} (UUID: ${profile.id}). Eliminando...`);
                    await supabaseAdmin.auth.admin.deleteUser(profile.id);
                }

                // B. Si el correo existe en Auth, verificar que pertenezca al MISMO cliente antes de borrar (jamás borrar otro titular)
                if (targetEmail && !esEmailPlaceholderInterno(targetEmail)) {
                    const { data: listUsers, error: listError } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
                    if (!listError && listUsers && listUsers.users) {
                        const existingUser = listUsers.users.find(u => u.email && u.email.toLowerCase() === targetEmail);
                        const existingCid = existingUser?.app_metadata?.cliente_id || existingUser?.user_metadata?.cliente_id || null;
                        if (existingUser && existingCid && existingCid === cliente.codigo_bunker_cliente) {
                            console.log(`🧹 [B2B-ONBOARDING] Correo previo del mismo cliente encontrado en Auth: ${targetEmail} (UUID: ${existingUser.id}). Eliminando...`);
                            await supabaseAdmin.auth.admin.deleteUser(existingUser.id);
                        } else if (existingUser && existingCid && existingCid !== cliente.codigo_bunker_cliente) {
                            console.warn(`🚨 [B2B-ONBOARDING] Email ${targetEmail} pertenece a ${existingCid}; NO se elimina al invitar a ${cliente.codigo_bunker_cliente}.`);
                            return res.status(409).json({
                                success: false,
                                error: 'Email en uso',
                                message: `El correo ${targetEmail} ya pertenece a otro cliente (${existingCid}).`
                            });
                        }
                    }
                }
            } catch (cleanErr) {
                console.error('⚠️ [B2B-ONBOARDING] Error no crítico durante la auto-limpieza en Supabase:', cleanErr.message);
            }
        }

        // 3. Revocar invitaciones previas sin usar y generar token de 64 caracteres (vigencia fija 72h)
        await revocarInvitacionesPreviasCliente({
            dbPool: pool,
            supabaseAdmin,
            clienteId: cliente.codigo_bunker_cliente,
            motivo: 'REVOCADA'
        });

        const token = crypto.randomBytes(32).toString('hex');
        const codigoActivacion = token.substring(0, 6);
        const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72 horas

        // 4. Registrar invitación en base local
        await pool.query(
            `INSERT INTO public.portal_invitaciones (token, cliente_id, expires_at)
             VALUES ($1, $2, $3)`,
            [token, cliente.codigo_bunker_cliente, expiresAt]
        );

        // Persistir el correo en la ficha local bunker_clientes si fue provisto en la invitación
        if (emailDestino) {
            const updatedEmailFacturas = agregarContactoEmail(cliente.email_facturas, emailDestino, cliente.email_portal_nombre, cliente.email_portal_cargo);
            await pool.query(
                `UPDATE public.bunker_clientes 
                 SET email_portal = $1,
                     email_facturas = $2,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE codigo_bunker_cliente = $3`,
                [emailDestino.toLowerCase(), updatedEmailFacturas, cliente.codigo_bunker_cliente]
            );
        }

        // 4b. Sincronizar listas de precios y directorio cloud + Registrar invitación en Supabase Cloud (solo fuera de Laboratorio)
        if (!esModoLaboratorioBloqueadoB2B()) try {
            await sincronizarListasClienteEnNube(cliente.codigo_bunker_cliente);
            sincronizarTodoElDirectorioB2B().catch(() => {});

            const { contactName, phoneMasked } = parsearContactoWhatsapp(cliente.whatsapp_facturas);
            const bunkerNumMatch = String(cliente.codigo_bunker_cliente).match(/(\d+)/);
            const bunkerNum = bunkerNumMatch ? String(parseInt(bunkerNumMatch[1], 10)) : '';
            const legacyId = cliente.lomas_soft_id ? String(cliente.lomas_soft_id).trim() : null;
            const legacyNum = (legacyId && /^\d+$/.test(legacyId)) ? String(parseInt(legacyId, 10)) : legacyId;
            const cuitClean = cliente.cuit_cuil ? String(cliente.cuit_cuil).replace(/\D/g, '') : null;
            const nombreContactoInferido = (cliente.email_portal_nombre && String(cliente.email_portal_nombre).trim())
                ? String(cliente.email_portal_nombre).trim()
                : (contactName || null);

            const metadataCargoJson = JSON.stringify({
                legacy_id: legacyId,
                legacy_num: legacyNum,
                bunker_num: bunkerNum,
                cuit: cuitClean,
                nombre: cliente.cliente_nombre || cliente.razon_social,
                contact_name: nombreContactoInferido || '',
                phone_masked: phoneMasked
            });

            console.log(`📡 [B2B-ONBOARDING] Persistiendo invitación en Supabase: ${token}`);
            const supabaseUrlInvitacion = `${SUPABASE_URL}/rest/v1/clientes_b2b_invitaciones`;
            const responseSupaInvite = await fetch(supabaseUrlInvitacion, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'return=minimal'
                },
                body: JSON.stringify({
                    token: token,
                    cliente_id: cliente.codigo_bunker_cliente,
                    expires_at: expiresAt.toISOString(),
                    usado: false,
                    razon_social: cliente.razon_social || cliente.cliente_nombre,
                    email_portal: emailDestino || cliente.email_portal || '',
                    email_portal_nombre: nombreContactoInferido,
                    email_portal_cargo: metadataCargoJson
                })
            });

            if (!responseSupaInvite.ok) {
                const errSupaText = await responseSupaInvite.text();
                console.error('❌ [B2B-ONBOARDING] Error al guardar invitación en Supabase:', errSupaText);
            } else {
                console.log(`✅ [B2B-ONBOARDING] Invitación registrada con éxito en Supabase.`);
            }
        } catch (supaErr) {
            console.error('❌ [B2B-ONBOARDING] Falla de red al conectar con Supabase para registrar invitación:', supaErr.message);
        }
        // 5. Enviar mensaje de invitación por el canal seleccionado
        const portalUrl = getPortalB2BUrl();
        // Usamos Hash Routing para evitar el error 404 del servidor/CDN en la carga inicial de subrutas.
        // Agregamos un parámetro de versión/token antes del Hash (?t=...) para evadir el agresivo caché
        // de pre-visualización de enlaces de WhatsApp (de lo contrario, WhatsApp muestra imágenes viejas).
        const linkOnboarding = `${portalUrl}/?t=${token.slice(0, 6)}`;
        
        if (canalSeleccionado === 'email') {
            console.log(`✉️ [B2B-ONBOARDING] Despachando mensaje de invitación por Email a: ${emailDestino}`);
            
            // Usar el texto editado o fallback con reemplazo de placeholder
            let textoCuerpo = mensajeTexto ? mensajeTexto.trim() : '';
            if (textoCuerpo) {
                if (textoCuerpo.includes('[Enlace_Al_Portal]')) {
                    textoCuerpo = textoCuerpo.replace(/\[Enlace_Al_Portal\]/g, linkOnboarding);
                } else {
                    textoCuerpo = textoCuerpo + `\n\nEntrá acá: ${linkOnboarding}`;
                }
                if (textoCuerpo.includes('[Codigo_Activacion]')) {
                    textoCuerpo = textoCuerpo.replace(/\[Codigo_Activacion\]/g, codigoActivacion);
                }
            } else {
                textoCuerpo = `¡Hola! Te damos la bienvenida al nuevo portal de LAMDA. Tu código de activación es: ${codigoActivacion}. Entrá acá: ${linkOnboarding}`;
            }
            const formattedHtmlBody = textoCuerpo.replace(/\n/g, '<br/>');
 
            const emailService = require('../../facturacion/services/emailService');
            await emailService.enviarEmail({
                to: emailDestino,
                subject: 'Invitación al Portal de LAMDA',
                htmlBody: `
                    <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px; color: #1e293b; background-color: #ffffff;">
                        <div style="text-align: center; margin-bottom: 24px; border-bottom: 2px solid #f1f5f9; padding-bottom: 16px;">
                            <h2 style="color: #8e4785; margin: 0; font-size: 24px; font-weight: bold;">Portal de LAMDA</h2>
                        </div>
                        <p style="font-size: 16px; line-height: 1.6; margin-bottom: 16px; color: #334155;">¡Hola, <strong>${cliente.razon_social}</strong>!</p>
                        <p style="font-size: 15px; line-height: 1.6; margin-bottom: 24px; color: #334155;">
                            ${formattedHtmlBody}
                        </p>
                        <div style="text-align: center; margin-bottom: 30px;">
                            <a href="${linkOnboarding}" style="background-color: #8e4785; color: #ffffff; padding: 12px 24px; text-decoration: none; font-weight: bold; border-radius: 6px; display: inline-block; font-size: 15px;">Activar Cuenta</a>
                        </div>
                        <p style="font-size: 13px; color: #64748b; margin-bottom: 0; border-top: 1px solid #f1f5f9; padding-top: 16px; line-height: 1.5;">
                            Este enlace tiene una validez de 72 horas. Si el botón no funciona, copie y pegue el siguiente enlace en su navegador: <br/>
                            <a href="${linkOnboarding}" style="color: #8e4785; word-break: break-all;">${linkOnboarding}</a>
                        </p>
                    </div>
                `
            });
        } else {
            // Usar el texto editado o fallback con reemplazo de placeholder
            let textoFinal = mensajeTexto ? mensajeTexto.trim() : '';
            if (textoFinal) {
                if (textoFinal.includes('[Enlace_Al_Portal]')) {
                    textoFinal = textoFinal.replace(/\[Enlace_Al_Portal\]/g, linkOnboarding);
                } else {
                    textoFinal = textoFinal + `\n\nEntrá acá: ${linkOnboarding}`;
                }
                if (textoFinal.includes('[Codigo_Activacion]')) {
                    textoFinal = textoFinal.replace(/\[Codigo_Activacion\]/g, codigoActivacion);
                }
            } else {
                textoFinal = `¡Hola! Te damos la bienvenida al nuevo portal de LAMDA. Tu código de activación es: ${codigoActivacion}. Entrá acá: ${linkOnboarding}`;
            }

            console.log(`📱 [B2B-ONBOARDING] Despachando mensaje de invitación por WhatsApp a: ${whatsappDestino}`);
            
            const responseWp = await fetch('http://localhost:3004/facturacion/whatsapp/enviar-mensaje', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    destinatarios: whatsappDestino,
                    mensajeTexto: textoFinal
                })
            });

            const resJson = await responseWp.json();
            if (!responseWp.ok || !resJson.success) {
                throw new Error(resJson.error || 'Falla del microservicio de mensajería (3004).');
            }
        }

        res.json({
            success: true,
            message: `Invitación generada y despachada por ${canalSeleccionado === 'email' ? 'Email' : 'WhatsApp'} con éxito.`,
            data: {
                cliente_id: cliente.codigo_bunker_cliente,
                canal: canalSeleccionado,
                destino: canalSeleccionado === 'email' ? emailDestino : whatsappDestino,
                expires_at: expiresAt,
                token: token,
                link: linkOnboarding
            }
        });

    } catch (error) {
        console.error('❌ [B2B-ONBOARDING] Error al enviar invitación:', error.message);
        res.status(500).json({ 
            success: false, 
            error: 'Falla del servidor', 
            message: 'No se pudo generar ni despachar la invitación en este momento. Intente más tarde.' 
        });
    }
};

/**
 * 2. Validar Token de Invitación (Desde Frontend)
 * GET /api/b2b/validar-token?token=...
 * GET /api/logistica/b2b-onboarding/validar-token?token=...
 */
exports.validarToken = async (req, res) => {
    try {
        const rawToken = String(req.query.token || '').trim().toLowerCase();
        if (!rawToken || !(/^[a-f0-9]{6}$/.test(rawToken) || /^[a-f0-9]{64}$/.test(rawToken))) {
            return res.status(400).json({
                success: false,
                error: 'Token inválido',
                message: 'Ingresá un código de activación válido de 6 caracteres recibido por WhatsApp o Email.'
            });
        }

        const isShortCode = rawToken.length === 6;
        const queryToken = `
            SELECT i.token, i.cliente_id, i.expires_at, i.usado,
                   bc.codigo_bunker_cliente, bc.razon_social, bc.cliente_nombre,
                   bc.email_portal, bc.email_portal_nombre, bc.email_portal_cargo, bc.whatsapp_facturas
            FROM public.portal_invitaciones i
            JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = i.cliente_id
            WHERE ${isShortCode ? "LOWER(i.token) LIKE $1 || '%'" : "LOWER(i.token) = $1"}
            ORDER BY i.id DESC
            LIMIT 1
        `;
        const resToken = await pool.query(queryToken, [rawToken]);
        if (resToken.rows.length === 0) {
            return res.status(400).json({ success: false, error: 'Inexistente', message: 'El código de activación no es válido o ha expirado.' });
        }

        const row = resToken.rows[0];

        if (row.usado) {
            return res.status(400).json({ success: false, error: 'Usado', message: 'Este código de activación ya ha sido utilizado o fue reemplazado por uno nuevo.' });
        }

        if (new Date(row.expires_at) < new Date()) {
            return res.status(400).json({ success: false, error: 'Expirado', message: 'El código de activación ha expirado.' });
        }

        const checkActiva = await verificarCuentaYaActivaParaOnboarding({
            dbPool: pool,
            supabaseAdminClient: supabaseAdmin,
            clienteRow: row
        });
        if (checkActiva.activa) {
            return res.status(409).json({
                success: false,
                code: 'ACCOUNT_ALREADY_ACTIVE',
                estado: 'USADO',
                nombre_empresa: row.razon_social || row.cliente_nombre || row.cliente_id,
                message: 'Esta cuenta ya se encuentra activa. Ingresá directamente con tu WhatsApp.'
            });
        }

        const wpParsed = parsearContactoWhatsapp(row.whatsapp_facturas || '');
        const emailReal = sanitizarEmailReal(row.email_portal) || '';

        res.json({
            success: true,
            data: {
                token: row.token,
                cliente_id: row.cliente_id,
                razon_social: row.razon_social || row.cliente_nombre || row.cliente_id,
                email_portal: emailReal,
                email_portal_nombre: row.email_portal_nombre || wpParsed.contactName || '',
                email_portal_cargo: row.email_portal_cargo || '',
                telefono_mascara: wpParsed.phoneMasked || ''
            }
        });

    } catch (error) {
        console.error('❌ [B2B-ONBOARDING] Error al validar token:', error.message);
        res.status(500).json({
            success: false,
            error: 'Falla del servidor',
            message: 'Ocurrió un error en el servidor al verificar el token de acceso.'
        });
    }
};

/**
 * 3. Completar Registro y Alta en Supabase Auth (con Ownership Lock y Cross-Client Email Lock)
 * POST /api/b2b/completar-onboarding
 * POST /api/logistica/b2b-onboarding/completar-onboarding
 */
exports.completarOnboarding = async (req, res) => {
    try {
        const { token, email, password, nombre_contacto, cargo_contacto, confirmacion_identidad } = req.body || {};
        if (!token || !email || !password || !nombre_contacto) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El correo, la contraseña y el nombre de contacto son obligatorios.' });
        }
        if (confirmacion_identidad === false) {
            return res.status(400).json({ success: false, error: 'Confirmación requerida', message: 'Confirmá que los datos del comercio corresponden a tu cuenta antes de continuar.' });
        }

        const tokenClean = String(token).trim().toLowerCase();
        if (!(/^[a-f0-9]{6}$/.test(tokenClean) || /^[a-f0-9]{64}$/.test(tokenClean))) {
            return res.status(400).json({ success: false, error: 'Token inválido', message: 'El código de activación no posee un formato válido.' });
        }

        const emailClean = String(email).trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailClean) || esEmailPlaceholderInterno(emailClean)) {
            return res.status(400).json({ success: false, error: 'Email inválido', message: 'Ingresá un correo electrónico personal o comercial válido.' });
        }

        if (String(password).length < 6) {
            return res.status(400).json({ success: false, error: 'Clave corta', message: 'La contraseña debe tener al menos 6 caracteres.' });
        }

        // 1. Validar el token de invitación y obtener datos completos del cliente
        const isShortCode = tokenClean.length === 6;
        const queryToken = `
            SELECT i.token, i.cliente_id, i.expires_at, i.usado,
                   bc.id AS bunker_id_num, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil,
                   bc.ver_stock, bc.usuario_id, bc.email_portal, bc.email_portal_nombre, bc.email_facturas
            FROM public.portal_invitaciones i
            JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = i.cliente_id
            WHERE ${isShortCode ? "LOWER(i.token) LIKE $1 || '%'" : "LOWER(i.token) = $1"}
            ORDER BY i.id DESC
            LIMIT 1
        `;
        const resToken = await pool.query(queryToken, [tokenClean]);
        if (resToken.rows.length === 0 || resToken.rows[0].usado || new Date(resToken.rows[0].expires_at) < new Date()) {
            return res.status(400).json({ success: false, error: 'Token inválido', message: 'El enlace no es válido, ya fue usado o ha expirado.' });
        }

        const tokenRow = resToken.rows[0];
        const fullToken = tokenRow.token;

        // 1b. Ownership Lock: impedir secuestro de una cuenta ya activa
        const checkActiva = await verificarCuentaYaActivaParaOnboarding({
            dbPool: pool,
            supabaseAdminClient: supabaseAdmin,
            clienteRow: tokenRow,
            emailNuevo: emailClean
        });
        if (checkActiva.activa) {
            await revocarInvitacionesPreviasCliente({
                dbPool: pool,
                supabaseAdmin,
                clienteId: tokenRow.cliente_id,
                motivo: 'REVOCADA'
            }).catch(() => {});
            return res.status(409).json({
                success: false,
                code: 'ACCOUNT_ALREADY_ACTIVE',
                message: 'Esta cuenta ya se encuentra activa. Si olvidaste tu clave o querés ingresar, usá el acceso por WhatsApp.'
            });
        }

        // 2. Cross-Client Email Lock: validar que el correo no esté ocupado por otro cliente en el ERP local
        const queryMailDuplicado = `
            SELECT codigo_bunker_cliente, razon_social
            FROM public.bunker_clientes
            WHERE LOWER(COALESCE(email_portal, '')) = $1 AND codigo_bunker_cliente <> $2
            LIMIT 1
        `;
        const resMailDuplicado = await pool.query(queryMailDuplicado, [emailClean, tokenRow.cliente_id]);
        if (resMailDuplicado.rows.length > 0) {
            return res.status(409).json({
                success: false,
                code: 'EMAIL_IN_USE',
                error: 'Email duplicado',
                message: 'El correo electrónico ingresado ya está asociado a otra cuenta comercial.'
            });
        }

        const nombreCompletoFinal = String(nombre_contacto).trim() || (tokenRow.cliente_nombre || tokenRow.razon_social);
        const cargoFinal = cargo_contacto ? String(cargo_contacto).trim() : 'Dueño / Titular';
        const nombreEmpresaFinal = tokenRow.razon_social || tokenRow.cliente_nombre;

        // 2b. En Modo Laboratorio: completar localmente sin tocar Supabase Cloud
        if (esModoLaboratorioBloqueadoB2B()) {
            const clientLocalLab = await pool.connect();
            try {
                await clientLocalLab.query('BEGIN');
                const updatedEmailFacturas = agregarContactoEmail(tokenRow.email_facturas, emailClean, nombreCompletoFinal, cargoFinal);
                const emailActualReal = sanitizarEmailReal(tokenRow.email_portal);
                await clientLocalLab.query(
                    `UPDATE public.bunker_clientes
                     SET email_portal = CASE WHEN $1 = '' OR LOWER(COALESCE(email_portal, '')) = $2 THEN $3 ELSE email_portal END,
                         email_facturas = $4,
                         email_portal_nombre = COALESCE(NULLIF(TRIM(email_portal_nombre), ''), $5),
                         email_portal_cargo = COALESCE(NULLIF(TRIM(email_portal_cargo), ''), $6),
                         updated_at = CURRENT_TIMESTAMP
                     WHERE codigo_bunker_cliente = $7`,
                    [emailActualReal || '', emailClean, emailClean, updatedEmailFacturas, nombreCompletoFinal, cargoFinal, tokenRow.cliente_id]
                );
                await clientLocalLab.query(
                    `UPDATE public.portal_invitaciones SET usado = TRUE, motivo_cierre = 'ONBOARDING' WHERE token = $1`,
                    [fullToken]
                );
                await clientLocalLab.query(
                    `UPDATE public.portal_invitaciones SET usado = TRUE, motivo_cierre = 'REVOCADA' WHERE cliente_id = $1 AND usado = FALSE AND token <> $2`,
                    [tokenRow.cliente_id, fullToken]
                );
                await clientLocalLab.query('COMMIT');
            } catch (dbErr) {
                await clientLocalLab.query('ROLLBACK');
                throw dbErr;
            } finally {
                clientLocalLab.release();
            }

            return res.json({
                success: true,
                modo_laboratorio: true,
                cliente_id: tokenRow.cliente_id,
                email: emailClean,
                message: 'Cuenta activada correctamente (Modo Laboratorio).'
            });
        }

        // Obtener las listas de precios asignadas a este cliente
        const listIds = await sincronizarListasClienteEnNube(tokenRow.cliente_id);
        const permisos = ['compras', 'pagos'];
        if (tokenRow.ver_stock) permisos.push('ver_stock');
        if (tokenRow.usuario_id || tokenRow.cliente_id === 'CB-0006') permisos.push('servicios_colaborador');

        const appMetaPayload = {
            cliente_id: tokenRow.cliente_id,
            rol: 'Dueno',
            permisos: permisos,
            listas_precios: listIds.length > 0 ? listIds : [1],
            ver_stock: Boolean(tokenRow.ver_stock)
        };
        const userMetaPayload = {
            cliente_id: tokenRow.cliente_id,
            rol: 'Dueno',
            permisos: permisos,
            listas_precios: listIds.length > 0 ? listIds : [1],
            nombre_completo: nombreCompletoFinal,
            nombre_empresa: nombreEmpresaFinal
        };

        let userUuid = null;
        let isReactivation = false;

        // 3. Verificamos si el correo ya existe en Supabase public.clientes_b2b_perfiles
        console.log(`📡 [B2B-ONBOARDING] Verificando si el email ya existe en perfiles de Supabase: ${emailClean}`);
        const profileSearchUrl = `${SUPABASE_URL}/rest/v1/clientes_b2b_perfiles?email=eq.${encodeURIComponent(emailClean)}`;
        const responseSearch = await fetch(profileSearchUrl, {
            method: 'GET',
            headers: {
                'apikey': SUPABASE_KEY,
                'Authorization': `Bearer ${SUPABASE_KEY}`
            }
        });
        if (responseSearch.ok) {
            const profilesFound = await responseSearch.json();
            if (profilesFound.length > 0) {
                const myProfile = profilesFound.find(p => p.cliente_id === tokenRow.cliente_id);
                const otherProfile = profilesFound.find(p => p.cliente_id !== tokenRow.cliente_id);

                if (otherProfile) {
                    return res.status(409).json({
                        success: false,
                        code: 'EMAIL_IN_USE',
                        error: 'Email duplicado',
                        message: 'El correo electrónico provisto ya se encuentra registrado para otro cliente.'
                    });
                }
                if (myProfile) {
                    userUuid = myProfile.id;
                    isReactivation = true;
                }
            }
        }

        // 4. Si ya existe perfil del MISMO cliente (sin login previo), actualizar su Auth
        if (isReactivation && userUuid) {
            console.log(`🔑 [Supabase Auth] Actualizando contraseña y metadatos para usuario existente del mismo cliente: ${userUuid}`);
            const responseUpdate = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userUuid}`, {
                method: 'PUT',
                headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    password: password,
                    email_confirm: true,
                    app_metadata: appMetaPayload,
                    user_metadata: userMetaPayload
                })
            });
            if (!responseUpdate.ok) {
                const updateData = await responseUpdate.json();
                return res.status(400).json({ success: false, error: 'Falla Auth', message: updateData.msg || updateData.message || 'Error al actualizar la contraseña.' });
            }
        } else {
            // 5. Crear el usuario nuevo en Supabase Auth
            console.log(`☁️  [Supabase Auth] Registrando nuevo usuario para email: ${emailClean}`);
            const responseAuth = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_KEY,
                    'Authorization': `Bearer ${SUPABASE_KEY}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    email: emailClean,
                    password: password,
                    email_confirm: true,
                    app_metadata: appMetaPayload,
                    user_metadata: userMetaPayload
                })
            });
            const authData = await responseAuth.json();

            if (!responseAuth.ok) {
                const isAlreadyRegistered = authData.msg?.includes('already') || authData.message?.includes('already') || responseAuth.status === 422;
                if (isAlreadyRegistered) {
                    const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
                    const existingUser = (usersData?.users || []).find(u => u.email && u.email.toLowerCase() === emailClean);
                    const existingCid = existingUser?.app_metadata?.cliente_id || existingUser?.user_metadata?.cliente_id || null;

                    if (existingUser && existingCid && existingCid !== tokenRow.cliente_id) {
                        return res.status(409).json({
                            success: false,
                            code: 'EMAIL_IN_USE',
                            error: 'Email duplicado',
                            message: 'El correo electrónico provisto ya pertenece a otra cuenta comercial.'
                        });
                    }
                    if (existingUser && (!existingCid || existingCid === tokenRow.cliente_id) && !existingUser.last_sign_in_at) {
                        userUuid = existingUser.id;
                        isReactivation = true;
                        const responseUpdate = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userUuid}`, {
                            method: 'PUT',
                            headers: {
                                'apikey': SUPABASE_KEY,
                                'Authorization': `Bearer ${SUPABASE_KEY}`,
                                'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({
                                password: password,
                                email_confirm: true,
                                app_metadata: appMetaPayload,
                                user_metadata: userMetaPayload
                            })
                        });
                        if (!responseUpdate.ok) {
                            const updateData = await responseUpdate.json();
                            return res.status(400).json({ success: false, error: 'Falla Auth', message: updateData.message || 'Error al actualizar la contraseña.' });
                        }
                    } else {
                        return res.status(409).json({
                            success: false,
                            code: 'EMAIL_IN_USE',
                            error: 'Email duplicado',
                            message: 'El correo electrónico ya está registrado. Ingresá con tu WhatsApp.'
                        });
                    }
                } else {
                    const errMsg = authData.msg || authData.message || 'Error en el registro del motor de autenticación.';
                    console.error('❌ [Supabase Auth Error]:', authData);
                    return res.status(400).json({ success: false, error: 'Falla Auth', message: errMsg });
                }
            } else {
                userUuid = authData.id;
            }
        }

        // 6. Crear/Actualizar el perfil en Supabase (public.clientes_b2b_perfiles — SIN columna inexistente ver_stock)
        console.log(`☁️  [Supabase DB] Creando/Actualizando perfil B2B para UUID: ${userUuid}`);
        const responseProfile = await fetch(`${SUPABASE_URL}/rest/v1/clientes_b2b_perfiles`, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_KEY,
                'Authorization': `Bearer ${SUPABASE_KEY}`,
                'Content-Type': 'application/json',
                'Prefer': 'resolution=merge-duplicates,return=representation'
            },
            body: JSON.stringify({
                id: userUuid,
                cliente_id: tokenRow.cliente_id,
                rol: 'Dueno',
                permisos: permisos,
                nombre_completo: nombreCompletoFinal,
                nombre_empresa: nombreEmpresaFinal,
                cuit: tokenRow.cuit_cuil || null,
                email: emailClean
            })
        });
        if (!responseProfile.ok) {
            const errText = await responseProfile.text();
            console.error('❌ [Supabase DB Error] No se pudo crear o actualizar el perfil de cliente:', errText);
            if (!isReactivation) {
                await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${userUuid}`, {
                    method: 'DELETE',
                    headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
                });
            }
            throw new Error('Falla al instanciar el perfil de usuario en el catálogo contable de Supabase.');
        }

        // 7. Actualizar la base de datos local sin pisar titular real previo + marcar invitación consumida ('ONBOARDING')
        const clientLocal = await pool.connect();
        try {
            await clientLocal.query('BEGIN');
            const updatedEmailFacturas = agregarContactoEmail(tokenRow.email_facturas, emailClean, nombreCompletoFinal, cargoFinal);
            const emailActualReal = sanitizarEmailReal(tokenRow.email_portal);
            await clientLocal.query(
                `UPDATE public.bunker_clientes
                 SET email_portal = CASE WHEN $1 = '' OR LOWER(COALESCE(email_portal, '')) = $2 THEN $3 ELSE email_portal END,
                     email_facturas = $4,
                     email_portal_nombre = COALESCE(NULLIF(TRIM(email_portal_nombre), ''), $5),
                     email_portal_cargo = COALESCE(NULLIF(TRIM(email_portal_cargo), ''), $6),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE codigo_bunker_cliente = $7`,
                [emailActualReal || '', emailClean, emailClean, updatedEmailFacturas, nombreCompletoFinal, cargoFinal, tokenRow.cliente_id]
            );
            await clientLocal.query(
                `UPDATE public.portal_invitaciones SET usado = TRUE, motivo_cierre = 'ONBOARDING' WHERE token = $1`,
                [fullToken]
            );
            await clientLocal.query(
                `UPDATE public.portal_invitaciones SET usado = TRUE, motivo_cierre = 'REVOCADA' WHERE cliente_id = $1 AND usado = FALSE AND token <> $2`,
                [tokenRow.cliente_id, fullToken]
            );
            await clientLocal.query('COMMIT');
        } catch (dbErr) {
            await clientLocal.query('ROLLBACK');
            throw dbErr;
        } finally {
            clientLocal.release();
        }

        await revocarInvitacionesPreviasCliente({
            supabaseAdmin,
            clienteId: tokenRow.cliente_id,
            motivo: 'ONBOARDING'
        }).catch(() => {});
        sincronizarTodoElDirectorioB2B().catch(() => {});

        console.log(`✅ [B2B-ONBOARDING] Registro completado para ${tokenRow.cliente_id}. Email: ${emailClean}`);

        res.json({
            success: true,
            isReactivation,
            cliente_id: tokenRow.cliente_id,
            email: emailClean,
            message: isReactivation
                ? 'Su cuenta ya se encontraba registrada sin uso previo. La contraseña ha sido actualizada con éxito.'
                : 'Acceso registrado correctamente. Ya puede iniciar sesión en el portal B2B.'
        });

    } catch (error) {
        console.error('❌ [B2B-ONBOARDING] Error al completar onboarding:', error.message);
        res.status(500).json({
            success: false,
            error: 'Error interno',
            message: 'Ocurrió un error en el servidor al registrar su cuenta comercial.'
        });
    }
};

/**
 * 4. Solicitar OTP por WhatsApp (Autoservicio)
 * POST /api/logistica/b2b-onboarding/otp/solicitar
 */
exports.solicitarOtp = async (req, res) => {
    try {
        const { cliente_id, whatsapp } = req.body;
        if (!cliente_id || !whatsapp) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El código de cliente y el número de WhatsApp son obligatorios.' });
        }
        const clienteIdStr = String(cliente_id).trim();

        const ingresadoSanitizado = sanitizarNumero(whatsapp);
        if (!ingresadoSanitizado) {
            return res.status(400).json({ success: false, error: 'Móvil no válido', message: 'El número de WhatsApp ingresado no posee un formato correcto.' });
        }

        // 1. Buscar cliente en la base local
        const queryCliente = `
            SELECT codigo_bunker_cliente, cliente_nombre, razon_social, whatsapp_facturas 
            FROM public.bunker_clientes 
            WHERE codigo_bunker_cliente = $1 
               OR lomas_soft_id = $1 
               OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
            LIMIT 1
        `;
        const resCliente = await pool.query(queryCliente, [clienteIdStr]);
        if (resCliente.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'No encontrado', message: 'El código de cliente no corresponde a un distribuidor registrado.' });
        }

        const cliente = resCliente.rows[0];

        // 2. Validar coincidencia de teléfono con contactos registrados
        if (!verificarCoincidenciaTelefono(cliente.whatsapp_facturas, ingresadoSanitizado)) {
            return res.status(400).json({ 
                success: false, 
                error: 'Sin coincidencia', 
                message: 'El número de WhatsApp ingresado no coincide con el registrado en su ficha de cliente. Póngase en contacto con la distribuidora para actualizar sus datos de contacto.' 
            });
        }

        // 3. Generar OTP de 6 dígitos
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutos de vigencia

        // 4. Persistir OTP en base local
        await pool.query(
            `INSERT INTO public.portal_otp (cliente_id, whatsapp, codigo, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [cliente.codigo_bunker_cliente, ingresadoSanitizado, otp, expiresAt]
        );

        // 5. Despachar el OTP por WhatsApp a través del puerto 3004
        const mensajeTexto = `🔑 *Portal B2B LAMDA*
Su código de activación es: *${otp}*

_Este código expira en 5 minutos._`;

        console.log(`📱 [B2B-OTP] Despachando OTP a: ${ingresadoSanitizado}`);

        const responseWp = await fetch('http://localhost:3004/facturacion/whatsapp/enviar-mensaje', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                destinatarios: ingresadoSanitizado,
                mensajeTexto: mensajeTexto
            })
        });

        const resJson = await responseWp.json();
        if (!responseWp.ok || !resJson.success) {
            throw new Error(resJson.error || 'Falla del microservicio de mensajería (3004).');
        }

        res.json({
            success: true,
            message: 'Código de verificación OTP enviado exitosamente por WhatsApp.'
        });

    } catch (error) {
        console.error('❌ [B2B-OTP] Error al solicitar OTP:', error.message);
        res.status(500).json({ 
            success: false, 
            error: 'Falla del servidor', 
            message: 'No se pudo despachar el código OTP en este momento. Intente más tarde.' 
        });
    }
};

/**
 * 5. Verificar OTP y Generar Token de Activación
 * POST /api/logistica/b2b-onboarding/otp/verificar
 */
exports.verificarOtp = async (req, res) => {
    try {
        const { cliente_id, otp } = req.body;
        if (!cliente_id || !otp) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El código de cliente y el OTP son requeridos.' });
        }

        const clienteIdStr = String(cliente_id).trim();
        const otpClean = String(otp).trim();

        // 1. Obtener el codigo_bunker_cliente real (resuelve ceros a la izquierda y códigos Lomasoft)
        const queryCliente = `
            SELECT codigo_bunker_cliente 
            FROM public.bunker_clientes 
            WHERE codigo_bunker_cliente = $1 
               OR lomas_soft_id = $1 
               OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
            LIMIT 1
        `;
        const resCliente = await pool.query(queryCliente, [clienteIdStr]);
        if (resCliente.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'No encontrado', message: 'El código de cliente no corresponde a un distribuidor registrado.' });
        }

        const realClienteId = resCliente.rows[0].codigo_bunker_cliente;

        // 2. Buscar último OTP generado para este cliente
        const queryOtp = `
            SELECT id, codigo, expires_at, intentos, whatsapp
            FROM public.portal_otp
            WHERE cliente_id = $1
            ORDER BY created_at DESC
            LIMIT 1
        `;
        const resOtp = await pool.query(queryOtp, [realClienteId]);
        if (resOtp.rows.length === 0) {
            return res.status(400).json({ success: false, error: 'Inexistente', message: 'No se ha solicitado ningún código de activación para esta cuenta.' });
        }

        const otpRow = resOtp.rows[0];

        // 3. Control de intentos fallidos
        if (otpRow.intentos >= 3) {
            return res.status(400).json({ 
                success: false, 
                error: 'Bloqueado', 
                message: 'Código bloqueado por exceso de intentos fallidos. Solicite uno nuevo.' 
            });
        }

        // 4. Control de vigencia temporal
        if (new Date(otpRow.expires_at) < new Date()) {
            return res.status(400).json({ success: false, error: 'Expirado', message: 'El código de activación ha expirado. Solicite uno nuevo.' });
        }

        // 5. Comparación de código
        if (otpRow.codigo !== otpClean) {
            // Incrementar intento fallido
            await pool.query(
                `UPDATE public.portal_otp SET intentos = intentos + 1 WHERE id = $1`,
                [otpRow.id]
            );
            
            const restantes = 3 - (otpRow.intentos + 1);
            return res.status(400).json({ 
                success: false, 
                error: 'Incorrecto', 
                message: restantes > 0 
                    ? `Código incorrecto. Le quedan ${restantes} intento(s) antes de bloquear el código.` 
                    : 'Código incorrecto. Código bloqueado. Solicite uno nuevo.' 
            });
        }

        // 6. Revocar invitaciones previas sin usar y generar token temporal de 15 minutos
        await revocarInvitacionesPreviasCliente({
            dbPool: pool,
            supabaseAdmin,
            clienteId: realClienteId,
            motivo: 'REVOCADA'
        });

        const activationToken = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutos

        await pool.query(
            `INSERT INTO public.portal_invitaciones (token, cliente_id, expires_at)
             VALUES ($1, $2, $3)`,
            [activationToken, realClienteId, expiresAt]
        );

        console.log(`✅ [B2B-OTP] OTP verificado para cliente: ${realClienteId}. Token temporal generado.`);

        res.json({
            success: true,
            message: 'Verificación exitosa.',
            token: activationToken
        });

    } catch (error) {
        console.error('❌ [B2B-OTP] Error al verificar OTP:', error.message);
        res.status(500).json({ 
            success: false, 
            error: 'Falla del servidor', 
            message: 'Ocurrió un error al procesar la verificación del código OTP.' 
        });
    }
};

/**
 * Helper para validar si una IP proviene de la intranet/LAN local o localhost.
 */
function esIpPrivada(ip) {
    if (!ip) return false;
    let cleanIp = String(ip).trim();
    if (cleanIp.startsWith('::ffff:')) {
        cleanIp = cleanIp.substring(7);
    }
    
    // Loopback
    if (cleanIp === '127.0.0.1' || cleanIp === '::1' || cleanIp === 'localhost') {
        return true;
    }
    
    // RFC 1918 Private IP ranges
    const parts = cleanIp.split('.');
    if (parts.length === 4) {
        const p1 = parseInt(parts[0], 10);
        const p2 = parseInt(parts[1], 10);
        if (p1 === 10) return true;
        if (p1 === 172 && (p2 >= 16 && p2 <= 31)) return true;
        if (p1 === 192 && p2 === 168) return true;
    }
    return false;
}

/**
 * Generar enlace de Acceso Maestro (Bypass de Autenticación)
 * GET /api/logistica/b2b-onboarding/acceso-maestro/:clienteId
 */
exports.accesoMaestro = async (req, res) => {
    try {
        const { clienteId } = req.params;
        if (!clienteId) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El ID de cliente es obligatorio.' });
        }

        // 1. Validar seguridad: Solo peticiones desde la Intranet/LAN
        const clientIp = req.ip || req.connection.remoteAddress;
        console.log(`🔐 [B2B-ACCESO-MAESTRO] Solicitud recibida desde IP: ${clientIp} para cliente: ${clienteId}`);

        if (!esIpPrivada(clientIp)) {
            console.warn(`🚨 [B2B-ACCESO-MAESTRO] Intento de acceso bloqueado. IP pública no autorizada: ${clientIp}`);
            return res.status(403).json({ 
                success: false, 
                error: 'Acceso denegado', 
                message: 'Esta funcionalidad de Llave Maestra solo es válida para solicitudes iniciadas desde la red interna de la empresa.' 
            });
        }

        // 2. Buscar el email del cliente en Supabase B2B, Auth Cloud o BD local
        let targetEmail = null;

        // A. Intentar consulta en clientes_b2b_perfiles
        try {
            const { data: profile } = await supabaseAdmin
                .from('clientes_b2b_perfiles')
                .select('email')
                .eq('cliente_id', String(clienteId).trim())
                .maybeSingle();
            if (profile && profile.email) targetEmail = profile.email;
        } catch (e) {}

        // B. Intentar consulta en Auth Users por app_metadata.cliente_id
        if (!targetEmail && supabaseAdmin) {
            try {
                const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
                const matchedUser = (usersData?.users || []).find(u => 
                    u.app_metadata?.cliente_id === clienteId ||
                    u.user_metadata?.cliente_id === clienteId
                );
                if (matchedUser && matchedUser.email) targetEmail = matchedUser.email;
            } catch (e) {}
        }

        // C. Intentar consulta en bunker_clientes en PostgreSQL local
        if (!targetEmail) {
            try {
                const resCli = await pool.query(
                    `SELECT email_portal, email_facturas FROM public.bunker_clientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
                    [clienteId]
                );
                if (resCli.rows.length > 0) {
                    const row = resCli.rows[0];
                    if (row.email_portal) {
                        targetEmail = row.email_portal;
                    } else if (row.email_facturas) {
                        try {
                            const parsed = JSON.parse(row.email_facturas);
                            if (Array.isArray(parsed) && parsed[0]?.email) {
                                targetEmail = parsed[0].email;
                            }
                        } catch (e) {}
                    }
                }
            } catch (e) {}
        }

        if (!targetEmail && clienteId === 'CB-0038') {
            targetEmail = 'martin@lamdaser.com';
        }

        if (!targetEmail) {
            return res.status(404).json({ 
                success: false, 
                error: 'No registrado', 
                message: 'El cliente no posee un perfil activo en el Portal B2B. Debe invitarlo y completar el onboarding primero.' 
            });
        }

        // 2b. Auto-recuperación y verificación preventiva de consistencia Cloud (Self-Healing)
        // Asegura que el usuario exista en Auth, tenga su perfil en clientes_b2b_perfiles,
        // sus listas en clientes_b2b_perfiles_listas y app_metadata con cliente_id y listas_precios.
        try {
            const resLocalCli = await pool.query(
                `SELECT bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil, bc.condicion_iva, bc.email_portal, bc.email_portal_nombre, bc.ver_stock, bc.lomas_soft_id
                 FROM public.bunker_clientes bc
                 WHERE bc.codigo_bunker_cliente = $1 
                    OR bc.lomas_soft_id = $1 
                    OR (CASE WHEN $1 ~ '^[0-9]+$' THEN bc.lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
                 LIMIT 1`,
                [clienteId]
            );
            const localCli = resLocalCli.rows[0];

            if (localCli) {
                const targetCid = localCli.codigo_bunker_cliente;
                const cleanEmail = targetEmail.trim().toLowerCase();

                // Buscar usuario en Auth
                const { data: usersData } = await supabaseAdmin.auth.admin.listUsers();
                let matchedUser = (usersData?.users || []).find(u => 
                    u.email?.toLowerCase() === cleanEmail ||
                    u.app_metadata?.cliente_id === targetCid ||
                    (localCli.lomas_soft_id && u.app_metadata?.cliente_id === localCli.lomas_soft_id)
                );

                if (!matchedUser) {
                    console.log(`✨ [B2B-ACCESO-MAESTRO] Creando usuario Auth para ${cleanEmail} (${targetCid})...`);
                    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
                        email: cleanEmail,
                        password: crypto.randomBytes(16).toString('hex'),
                        email_confirm: true,
                        user_metadata: {
                            cliente_id: targetCid,
                            nombre_completo: localCli.email_portal_nombre || localCli.cliente_nombre,
                            nombre_empresa: localCli.razon_social || localCli.cliente_nombre
                        }
                    });
                    if (!createErr && created?.user) {
                        matchedUser = created.user;
                    }
                }

                if (matchedUser) {
                    // Obtener listas asignadas localmente
                    const resListas = await pool.query(
                        `SELECT bunker_lista_precio_id FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`,
                        [localCli.id]
                    );
                    const listIds = resListas.rows.map(r => parseInt(r.bunker_lista_precio_id, 10)).filter(lid => !isNaN(lid));

                    const permisos = ['compras', 'pagos'];
                    if (localCli.ver_stock) permisos.push('ver_stock');

                    // Asegurar perfil en clientes_b2b_perfiles
                    const upsertMasterProf = {
                        id: matchedUser.id,
                        cliente_id: targetCid,
                        rol: matchedUser.app_metadata?.rol || 'Dueno',
                        permisos: permisos,
                        nombre_completo: localCli.email_portal_nombre || localCli.cliente_nombre,
                        nombre_empresa: localCli.razon_social || localCli.cliente_nombre,
                        cuit: localCli.cuit_cuil,
                        email: cleanEmail,
                        updated_at: new Date().toISOString()
                    };
                    if (localCli.condicion_iva) {
                        upsertMasterProf.condicion_iva = String(localCli.condicion_iva).trim();
                    }
                    const upMasterRes = await supabaseAdmin.from('clientes_b2b_perfiles').upsert(upsertMasterProf);
                    if (upMasterRes.error && String(upMasterRes.error.message || '').includes('condicion_iva')) {
                        delete upsertMasterProf.condicion_iva;
                        await supabaseAdmin.from('clientes_b2b_perfiles').upsert(upsertMasterProf);
                    }

                    // Asegurar listas en clientes_b2b_perfiles_listas
                    if (listIds.length > 0) {
                        for (let idx = 0; idx < listIds.length; idx++) {
                            await supabaseAdmin.from('clientes_b2b_perfiles_listas').upsert({
                                cliente_id: targetCid,
                                lista_id: listIds[idx],
                                es_principal: idx === 0,
                                permitir_toggle_iva: false
                            }, { onConflict: 'cliente_id,lista_id' });
                        }
                    }

                    // Actualizar auth.users app_metadata
                    await supabaseAdmin.auth.admin.updateUserById(matchedUser.id, {
                        app_metadata: {
                            ...(matchedUser.app_metadata || {}),
                            cliente_id: targetCid,
                            listas_precios: listIds,
                            permisos: permisos,
                            rol: matchedUser.app_metadata?.rol || 'Dueno',
                            ver_stock: !!localCli.ver_stock,
                            condicion_iva: localCli.condicion_iva ? String(localCli.condicion_iva).trim() : (matchedUser.app_metadata?.condicion_iva || null)
                        }
                    });
                    console.log(`🛡️ [B2B-ACCESO-MAESTRO] Consistencia garantizada para ${cleanEmail}: cliente_id=${targetCid}, listas=[${listIds.join(',')}]`);
                }
            }
        } catch (healErr) {
            console.warn('⚠️ [B2B-ACCESO-MAESTRO] Advertencia en auto-reparación previa:', healErr.message);
        }

        // 3. Generar el magiclink con la API de administración de Supabase Auth
        const portalUrl = resolverRedirectOriginB2B(req);

        const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
            type: 'magiclink',
            email: targetEmail,
            options: {
                redirectTo: `${portalUrl}/`
            }
        });

        if (linkErr) {
            console.error('❌ [B2B-ACCESO-MAESTRO] Error al generar Magic Link:', linkErr.message);
            return res.status(500).json({ success: false, error: 'Error Auth', message: 'No se pudo generar el enlace de acceso maestro.' });
        }

        let magicLink = linkData.properties?.action_link;
        if (magicLink) {
            try {
                const parsedUrl = new URL(magicLink);
                parsedUrl.searchParams.set('redirect_to', `${portalUrl}/`);
                magicLink = parsedUrl.toString();
            } catch (e) {}
        }

        console.log(`✨ [B2B-ACCESO-MAESTRO] Magic Link generado exitosamente para ${targetEmail}: ${magicLink}`);

        res.json({
            success: true,
            magicLink: magicLink,
            redirectUrl: magicLink,
            url: magicLink,
            email: targetEmail,
            message: 'Acceso maestro generado exitosamente.'
        });

    } catch (error) {
        console.error('❌ [B2B-ACCESO-MAESTRO] Error interno:', error.message);
        res.status(500).json({ success: false, error: 'Error interno', message: 'Falla al procesar la solicitud de acceso maestro.' });
    }
};

/**
 * 7. Cambiar Contraseña de Cliente en Supabase Auth Cloud
 * POST /api/logistica/b2b-onboarding/cambiar-password
 */
exports.cambiarPassword = async (req, res) => {
    try {
        const { cliente_id, password } = req.body;
        if (!cliente_id || !password) {
            return res.status(400).json({ success: false, error: 'Datos incompletos', message: 'El cliente y la nueva contraseña son obligatorios.' });
        }

        const clienteIdClean = String(cliente_id).trim();

        // 1. Resolver cliente en bunker_clientes
        const queryCliente = `
            SELECT codigo_bunker_cliente, email_portal, cliente_nombre, razon_social 
            FROM public.bunker_clientes 
            WHERE codigo_bunker_cliente = $1 
               OR lomas_soft_id = $1 
               OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
            LIMIT 1
        `;
        const resCliente = await pool.query(queryCliente, [clienteIdClean]);
        if (resCliente.rows.length === 0) {
            return res.status(404).json({ success: false, error: 'No encontrado', message: 'El código de cliente no corresponde a un distribuidor registrado.' });
        }
        const cliente = resCliente.rows[0];

        // 2. Buscar usuario en Supabase Auth mediante Supabase Admin API
        const { data: { users }, error: listErr } = await supabaseAdmin.auth.admin.listUsers();
        let targetUser = users?.find(u => {
            const cid = u.user_metadata?.cliente_id || u.app_metadata?.cliente_id;
            return cid === cliente.codigo_bunker_cliente || (u.email && cliente.email_portal && u.email.toLowerCase() === cliente.email_portal.toLowerCase());
        });

        if (!targetUser) {
            // Si el usuario no existe en Supabase Auth, crearlo con las credenciales
            const targetEmail = cliente.email_portal || `${cliente.codigo_bunker_cliente.toLowerCase()}@b2b.lamdaser.com`;
            const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
                email: targetEmail,
                password: password,
                email_confirm: true,
                user_metadata: {
                    cliente_id: cliente.codigo_bunker_cliente,
                    nombre_empresa: cliente.razon_social || cliente.cliente_nombre
                },
                app_metadata: {
                    cliente_id: cliente.codigo_bunker_cliente,
                    listas_precios: [1, 2],
                    rol: 'Dueno'
                }
            });
            if (createErr) throw createErr;
            targetUser = created.user;
        } else {
            // Actualizar contraseña de forma segura usando Supabase Admin API
            const { error: updateErr } = await supabaseAdmin.auth.admin.updateUserById(targetUser.id, {
                password: password,
                email_confirm: true
            });
            if (updateErr) throw updateErr;
        }

        console.log(`✅ [B2B-CAMBIAR-PASSWORD] Contraseña actualizada exitosamente en Supabase Cloud para ${cliente.codigo_bunker_cliente} (${targetUser.email})`);

        res.json({
            success: true,
            email: targetUser.email,
            message: 'Contraseña actualizada correctamente.'
        });

    } catch (err) {
        console.error('❌ [B2B-CAMBIAR-PASSWORD] Error:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
};

/**
 * 8. Generar Enlace de Vinculación Rápida de Dispositivo (Magic Link + QR)
 * POST /api/logistica/b2b-onboarding/generar-vinculo-dispositivo
 * POST /api/b2b/generar-vinculo-dispositivo
 */
exports.generarVinculoDispositivo = async (req, res) => {
    try {
        let targetEmail = null;
        let targetCid = null;
        const modoLab = esModoLaboratorioBloqueadoB2B();

        // 1. Validar Bearer Token de Supabase si viene en headers (jamás permitir que req.body sustituya al dueño del JWT)
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ') && !modoLab) {
            const token = authHeader.split(' ')[1];
            try {
                const { data: userData } = await supabaseAdmin.auth.getUser(token);
                if (userData?.user) {
                    targetEmail = userData.user.email;
                    targetCid = userData.user.app_metadata?.cliente_id || userData.user.user_metadata?.cliente_id;
                }
            } catch (e) {}
        }

        // 2. Fuera de Laboratorio, exigir SIEMPRE JWT válido de Supabase o sesión interna req.lamdaUser
        if (!targetEmail && !modoLab && !req.lamdaUser) {
            return res.status(401).json({
                success: false,
                error: 'No autorizado',
                message: 'Se requiere sesión activa para generar un enlace de vinculación de dispositivo.'
            });
        }

        // 3. En Modo Laboratorio: devolver vínculo simulado + QR real sin contactar Supabase Cloud
        if (modoLab) {
            targetCid = String(req.body?.clienteId || req.body?.cliente_id || 'LAB-DEMO').trim();
            targetEmail = String(req.body?.email || `${targetCid.toLowerCase()}@lamdaclientes.com`).trim().toLowerCase();
            const portalUrl = resolverRedirectOriginB2B(req);
            const simToken = crypto.randomBytes(12).toString('hex');
            const magicLink = `${portalUrl}/?lab_vinculo=${simToken}&cliente=${encodeURIComponent(targetCid)}`;
            let qrDataUrl = '';
            try {
                qrDataUrl = await QRCode.toDataURL(magicLink, {
                    errorCorrectionLevel: 'M',
                    margin: 2,
                    width: 320,
                    color: { dark: '#0f172a', light: '#ffffff' }
                });
            } catch (_) {}
            return res.json({
                success: true,
                modo_laboratorio: true,
                magicLink,
                url: magicLink,
                qrDataUrl,
                email: targetEmail,
                clienteId: targetCid,
                expiresInSeconds: 600
            });
        }

        // 4. Solo si viene desde operador interno autenticado (req.lamdaUser) sin JWT cliente, tomar clienteId del body
        if (!targetEmail && req.lamdaUser) {
            targetCid = req.body.clienteId || req.body.cliente_id || targetCid;
            targetEmail = req.body.email || null;
        }

        if (!targetEmail && targetCid) {
            try {
                const { data: profile } = await supabaseAdmin
                    .from('clientes_b2b_perfiles')
                    .select('email')
                    .eq('cliente_id', targetCid)
                    .maybeSingle();
                if (profile && profile.email) targetEmail = profile.email;
            } catch (e) {}

            if (!targetEmail) {
                try {
                    const resCli = await pool.query(
                        `SELECT email_portal, email_facturas FROM public.bunker_clientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
                        [targetCid]
                    );
                    if (resCli.rows.length > 0) {
                        const row = resCli.rows[0];
                        targetEmail = row.email_portal;
                        if (!targetEmail && row.email_facturas) {
                            try {
                                const parsed = JSON.parse(row.email_facturas);
                                if (Array.isArray(parsed) && parsed[0]?.email) targetEmail = parsed[0].email;
                            } catch (e) {}
                        }
                    }
                } catch (e) {}
            }

            if (!targetEmail) {
                targetEmail = `${targetCid.toLowerCase()}@lamdaclientes.com`;
            }
        }

        if (!targetEmail) {
            return res.status(400).json({ 
                success: false, 
                error: 'Identificación requerida', 
                message: 'No se pudo identificar la cuenta del cliente para generar el vínculo.' 
            });
        }

        // 3. Generar Magic Link con Supabase Auth Admin
        const portalUrl = resolverRedirectOriginB2B(req);

        const { data: linkData, error: linkErr } = await supabaseAdmin.auth.admin.generateLink({
            type: 'magiclink',
            email: targetEmail,
            options: {
                redirectTo: `${portalUrl}/`
            }
        });

        if (linkErr) {
            console.error('❌ [B2B-VINCULO] Error al generar Magic Link:', linkErr.message);
            return res.status(500).json({ success: false, error: 'Error Auth', message: linkErr.message });
        }

        let magicLink = linkData.properties?.action_link;
        if (magicLink) {
            try {
                const parsedUrl = new URL(magicLink);
                parsedUrl.searchParams.set('redirect_to', `${portalUrl}/`);
                magicLink = parsedUrl.toString();
            } catch (e) {}
        }

        // 4. Generar QR Code en formato DataURL
        let qrDataUrl = '';
        try {
            qrDataUrl = await QRCode.toDataURL(magicLink, {
                errorCorrectionLevel: 'M',
                margin: 2,
                width: 320,
                color: {
                    dark: '#0f172a',
                    light: '#ffffff'
                }
            });
        } catch (qrErr) {
            console.warn('⚠️ [B2B-VINCULO] Error generando QR Base64:', qrErr.message);
        }

        console.log(`📱 [B2B-VINCULO] Vínculo generado para ${targetEmail} (Cliente: ${targetCid || 'N/A'})`);

        res.json({
            success: true,
            magicLink: magicLink,
            url: magicLink,
            qrDataUrl: qrDataUrl,
            email: targetEmail,
            clienteId: targetCid,
            expiresInSeconds: 600
        });

    } catch (error) {
        console.error('❌ [B2B-VINCULO] Error interno:', error.message);
        res.status(500).json({ success: false, error: 'Error interno', message: error.message });
    }
};

/**
 * 🔄 Bucle automático para escuchar e intermediar el envío de OTPs de Supabase Cloud a WhatsApp 3004
 */
let cloudOtpTimer = null;
async function procesarOtpsPendientesCloud() {
    try {
        // 1-3. Canales heredados no firmados (OTPWAP-, OTP-, OTPEMAIL-, PWDRESET-) DESACTIVADOS por seguridad.
        // Se neutralizan sin ejecutar ninguna acción ni enviar mensajes, y se limpia cualquier payload sensible en dispositivo.
        const { data: legacyOtps } = await supabaseAdmin
            .from('telemetria_accesos')
            .select('id, tipo_acceso')
            .or('tipo_acceso.ilike.OTPWAP-%,tipo_acceso.ilike.OTP-%,tipo_acceso.ilike.OTPEMAIL-%,tipo_acceso.ilike.PWDRESET-%')
            .not('tipo_acceso', 'like', '%-SENT')
            .not('tipo_acceso', 'like', '%-DONE')
            .not('tipo_acceso', 'like', '%-DISABLED')
            .order('created_at', { ascending: false })
            .limit(10);

        if (Array.isArray(legacyOtps) && legacyOtps.length > 0) {
            for (const leg of legacyOtps) {
                const prefix = String(leg.tipo_acceso || 'LEGACY').split('-')[0].toUpperCase();
                console.warn(`🛡️ [B2B-CLOUD-DISPATCHER] Comando heredado no firmado bloqueado: ${prefix} (row ${leg.id})`);
                await supabaseAdmin
                    .from('telemetria_accesos')
                    .update({
                        tipo_acceso: `${prefix}-DISABLED`,
                        dispositivo: 'LEGACY_CHANNEL_DISABLED'
                    })
                    .eq('id', leg.id);
            }
        }

        // 4. DEVPAIR-REQ- no autenticado DESACTIVADO: responde error claro para que PWAs viejas recarguen
        const { data: pendingPairings } = await supabaseAdmin
            .from('telemetria_accesos')
            .select('id, tipo_acceso')
            .like('tipo_acceso', 'DEVPAIR-REQ-%')
            .not('tipo_acceso', 'like', '%-DONE')
            .not('tipo_acceso', 'like', '%-ERROR')
            .order('created_at', { ascending: false })
            .limit(5);

        if (Array.isArray(pendingPairings) && pendingPairings.length > 0) {
            for (const item of pendingPairings) {
                const parts = String(item.tipo_acceso || '').split('-');
                const reqId = parts[2] || 'LEGACY';
                console.warn(`🛡️ [B2B-CLOUD-DISPATCHER] DEVPAIR-REQ bloqueado (row ${item.id}); debe usarse POST /api/b2b/generar-vinculo-dispositivo con JWT.`);
                await supabaseAdmin
                    .from('telemetria_accesos')
                    .update({
                        tipo_acceso: `DEVPAIR-RES-${reqId}-ERROR`,
                        dispositivo: 'Actualizá la app (recargá la página) para vincular dispositivos de forma segura.'
                    })
                    .eq('id', item.id);
            }
        }

        // 5. Ventana de compatibilidad endurecida para ONBOARD-REQ- (Fase 1):
        // exige invToken válido en public.portal_invitaciones + Ownership Lock + Cross-Client Email Lock.
        const { data: pendingOnboards } = await supabaseAdmin
            .from('telemetria_accesos')
            .select('*')
            .like('tipo_acceso', 'ONBOARD-REQ-%')
            .not('tipo_acceso', 'like', '%-DONE')
            .not('tipo_acceso', 'like', '%-ERROR')
            .order('created_at', { ascending: false })
            .limit(5);

        if (pendingOnboards && pendingOnboards.length > 0) {
            for (const item of pendingOnboards) {
                const parts = item.tipo_acceso.split('-');
                if (parts.length >= 4) {
                    const reqId = parts[2];
                    const clienteId = parts.slice(3).join('-');
                    let payload = {};
                    try {
                        payload = JSON.parse(Buffer.from(item.dispositivo || '', 'base64').toString('utf8'));
                    } catch (e) {}

                    const emailClean = String(payload.email || '').trim().toLowerCase();
                    const password = String(payload.password || '');
                    const nombreContacto = String(payload.nombre_contacto || '').trim();
                    const invToken = String(payload.token || '').trim().toLowerCase();

                    const rechazarOnboard = async (msg) => {
                        console.warn(`🚨 [B2B-CLOUD-DISPATCHER] ONBOARD-REQ rechazado para ${clienteId}: ${msg}`);
                        await supabaseAdmin
                            .from('telemetria_accesos')
                            .update({
                                tipo_acceso: `ONBOARD-RES-${reqId}-ERROR`,
                                dispositivo: msg
                            })
                            .eq('id', item.id);
                    };

                    if (!emailClean || !password || password.length < 6 || !clienteId) {
                        await rechazarOnboard('Datos de activación incompletos o inválidos.');
                        continue;
                    }
                    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailClean) || esEmailPlaceholderInterno(emailClean)) {
                        await rechazarOnboard('Correo electrónico inválido.');
                        continue;
                    }
                    if (!invToken || !(/^[a-f0-9]{6}$/.test(invToken) || /^[a-f0-9]{64}$/.test(invToken))) {
                        await rechazarOnboard('Se requiere un token de invitación válido. Recargá la aplicación e intentá nuevamente.');
                        continue;
                    }

                    try {
                        const resInvLocal = await pool.query(
                            `SELECT i.token, i.cliente_id, i.usado, i.expires_at,
                                    bc.id, bc.codigo_bunker_cliente, bc.cliente_nombre, bc.razon_social, bc.cuit_cuil,
                                    bc.ver_stock, bc.usuario_id, bc.email_portal, bc.email_facturas
                             FROM public.portal_invitaciones i
                             JOIN public.bunker_clientes bc ON bc.codigo_bunker_cliente = i.cliente_id
                             WHERE ${invToken.length === 6 ? "LOWER(i.token) LIKE $1 || '%'" : "LOWER(i.token) = $1"}
                             ORDER BY i.id DESC
                             LIMIT 1`,
                            [invToken]
                        );
                        if (resInvLocal.rows.length === 0) {
                            await rechazarOnboard('Token de invitación inexistente.');
                            continue;
                        }
                        const localRow = resInvLocal.rows[0];
                        if (localRow.cliente_id !== clienteId) {
                            await rechazarOnboard('El token no corresponde al cliente solicitado.');
                            continue;
                        }
                        if (localRow.usado || new Date(localRow.expires_at) <= new Date()) {
                            await rechazarOnboard('El token de invitación ya fue usado o expiró.');
                            continue;
                        }

                        const checkActiva = await verificarCuentaYaActivaParaOnboarding({
                            dbPool: pool,
                            supabaseAdminClient: supabaseAdmin,
                            clienteRow: localRow,
                            emailNuevo: emailClean
                        });
                        if (checkActiva.activa) {
                            await revocarInvitacionesPreviasCliente({ dbPool: pool, supabaseAdmin, clienteId, motivo: 'REVOCADA' }).catch(() => {});
                            await rechazarOnboard('Esta cuenta ya está activa. Ingresá con tu WhatsApp.');
                            continue;
                        }

                        const resMailDup = await pool.query(
                            `SELECT codigo_bunker_cliente FROM public.bunker_clientes WHERE LOWER(COALESCE(email_portal, '')) = $1 AND codigo_bunker_cliente <> $2 LIMIT 1`,
                            [emailClean, clienteId]
                        );
                        if (resMailDup.rows.length > 0) {
                            await rechazarOnboard('El correo electrónico ya está asociado a otro cliente.');
                            continue;
                        }

                        const listIds = await sincronizarListasClienteEnNube(clienteId);
                        const permisos = ['compras', 'pagos'];
                        if (localRow.ver_stock) permisos.push('ver_stock');
                        if (localRow.usuario_id || clienteId === 'CB-0006') permisos.push('servicios_colaborador');

                        const nombreFinal = nombreContacto || localRow.cliente_nombre || localRow.razon_social || clienteId;
                        const empresaFinal = localRow.razon_social || localRow.cliente_nombre || clienteId;

                        const appMeta = {
                            cliente_id: clienteId,
                            rol: 'Dueno',
                            permisos,
                            listas_precios: listIds.length > 0 ? listIds : [1],
                            ver_stock: Boolean(localRow.ver_stock)
                        };
                        const userMeta = {
                            cliente_id: clienteId,
                            rol: 'Dueno',
                            permisos,
                            listas_precios: listIds.length > 0 ? listIds : [1],
                            nombre_completo: nombreFinal,
                            nombre_empresa: empresaFinal
                        };

                        const { data: usersData } = await supabaseAdmin.auth.admin.listUsers({ perPage: 1000 });
                        let targetUser = (usersData?.users || []).find(u =>
                            u.email?.toLowerCase() === emailClean ||
                            u.app_metadata?.cliente_id === clienteId
                        );

                        if (targetUser) {
                            const existingCid = targetUser.app_metadata?.cliente_id || targetUser.user_metadata?.cliente_id || null;
                            if (existingCid && existingCid !== clienteId) {
                                await rechazarOnboard('El correo ya pertenece a otra cuenta.');
                                continue;
                            }
                            if (targetUser.last_sign_in_at) {
                                await rechazarOnboard('Esta cuenta ya fue iniciada previamente.');
                                continue;
                            }
                            const { data: updData, error: updErr } = await supabaseAdmin.auth.admin.updateUserById(targetUser.id, {
                                email: emailClean,
                                password,
                                email_confirm: true,
                                app_metadata: { ...(targetUser.app_metadata || {}), ...appMeta },
                                user_metadata: { ...(targetUser.user_metadata || {}), ...userMeta }
                            });
                            if (updErr) throw updErr;
                            targetUser = updData?.user || targetUser;
                        } else {
                            const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
                                email: emailClean,
                                password,
                                email_confirm: true,
                                app_metadata: appMeta,
                                user_metadata: userMeta
                            });
                            if (createErr) throw createErr;
                            targetUser = created.user;
                        }

                        await supabaseAdmin.from('clientes_b2b_perfiles').upsert({
                            id: targetUser.id,
                            cliente_id: clienteId,
                            rol: 'Dueno',
                            permisos,
                            nombre_completo: nombreFinal,
                            nombre_empresa: empresaFinal,
                            cuit: localRow.cuit_cuil || null,
                            email: emailClean,
                            updated_at: new Date().toISOString()
                        });

                        await pool.query(
                            `UPDATE public.portal_invitaciones SET usado = TRUE, motivo_cierre = 'ONBOARDING' WHERE token = $1`,
                            [localRow.token]
                        );
                        await revocarInvitacionesPreviasCliente({
                            dbPool: pool,
                            supabaseAdmin,
                            clienteId,
                            excluirToken: localRow.token,
                            motivo: 'REVOCADA'
                        });
                        await supabaseAdmin.from('clientes_b2b_invitaciones').update({ usado: true }).eq('token', localRow.token);

                        const updatedEmailFacturas = agregarContactoEmail(localRow.email_facturas, emailClean, nombreFinal, 'Dueño / Titular');
                        const emailActualReal = sanitizarEmailReal(localRow.email_portal);
                        await pool.query(
                            `UPDATE public.bunker_clientes
                             SET email_portal = CASE WHEN $1 = '' OR LOWER(COALESCE(email_portal, '')) = $2 THEN $3 ELSE email_portal END,
                                 email_facturas = $4,
                                 email_portal_nombre = COALESCE(NULLIF(TRIM(email_portal_nombre), ''), $5),
                                 email_portal_cargo = COALESCE(NULLIF(TRIM(email_portal_cargo), ''), $6),
                                 updated_at = CURRENT_TIMESTAMP
                             WHERE codigo_bunker_cliente = $7`,
                            [emailActualReal || '', emailClean, emailClean, updatedEmailFacturas, nombreFinal, 'Dueño / Titular', clienteId]
                        );

                        sincronizarTodoElDirectorioB2B().catch(() => {});

                        await supabaseAdmin
                            .from('telemetria_accesos')
                            .update({
                                tipo_acceso: `ONBOARD-RES-${reqId}-DONE`,
                                dispositivo: emailClean
                            })
                            .eq('id', item.id);

                        console.log(`✅ [B2B-CLOUD-DISPATCHER] Alta segura ONBOARD-REQ completada para ${clienteId} (${emailClean}).`);
                    } catch (onbErr) {
                        console.error(`❌ [B2B-CLOUD-DISPATCHER] Error en alta cloud para ${clienteId}:`, onbErr.message);
                        await rechazarOnboard(onbErr.message || 'Error al activar cuenta');
                    }
                }
            }
        }

        // 6. Auto-Curación Instantánea (Self-Healing) para altas directas via supabase.auth.signUp en Cloudflare
        const { data: recentProfiles } = await supabaseAdmin
            .from('clientes_b2b_perfiles')
            .select('id, cliente_id, email, nombre_completo, nombre_empresa, cuit')
            .order('created_at', { ascending: false })
            .limit(4);

        if (recentProfiles && recentProfiles.length > 0) {
            for (const prof of recentProfiles) {
                if (!prof.id || !prof.cliente_id || healedProfileIds.has(prof.id)) continue;

                try {
                    const { data: authUserWrap } = await supabaseAdmin.auth.admin.getUserById(prof.id);
                    const authUser = authUserWrap?.user;
                    const needsMetaFix = !authUser?.app_metadata?.cliente_id || !Array.isArray(authUser?.app_metadata?.listas_precios);

                    const { data: triggerLists } = await supabaseAdmin
                        .from('clientes_b2b_perfiles_listas')
                        .select('lista_id, fecha_inicio')
                        .eq('cliente_id', prof.cliente_id)
                        .not('fecha_inicio', 'is', null);

                    const hasDummyTriggerList = Array.isArray(triggerLists) && triggerLists.length > 0;

                    const resCli = await pool.query(
                        `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, cuit_cuil, ver_stock, usuario_id, email_facturas, email_portal
                         FROM public.bunker_clientes WHERE codigo_bunker_cliente = $1 LIMIT 1`,
                        [prof.cliente_id]
                    );
                    const localRow = resCli.rows[0] || {};
                    const needsCuitSync = !prof.cuit && Boolean(localRow.cuit_cuil && String(localRow.cuit_cuil).trim());

                    if (needsMetaFix || hasDummyTriggerList || needsCuitSync) {
                        const listIds = await sincronizarListasClienteEnNube(prof.cliente_id);
                        const permisos = ['compras', 'pagos'];
                        if (localRow.ver_stock) permisos.push('ver_stock');
                        if (localRow.usuario_id || prof.cliente_id === 'CB-0006') permisos.push('servicios_colaborador');

                        const nombreFinal = prof.nombre_completo || localRow.cliente_nombre || localRow.razon_social || prof.cliente_id;
                        const empresaFinal = localRow.razon_social || prof.nombre_empresa || localRow.cliente_nombre || prof.cliente_id;
                        const emailClean = (prof.email || authUser?.email || localRow.email_portal || '').trim().toLowerCase();

                        const appMeta = {
                            ...(authUser?.app_metadata || {}),
                            cliente_id: prof.cliente_id,
                            rol: 'Dueno',
                            permisos: permisos,
                            listas_precios: listIds.length > 0 ? listIds : [1],
                            ver_stock: Boolean(localRow.ver_stock)
                        };
                        const userMeta = {
                            ...(authUser?.user_metadata || {}),
                            cliente_id: prof.cliente_id,
                            rol: 'Dueno',
                            permisos: permisos,
                            listas_precios: listIds.length > 0 ? listIds : [1],
                            nombre_completo: nombreFinal,
                            nombre_empresa: empresaFinal
                        };

                        if (authUser) {
                            await supabaseAdmin.auth.admin.updateUserById(prof.id, {
                                email_confirm: true,
                                app_metadata: appMeta,
                                user_metadata: userMeta
                            });
                        }

                        await supabaseAdmin.from('clientes_b2b_perfiles').upsert({
                            id: prof.id,
                            cliente_id: prof.cliente_id,
                            rol: 'Dueno',
                            permisos: permisos,
                            nombre_completo: nombreFinal,
                            nombre_empresa: empresaFinal,
                            cuit: localRow.cuit_cuil || prof.cuit || null,
                            email: emailClean,
                            updated_at: new Date().toISOString()
                        });

                        if (localRow.id && emailClean) {
                            const updatedEmailFacturas = agregarContactoEmail(localRow.email_facturas, emailClean, nombreFinal, 'Dueño / Titular');
                            await pool.query(
                                `UPDATE public.bunker_clientes
                                 SET email_portal = COALESCE(NULLIF(email_portal, ''), $1),
                                     email_facturas = $2,
                                     email_portal_nombre = COALESCE(NULLIF(email_portal_nombre, ''), $3),
                                     updated_at = CURRENT_TIMESTAMP
                                 WHERE codigo_bunker_cliente = $4`,
                                [emailClean, updatedEmailFacturas, nombreFinal, prof.cliente_id]
                            );
                            await pool.query(
                                `UPDATE public.portal_invitaciones SET usado = true WHERE cliente_id = $1 AND usado = false`,
                                [prof.cliente_id]
                            );
                        }

                        sincronizarTodoElDirectorioB2B().catch(() => {});
                        console.log(`🛡️ [B2B-SELF-HEALING] Perfil y JWT blindados automáticamente para ${prof.cliente_id} (${emailClean}) con listas [${listIds.join(',')}].`);
                    }

                    healedProfileIds.add(prof.id);
                } catch (healErr) {
                    console.warn(`⚠️ [B2B-SELF-HEALING] Advertencia verificando ${prof.cliente_id}:`, healErr.message);
                }
            }
        }

    } catch (err) {
        console.warn('⚠️ [B2B-CLOUD-DISPATCHER] Warning:', err.message);
    }
}

const healedProfileIds = new Set();

const { esModoLaboratorioOSinCredencialesB2B } = require('../../actualizaPrecios/b2bAutoSyncTrigger');
const b2bDispatcherDisabled = esModoLaboratorioOSinCredencialesB2B();

if (!cloudOtpTimer && !b2bDispatcherDisabled) {
    cloudOtpTimer = setInterval(procesarOtpsPendientesCloud, 2000);
    console.log('⚡ [B2B-ONBOARDING] Cloud OTP, PWDRESET & ONBOARD Dispatcher ACTIVADO via telemetria_accesos (cada 2 seg)');
} else if (b2bDispatcherDisabled) {
    console.log('🔒 [B2B-ONBOARDING] Cloud OTP, PWDRESET & ONBOARD Dispatcher PAUSADO por candado de entorno (DAEMON_B2B_DISABLED / MODO_PRUEBA_NUBE / LABORATORIO).');
}

/**
 * 9. Listar Delegaciones Activas de Pre-Pedidos de un Cliente
 * GET /api/logistica/b2b-onboarding/delegaciones/:clienteId
 */
exports.listarDelegacionesCliente = async (req, res) => {
    try {
        const { clienteId } = req.params;
        if (!clienteId) {
            return res.status(400).json({ success: false, message: 'El código de cliente es obligatorio.' });
        }

        const resCli = await pool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, ver_stock
             FROM public.bunker_clientes
             WHERE codigo_bunker_cliente = $1
                OR lomas_soft_id = $1
                OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
                OR id::text = $1
             LIMIT 1`,
            [String(clienteId).trim()]
        );

        if (resCli.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Cliente no encontrado.' });
        }

        const cliente = resCli.rows[0];
        const portalUrl = getPortalB2BUrl();

        const { data: delegaciones, error } = await supabaseAdmin
            .from('clientes_b2b_delegaciones')
            .select('*')
            .eq('cliente_id', cliente.codigo_bunker_cliente)
            .eq('activo', true)
            .order('created_at', { ascending: false });

        if (error) throw error;

        const items = (delegaciones || []).map(d => ({
            ...d,
            dispositivo_vinculado: Boolean(d.dispositivo_vinculado_hash && String(d.dispositivo_vinculado_hash).trim() !== ''),
            link: `${portalUrl}/#/pre-pedido?token=${d.token}`
        }));

        res.json({
            success: true,
            cliente_id: cliente.codigo_bunker_cliente,
            nombre_empresa: cliente.cliente_nombre || cliente.razon_social,
            data: items
        });
    } catch (error) {
        console.error('❌ [B2B-DELEGACIONES] Error al listar delegaciones:', error.message);
        res.status(500).json({ success: false, message: error.message || 'Error al consultar delegaciones.' });
    }
};

/**
 * 10. Habilitar Operador / Colaborador para Pre-Armado de Pedidos desde Administración
 * POST /api/logistica/b2b-onboarding/habilitar-colaborador
 */
exports.habilitarColaboradorPrepedido = async (req, res) => {
    try {
        const {
            cliente_id,
            nombre_colaborador,
            telefono_colaborador,
            aprobador_nombre,
            aprobador_telefono,
            mostrar_precios,
            mostrar_sin_iva,
            permitir_toggle_iva,
            ver_stock,
            tipo_enlace,
            enviar_whatsapp,
            mensaje_texto
        } = req.body;

        if (!cliente_id) {
            return res.status(400).json({ success: false, message: 'El código de cliente es obligatorio.' });
        }

        const telOperadorClean = sanitizarNumero(telefono_colaborador);
        if (!telOperadorClean || telOperadorClean.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'El número de teléfono del operador es obligatorio para proteger el enlace con validación de dispositivo.'
            });
        }

        const resCli = await pool.query(
            `SELECT id, codigo_bunker_cliente, cliente_nombre, razon_social, ver_stock
             FROM public.bunker_clientes
             WHERE codigo_bunker_cliente = $1
                OR lomas_soft_id = $1
                OR (CASE WHEN $1 ~ '^[0-9]+$' THEN lomas_soft_id = LPAD($1, 4, '0') ELSE FALSE END)
                OR id::text = $1
             LIMIT 1`,
            [String(cliente_id).trim()]
        );

        if (resCli.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'El cliente no existe en el registro Búnker.' });
        }

        const cliente = resCli.rows[0];
        const targetClienteId = cliente.codigo_bunker_cliente;
        const nombreEmpresa = cliente.cliente_nombre || cliente.razon_social || targetClienteId;

        const portalUrl = getPortalB2BUrl();

        if (esModoLaboratorioOSinCredencialesB2B()) {
            const tokenSim = crypto.randomBytes(16).toString('hex');
            const telAprobadorCleanSim = sanitizarNumero(aprobador_telefono);
            const linkSim = `${portalUrl}/#/pre-pedido?token=${tokenSim}`;
            const ultimos4Sim = telOperadorClean.slice(-4);
            const nombreColabSim = (nombre_colaborador || 'Operador').trim();
            const textoSim = (mensaje_texto || '').trim()
                ? (mensaje_texto || '').trim()
                    .replace(/\[Enlace_PrePedido\]|\[Enlace_Al_Portal\]/g, linkSim)
                    .replace(/\[Ultimos_4_Digitos\]/g, ultimos4Sim)
                : `Hola ${nombreColabSim}, te habilitamos el enlace para armar pedidos de *${nombreEmpresa}* y enviarlos para aprobación.\n\n🔒 La primera vez ingresá los últimos 4 dígitos de tu teléfono (*${ultimos4Sim}*).\n\n👉 Ingresá acá: ${linkSim}`;

            return res.json({
                success: true,
                simulado_laboratorio: true,
                whatsappEnviado: false,
                whatsappError: null,
                message: '🧪 Modo Laboratorio: acceso de operador simulado localmente (0 escrituras en Supabase Cloud).',
                data: {
                    id: `lab-sim-${tokenSim.slice(0, 12)}`,
                    cliente_id: targetClienteId,
                    token: tokenSim,
                    nombre_empresa: nombreEmpresa,
                    nombre_colaborador: nombreColabSim,
                    telefono_colaborador: telOperadorClean,
                    aprobador_nombre: (aprobador_nombre || 'Administración').trim(),
                    aprobador_telefono: telAprobadorCleanSim || null,
                    mostrar_precios: mostrar_precios !== false,
                    mostrar_sin_iva: Boolean(mostrar_sin_iva),
                    permitir_toggle_iva: permitir_toggle_iva !== false,
                    ver_stock: ver_stock !== undefined ? Boolean(ver_stock) : Boolean(cliente.ver_stock),
                    tipo_enlace: tipo_enlace === 'unico' ? 'unico' : 'permanente',
                    listas_ids: [1],
                    activo: true,
                    simulado_laboratorio: true,
                    link: linkSim,
                    mensajeTexto: textoSim
                }
            });
        }

        // 1. Sincronizar listas de precios del cliente en la nube para asegurar catálogo actualizado
        let listIds = [];
        try {
            listIds = await sincronizarListasClienteEnNube(targetClienteId);
        } catch (eList) {
            console.warn('⚠️ [B2B-COLAB] Advertencia sincronizando listas en nube:', eList.message);
        }

        if (!Array.isArray(listIds) || listIds.length === 0) {
            const resLocalLists = await pool.query(
                `SELECT bunker_lista_precio_id FROM public.bunker_cliente_listas_precios WHERE bunker_cliente_id = $1`,
                [cliente.id]
            );
            listIds = resLocalLists.rows.map(r => parseInt(r.bunker_lista_precio_id, 10)).filter(n => !isNaN(n));
            if (listIds.length === 0) listIds = [1];
        }

        // 2. Generar token único de delegación
        const token = crypto.randomBytes(16).toString('hex');
        const telAprobadorClean = sanitizarNumero(aprobador_telefono);

        const payloadInsert = {
            cliente_id: targetClienteId,
            token: token,
            nombre_empresa: nombreEmpresa,
            nombre_colaborador: (nombre_colaborador || 'Operador').trim(),
            telefono_colaborador: telOperadorClean,
            aprobador_nombre: (aprobador_nombre || 'Administración').trim(),
            aprobador_telefono: telAprobadorClean || null,
            mostrar_precios: mostrar_precios !== false,
            mostrar_sin_iva: Boolean(mostrar_sin_iva),
            permitir_toggle_iva: permitir_toggle_iva !== false,
            ver_stock: ver_stock !== undefined ? Boolean(ver_stock) : Boolean(cliente.ver_stock),
            tipo_enlace: tipo_enlace === 'unico' ? 'unico' : 'permanente',
            listas_ids: listIds,
            activo: true
        };

        const { data: createdDel, error: insErr } = await supabaseAdmin
            .from('clientes_b2b_delegaciones')
            .insert(payloadInsert)
            .select()
            .single();

        if (insErr) throw insErr;

        const linkPrePedido = `${portalUrl}/#/pre-pedido?token=${token}`;
        const ultimos4 = telOperadorClean.slice(-4);

        let textoFinal = (mensaje_texto || '').trim();
        if (textoFinal) {
            if (textoFinal.includes('[Enlace_PrePedido]')) {
                textoFinal = textoFinal.replace(/\[Enlace_PrePedido\]/g, linkPrePedido);
            } else if (textoFinal.includes('[Enlace_Al_Portal]')) {
                textoFinal = textoFinal.replace(/\[Enlace_Al_Portal\]/g, linkPrePedido);
            } else {
                textoFinal = `${textoFinal}\n\nIngresá acá: ${linkPrePedido}`;
            }
            textoFinal = textoFinal.replace(/\[Ultimos_4_Digitos\]/g, ultimos4);
        } else {
            textoFinal = `Hola ${payloadInsert.nombre_colaborador}, te habilitamos el acceso al catálogo de artículos de LAMDA para pre-armar pedidos de *${nombreEmpresa}* y enviarlos para aprobación.\n\n🔒 *Nota:* La primera vez que abras el enlace desde tu celular, ingresá los últimos 4 dígitos de tu teléfono (*${ultimos4}*) para vincular tu dispositivo.\n\n👉 Ingresá acá: ${linkPrePedido}`;
        }

        let whatsappEnviado = false;
        let whatsappError = null;

        if (enviar_whatsapp !== false && telOperadorClean) {
            try {
                const responseWp = await fetch('http://localhost:3004/facturacion/whatsapp/enviar-mensaje', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        destinatarios: telOperadorClean,
                        mensajeTexto: textoFinal
                    })
                });
                const resJson = await responseWp.json();
                if (responseWp.ok && resJson.success) {
                    whatsappEnviado = true;
                } else {
                    whatsappError = resJson.error || 'El servicio local de WhatsApp no pudo despachar el mensaje automáticamente.';
                }
            } catch (wpErr) {
                whatsappError = wpErr.message;
            }
        }

        const waMeNumber = telOperadorClean.startsWith('54') ? telOperadorClean : `549${telOperadorClean.replace(/^0+/, '')}`;
        const waMeUrl = `https://wa.me/${waMeNumber}?text=${encodeURIComponent(textoFinal)}`;

        res.json({
            success: true,
            whatsappEnviado,
            whatsappError,
            message: whatsappEnviado
                ? 'Operador habilitado y enlace enviado por WhatsApp con éxito.'
                : 'Operador habilitado con éxito. Puede copiar el enlace o enviarlo por WhatsApp.',
            data: {
                ...createdDel,
                link: linkPrePedido,
                waMeUrl,
                mensajeTexto: textoFinal
            }
        });
    } catch (error) {
        console.error('❌ [B2B-COLAB] Error al habilitar operador de pre-pedido:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Error al habilitar el acceso de pre-pedido.'
        });
    }
};

/**
 * 11. Desvincular Dispositivo de una Delegación (Permitir revincular en un teléfono nuevo)
 * POST /api/logistica/b2b-onboarding/delegaciones/:id/desvincular-dispositivo
 */
exports.desvincularDispositivoDelegacion = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) {
            return res.status(400).json({ success: false, message: 'ID de delegación requerido.' });
        }

        if (esModoLaboratorioOSinCredencialesB2B()) {
            return res.json({
                success: true,
                simulado_laboratorio: true,
                message: '🧪 Modo Laboratorio: desvinculación simulada sin modificar Supabase Cloud.'
            });
        }

        const { error } = await supabaseAdmin
            .from('clientes_b2b_delegaciones')
            .update({
                dispositivo_vinculado_hash: null,
                dispositivo_vinculado_en: null,
                updated_at: new Date().toISOString()
            })
            .eq('id', id);

        if (error) throw error;

        res.json({
            success: true,
            message: 'Vínculo de dispositivo liberado. El operador podrá volver a validar su teléfono en su nuevo equipo.'
        });
    } catch (error) {
        console.error('❌ [B2B-DELEGACIONES] Error al desvincular dispositivo:', error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * 12. Revocar / Desactivar una Delegación de Pre-Pedido
 * DELETE /api/logistica/b2b-onboarding/delegaciones/:id
 */
exports.revocarDelegacionCliente = async (req, res) => {
    try {
        const { id } = req.params;
        if (!id) {
            return res.status(400).json({ success: false, message: 'ID de delegación requerido.' });
        }

        if (esModoLaboratorioOSinCredencialesB2B()) {
            return res.json({
                success: true,
                simulado_laboratorio: true,
                message: '🧪 Modo Laboratorio: revocación simulada sin modificar Supabase Cloud.'
            });
        }

        const { error } = await supabaseAdmin
            .from('clientes_b2b_delegaciones')
            .update({
                activo: false,
                updated_at: new Date().toISOString()
            })
            .eq('id', id);

        if (error) throw error;

        res.json({
            success: true,
            message: 'Enlace de operador revocado correctamente.'
        });
    } catch (error) {
        console.error('❌ [B2B-DELEGACIONES] Error al revocar delegación:', error.message);
        res.status(500).json({ success: false, message: error.message });
    }
};

/**
 * 13. Login Sin Clave por WhatsApp Multi-Contacto — Solicitud OTP + Magic Link
 * POST /api/b2b/auth-whatsapp/solicitar
 */
exports.solicitarAuthWhatsapp = async (req, res) => {
    try {
        const { identificador, contacto_id, contactoId, cliente_id, clienteId } = req.body || {};
        const resultado = await b2bWhatsappAuthService.solicitarAccesoWhatsapp({
            dbPool: pool,
            supabaseAdmin,
            identificador,
            contactoId: contacto_id || contactoId || '',
            clienteIdExplicito: cliente_id || clienteId || '',
            ipOrigen: req.ip || req.headers['x-forwarded-for'] || '',
            req
        });
        return res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        if (error.retryAfterSeconds) {
            res.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        const payloadErr = {
            success: false,
            message: error.message || 'No pudimos procesar la solicitud de acceso por WhatsApp.'
        };
        if (error.code) payloadErr.code = error.code;
        if (error.tipo_identificador) payloadErr.tipo_identificador = error.tipo_identificador;
        if (error.identificador_normalizado) payloadErr.identificador_normalizado = error.identificador_normalizado;
        if (error.prospecto_nombre) payloadErr.prospecto_nombre = error.prospecto_nombre;
        if (error.codigo_prospecto) payloadErr.codigo_prospecto = error.codigo_prospecto;
        return res.status(status).json(payloadErr);
    }
};

/**
 * 13a. Consulta Pública de CUIT para Pre-Alta Portal B2B (desacoplada de Pool Próximamente)
 * GET /api/b2b/lookup-cuit/:cuit
 */
exports.lookupCuitAltaB2B = async (req, res) => {
    try {
        const b2bSolicitudAltaService = require('../services/b2bSolicitudAltaService');
        const resultado = await b2bSolicitudAltaService.consultarCuitParaAltaB2B({
            dbPool: pool,
            cuit: req.params.cuit,
            ipOrigen: req.ip || req.headers['x-forwarded-for'] || ''
        });
        return res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        if (error.retryAfterSeconds) {
            res.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        return res.status(status).json({
            success: false,
            message: error.message || 'No pudimos consultar el CUIT en este momento.'
        });
    }
};

/**
 * 13a-bis. Geocodificación pública ligera para formulario opcional de mapa en Alta B2B
 * GET /api/b2b/geocodificar?q=...
 * GET /api/b2b/geocodificar-inverso?lat=...&lng=...
 */
const _geoAltaBuckets = new Map();
function verificarRateLimitGeoAlta(req, maxPorMin = 45) {
    const ip = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.ip || 'local').split(',')[0].trim();
    const ahora = Date.now();
    let b = _geoAltaBuckets.get(ip);
    if (!b || (ahora - b.ts) > 60000) {
        b = { ts: ahora, count: 0 };
        if (_geoAltaBuckets.size > 1000) _geoAltaBuckets.clear();
        _geoAltaBuckets.set(ip, b);
    }
    b.count += 1;
    return b.count <= maxPorMin;
}

exports.geocodificarAltaB2B = async (req, res) => {
    try {
        if (!verificarRateLimitGeoAlta(req, 45)) {
            return res.status(429).json({ ok: false, success: false, error: 'Demasiadas búsquedas seguidas. Esperá unos segundos.' });
        }
        const { geocodificarDireccionArgentina } = require('../services/geocoderArService');
        const q = String(req.query.q || '').trim();
        if (q.length < 3) {
            return res.status(400).json({ ok: false, success: false, error: 'Ingresá al menos 3 caracteres para buscar.' });
        }
        const data = await geocodificarDireccionArgentina(q);
        return res.json({ ok: true, success: true, ...data });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ ok: false, success: false, error: error.message || 'No se pudo buscar la dirección.' });
    }
};

exports.geocodificarInversoAltaB2B = async (req, res) => {
    try {
        if (!verificarRateLimitGeoAlta(req, 60)) {
            return res.status(429).json({ ok: false, success: false, error: 'Demasiadas consultas seguidas.' });
        }
        const { geocodificarInversoArgentina } = require('../services/geocoderArService');
        const data = await geocodificarInversoArgentina(req.query.lat, req.query.lng);
        return res.json({ ok: true, success: true, ...data });
    } catch (error) {
        return res.status(error.statusCode || 500).json({ ok: false, success: false, error: error.message || 'No se pudo obtener la dirección.' });
    }
};

/**
 * 13a-ter. Prefill público de formulario de Alta Rápida desde link personalizado (?alta=<token>)
 * GET /api/b2b/solicitud-alta-prefill/:token
 */
exports.obtenerPrefillAltaB2B = async (req, res) => {
    try {
        const b2bSolicitudAltaService = require('../services/b2bSolicitudAltaService');
        const resultado = await b2bSolicitudAltaService.obtenerPrefillAltaPorToken({
            dbPool: pool,
            token: req.params.token,
            ipOrigen: req.ip || req.headers['x-forwarded-for'] || ''
        });
        return res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        if (error.retryAfterSeconds) {
            res.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        return res.status(status).json({
            success: false,
            message: error.message || 'No pudimos cargar los datos del enlace.'
        });
    }
};

/**
 * 13b. Pre-Alta Pública de Comercio Nuevo desde portal.lamdaser.com (Opción 1)
 * POST /api/b2b/solicitud-alta-prospecto
 */
exports.recibirSolicitudAltaProspecto = async (req, res) => {
    try {
        const b2bSolicitudAltaService = require('../services/b2bSolicitudAltaService');
        const resultado = await b2bSolicitudAltaService.recibirSolicitudAltaProspecto({
            dbPool: pool,
            supabaseAdmin,
            payload: req.body || {},
            ipOrigen: req.ip || req.headers['x-forwarded-for'] || '',
            userAgent: req.headers['user-agent'] || ''
        });
        return res.status(resultado.ya_es_cliente ? 200 : 201).json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        if (error.retryAfterSeconds) {
            res.setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        return res.status(status).json({
            success: false,
            message: error.message || 'No pudimos registrar tu solicitud en este momento.'
        });
    }
};

/**
 * 14. Login Sin Clave por WhatsApp Multi-Contacto — Verificación OTP 4 dígitos
 * POST /api/b2b/auth-whatsapp/verificar
 */
exports.verificarAuthWhatsapp = async (req, res) => {
    try {
        const { cliente_id, clienteId, contacto_id, contactoId, identificador, codigo } = req.body || {};
        const resultado = await b2bWhatsappAuthService.verificarAccesoWhatsapp({
            dbPool: pool,
            supabaseAdmin,
            clienteId: cliente_id || clienteId || '',
            contactoId: contacto_id || contactoId || '',
            identificador: identificador || '',
            codigo,
            req
        });
        return res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        return res.status(status).json({
            success: false,
            message: error.message || 'No pudimos verificar el código de ingreso.'
        });
    }
};

/**
 * 15. Consulta segura de estado de token de invitación (?t=xxxxxx)
 * GET /api/b2b/invitacion-estado/:token
 */
exports.consultarEstadoInvitacion = async (req, res) => {
    try {
        const tokenParam = req.params.token || req.query.token || '';
        const resultado = await b2bWhatsappAuthService.consultarEstadoInvitacionSegura({
            dbPool: pool,
            supabaseAdmin,
            tokenRaw: tokenParam
        });
        res.setHeader('Cache-Control', 'no-store');
        return res.json(resultado);
    } catch (error) {
        return res.status(500).json({
            success: false,
            estado: 'INEXISTENTE',
            message: error.message || 'No pudimos consultar el estado de la invitación.'
        });
    }
};

/**
 * 16. Listar contactos autorizados enmascarados para el usuario logueado
 * GET /api/b2b/contactos-autorizados
 */
exports.listarContactosAutorizados = async (req, res) => {
    try {
        const resultado = await b2bWhatsappAuthService.listarContactosAutorizadosAutenticado({
            dbPool: pool,
            supabaseAdmin,
            req
        });
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || 'No se pudieron obtener los contactos autorizados.'
        });
    }
};

/**
 * 18. Recuperación de Clave Segura Server-Side — Paso 1 (Solicitar OTP 4 dígitos)
 * POST /api/b2b/recuperar-clave/solicitar
 */
exports.solicitarRecuperacionClave = async (req, res) => {
    try {
        const { identificador, canal, contacto_id, contactoId, cliente_id, clienteId } = req.body || {};
        const resultado = await b2bWhatsappAuthService.solicitarRecuperacionClave({
            dbPool: pool,
            identificador,
            canal: canal || 'whatsapp',
            contactoId: contacto_id || contactoId || '',
            clienteIdExplicito: cliente_id || clienteId || '',
            ipOrigen: req.ip || req.headers['x-forwarded-for'] || ''
        });
        return res.json(resultado);
    } catch (error) {
        const status = error.statusCode || 500;
        if (error.retryAfterSeconds) res.setHeader('Retry-After', String(error.retryAfterSeconds));
        const body = { success: false, message: error.message || 'No pudimos enviar el código de recuperación.' };
        if (error.code) body.code = error.code;
        if (error.prospecto_nombre) body.prospecto_nombre = error.prospecto_nombre;
        if (error.codigo_prospecto) body.codigo_prospecto = error.codigo_prospecto;
        return res.status(status).json(body);
    }
};

/**
 * 19. Recuperación de Clave Segura Server-Side — Paso 2 (Verificar OTP -> reset_token efímero)
 * POST /api/b2b/recuperar-clave/verificar
 */
exports.verificarOtpRecuperacionClave = async (req, res) => {
    try {
        const { cliente_id, clienteId, identificador, codigo } = req.body || {};
        const resultado = await b2bWhatsappAuthService.verificarOtpRecuperacionClave({
            dbPool: pool,
            clienteId: cliente_id || clienteId || '',
            identificador: identificador || '',
            codigo
        });
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || 'No pudimos verificar el código.'
        });
    }
};

/**
 * 20. Recuperación de Clave Segura Server-Side — Paso 3 (Consumir reset_token y cambiar clave)
 * POST /api/b2b/recuperar-clave/confirmar
 */
exports.confirmarNuevaClaveRecuperacion = async (req, res) => {
    try {
        const { reset_token, resetToken, password } = req.body || {};
        const resultado = await b2bWhatsappAuthService.confirmarNuevaClaveRecuperacion({
            dbPool: pool,
            supabaseAdmin,
            resetToken: reset_token || resetToken || '',
            password,
            req
        });
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || 'No pudimos actualizar la contraseña.'
        });
    }
};

/**
 * 17. Enviar acceso rápido por WhatsApp a otro contacto autorizado del mismo local
 * POST /api/b2b/enviar-acceso-contacto
 */
exports.enviarAccesoContactoAutorizado = async (req, res) => {
    try {
        const { contacto_id, contactoId } = req.body || {};
        const resultado = await b2bWhatsappAuthService.enviarAccesoAContactoAutorizado({
            dbPool: pool,
            supabaseAdmin,
            req,
            contactoId: contacto_id || contactoId || ''
        });
        return res.json(resultado);
    } catch (error) {
        return res.status(error.statusCode || 500).json({
            success: false,
            message: error.message || 'No se pudo enviar el acceso al contacto.'
        });
    }
};



