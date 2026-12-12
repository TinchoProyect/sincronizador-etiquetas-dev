'use strict';

require('dotenv').config();

const assert = require('assert');
const db = require('../src/produccion/config/database');
const { asegurarEsquemaEtapa13Nodos } = require('../src/produccion/migrations/asegurarEsquemaEtapa13Nodos');
const nodosService = require('../src/produccion/services/nodosBarrialesService');
const nodosAuthOtpService = require('../src/produccion/services/nodosAuthOtpService');
const libretaDomiciliosService = require('../src/produccion/services/nodosLibretaDomiciliosService');
const {
    CANALES_COMUNICACION_NODOS,
    debeInterceptarComunicacionSandbox
} = require('../src/produccion/utils/nodosSandboxPolicy');

async function limpiarFixtures(nodoId, tels = [], pedidoIds = [], vecinoIds = []) {
    await db.query(
        `DELETE FROM public.nodos_vecinos_cambios_telefono
         WHERE nodo_id = $1::int
           AND (telefono_anterior = ANY($2::text[]) OR telefono_nuevo = ANY($2::text[]) OR nombre_informado LIKE 'Test %Uno')`,
        [nodoId, tels]
    ).catch(() => {});
    await db.query(
        'DELETE FROM public.nodos_auth_otp WHERE nodo_id = $1::int AND telefono_normalizado = ANY($2::text[])',
        [nodoId, tels]
    ).catch(() => {});
    if (pedidoIds.length > 0) {
        await db.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE pedido_id = ANY($1::int[])', [pedidoIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_eventos_tracking WHERE pedido_id = ANY($1::int[])', [pedidoIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_items WHERE pedido_id = ANY($1::int[])', [pedidoIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE pedido_vecino_id = ANY($1::int[])', [pedidoIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE id = ANY($1::int[])', [pedidoIds]).catch(() => {});
    }
    const vecQ = await db.query(
        `SELECT id FROM public.nodos_vecinos
         WHERE nodo_id = $1::int
           AND (telefono_normalizado = ANY($2::text[]) OR id = ANY($3::int[]))`,
        [nodoId, tels, vecinoIds.length > 0 ? vecinoIds : [-1]]
    ).catch(() => ({ rows: [] }));
    const allVecIds = Array.from(new Set([...vecinoIds, ...vecQ.rows.map(r => Number(r.id))]));
    if (allVecIds.length > 0) {
        await db.query('DELETE FROM public.nodos_alias_vecinos_aprendidos WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_avisos_pago WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_movimientos_cc WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos_domicilios WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_pedidos_vecinos WHERE vecino_id = ANY($1::int[])', [allVecIds]).catch(() => {});
        await db.query('DELETE FROM public.nodos_vecinos WHERE id = ANY($1::int[])', [allVecIds]).catch(() => {});
    }
}

async function run() {
    const dbName = String(process.env.DB_NAME || '').trim().toLowerCase();
    if (dbName !== 'etiquetas_pruebas') {
        throw new Error(`Abortado: debe correr EXCLUSIVAMENTE sobre etiquetas_pruebas (actual: ${dbName}).`);
    }

    await asegurarEsquemaEtapa13Nodos(null, { log: false });

    const NODO_ID = 1;
    const NODO_SLUG = 'paraiso';
    const OFERTA_ID = 2; // MFSPx500
    const TEL_A = '2218880101';
    const TEL_B = '2218880102';
    const TEL_RATE = '2218880103';
    const TEL_FALLBACK = '2218880104';
    const TEL_COMPLICE = '2218880105';
    const TEL_MIG_NUEVO = '2218880106';
    const TEL_COL_PRI = '2218880107';
    const TEL_COL_DUP = '2218880108';
    const ALL_TELS = [
        TEL_A, TEL_B, TEL_RATE, TEL_FALLBACK, TEL_COMPLICE, TEL_MIG_NUEVO, TEL_COL_PRI, TEL_COL_DUP
    ];
    const TELS_IP = [];
    for (let i = 10; i <= 45; i++) {
        TELS_IP.push(`22188802${i}`);
    }
    const CLEAN_TELS = [...ALL_TELS, ...TELS_IP];

    const creadoPedIds = [];
    const creadoVecIds = [];
    const modoPruebaOrigRes = await db.query('SELECT COALESCE(modo_prueba, false) AS mp FROM public.nodos_maestro WHERE id = $1::int', [NODO_ID]);
    const modoPruebaOrig = Boolean(modoPruebaOrigRes.rows[0]?.mp);

    await limpiarFixtures(NODO_ID, CLEAN_TELS);
    await db.query("UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'FORZAR_DISPONIBLE' WHERE id = 2").catch(() => {});

    try {
        const portal = await nodosService.obtenerDatosPortalNodo(NODO_SLUG);
        const challenge = nodosAuthOtpService.emitirChallengeAuthTienda({
            nodoId: portal.nodo.id,
            slug: portal.nodo.slug
        });
        assert.ok(challenge && challenge.startsWith('v1.'), 'auth_challenge firmado requerido');

        // 1. Alta en 2 pasos (OTP primero -> requiere_nombre -> registro_token -> Mi Cuenta & Libreta)
        const solA = await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_A,
            auth_challenge: challenge,
            visitor_id: 'vis_f2_a'
        }, { ip_origen: '10.10.2.1' });
        assert.strictEqual(solA.ok, true);
        assert.strictEqual(solA.simulated_lab, true);
        assert.ok(/^\d{6}$/.test(solA.debug_otp_laboratorio));
        assert.strictEqual(/LAMDA/i.test(solA.mensaje_preview), false, 'OTP debe ser 100% Marca Blanca (0 menciones LAMDA)');

        const otpDbA = await db.query(
            'SELECT codigo_hash, usado_at FROM public.nodos_auth_otp WHERE nodo_id = $1::int AND telefono_normalizado = $2 ORDER BY id DESC LIMIT 1',
            [NODO_ID, TEL_A]
        );
        assert.notStrictEqual(otpDbA.rows[0].codigo_hash, solA.debug_otp_laboratorio, 'No guardar OTP en texto plano');

        const verA1 = await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_A,
            codigo: solA.debug_otp_laboratorio
        });
        assert.strictEqual(verA1.es_nuevo, true);
        assert.strictEqual(verA1.requiere_nombre, true);
        assert.ok(verA1.registro_token);

        const verA2 = await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, {
            registro_token: verA1.registro_token,
            nombre_completo: 'Test Alfa Uno'
        });
        assert.strictEqual(verA2.ok, true);
        assert.strictEqual(verA2.requiere_nombre, false);
        assert.ok(verA2.portal_token && verA2.portal_token.length >= 16);
        creadoVecIds.push(Number(verA2.vecino.id));

        const portalMcA = await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(NODO_SLUG, verA2.portal_token);
        assert.strictEqual(portalMcA.vecino.telefono_normalizado, TEL_A);
        assert.strictEqual(portalMcA.vecino.telefono_verificado, true);
        console.log('✅ 1. Login 2 pasos OTP + mensaje 100% Marca Blanca + Mi Cuenta verificados.');

        // 2. Cierre del hueco de suplantación en crearPedidoVecinoTienda + sesión 90 días
        let bloqSinToken = false;
        try {
            await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
                vecino_nombre: 'Impostor Alfa',
                vecino_telefono: TEL_A,
                modalidad_entrega: 'ENVIO_BARRIAL',
                domicilio_calle: 'Calle 10',
                domicilio_altura: '123',
                items: [{ oferta_id: OFERTA_ID, cantidad: 1 }],
                _otp_test_opts: { simularWaOfflineSegundos: 120 }
            });
        } catch (e) {
            bloqSinToken = e.statusCode === 401 && e.code === 'OTP_REQUERIDO_CUENTA_EXISTENTE';
        }
        assert.strictEqual(bloqSinToken, true, 'Cuenta existente sin portal_token debe bloquearse incluso con WA offline');

        // Expirar sesión 91 días y validar rechazo
        await db.query(
            `UPDATE public.nodos_vecinos
             SET ultimo_acceso_at = NOW() - INTERVAL '91 days',
                 portal_token_emitido_at = NOW() - INTERVAL '91 days'
             WHERE id = $1::int`,
            [verA2.vecino.id]
        );
        let bloqExpirada = false;
        try {
            await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(NODO_SLUG, verA2.portal_token);
        } catch (e) {
            bloqExpirada = e.statusCode === 401 && e.code === 'SESION_EXPIRADA_OTP_REQUERIDO';
        }
        assert.strictEqual(bloqExpirada, true, 'Sesión > 90 días debe expirar con SESION_EXPIRADA_OTP_REQUERIDO');

        // Re-login por OTP renueva vigencia y permite compra en checkout
        await db.query(
            "UPDATE public.nodos_auth_otp SET created_at = NOW() - INTERVAL '2 minutes' WHERE nodo_id = $1::int AND telefono_normalizado = $2",
            [NODO_ID, TEL_A]
        );
        const solARe = await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_A,
            auth_challenge: challenge,
            visitor_id: 'vis_f2_a'
        }, { ip_origen: '10.10.2.2' });
        const verARe = await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_A,
            codigo: solARe.debug_otp_laboratorio
        });
        assert.strictEqual(verARe.es_nuevo, false);
        assert.ok(verARe.portal_token);

        const pedA = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Test Alfa Uno',
            vecino_telefono: TEL_A,
            portal_token: verARe.portal_token,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 50',
            domicilio_altura: '810',
            items: [{ oferta_id: OFERTA_ID, cantidad: 1 }]
        });
        creadoPedIds.push(Number(pedA.pedido.id));
        assert.ok(pedA.pedido.codigo_pedido);
        console.log('✅ 2. Cierre de suplantación en Checkout + caducidad deslizante 90 días verificados.');

        // 3. Anti-abuso & Rate Limits (challenge, cooldown, max 5 intentos, cuotas tel/IP, tope MODO_PRUEBA)
        let rechChall = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TEL_RATE,
                auth_challenge: 'v1.bad.sig'
            }, { ip_origen: '10.10.3.1' });
        } catch (e) {
            rechChall = e.statusCode === 403 && e.code === 'CHALLENGE_INVALIDO';
        }
        assert.strictEqual(rechChall, true, 'Challenge inválido debe dar 403 CHALLENGE_INVALIDO');

        const solR1 = await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_RATE,
            auth_challenge: challenge,
            visitor_id: 'vis_rate_1'
        }, { ip_origen: '10.10.3.1' });
        assert.strictEqual(solR1.ok, true);

        let rechCooldown = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TEL_RATE,
                auth_challenge: challenge,
                visitor_id: 'vis_rate_1'
            }, { ip_origen: '10.10.3.2' });
        } catch (e) {
            rechCooldown = e.statusCode === 429 && e.code === 'OTP_COOLDOWN' && e.retry_after_sec >= 1;
        }
        assert.strictEqual(rechCooldown, true, 'Cooldown 60s debe dar 429 OTP_COOLDOWN');

        // 5 intentos fallidos bloquean el código
        const codigoBad = solR1.debug_otp_laboratorio === '000000' ? '999999' : '000000';
        for (let att = 1; att <= 4; att++) {
            let caught = null;
            try {
                await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_RATE, codigo: codigoBad });
            } catch (e) {
                caught = e;
            }
            assert.strictEqual(caught?.statusCode, 401);
            assert.strictEqual(caught?.code, 'OTP_INCORRECTO');
            assert.strictEqual(caught?.intentos_restantes, 5 - att);
        }
        let locked5 = false;
        try {
            await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_RATE, codigo: codigoBad });
        } catch (e) {
            locked5 = e.statusCode === 429 && e.code === 'OTP_MAX_INTENTOS';
        }
        assert.strictEqual(locked5, true, '5to intento fallido debe bloquear con 429 OTP_MAX_INTENTOS');

        // Cuota 3/hora por teléfono (moviendo el último OTP a -2m para pasar el cooldown de 60s)
        await db.query(
            `UPDATE public.nodos_auth_otp
             SET created_at = NOW() - INTERVAL '2 minutes'
             WHERE nodo_id = $1::int AND telefono_normalizado = $2`,
            [NODO_ID, TEL_RATE]
        );
        await db.query(
            `INSERT INTO public.nodos_auth_otp (nodo_id, telefono_normalizado, codigo_hash, expira_at, ip_origen, created_at)
             VALUES
               ($1::int, $2, 'h2', NOW() + INTERVAL '5m', '10.10.3.9', NOW() - INTERVAL '10m'),
               ($1::int, $2, 'h3', NOW() + INTERVAL '5m', '10.10.3.9', NOW() - INTERVAL '20m')`,
            [NODO_ID, TEL_RATE]
        );
        let rech3h = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TEL_RATE,
                auth_challenge: challenge,
                visitor_id: 'vis_rate_other'
            }, { ip_origen: '10.10.3.3' });
        } catch (e) {
            rech3h = e.statusCode === 429 && e.code === 'OTP_RATE_LIMIT_TELEFONO_HORA';
        }
        assert.strictEqual(rech3h, true, 'Cuota 3/hora por teléfono debe dar 429');

        // Cuota 5/15m por IP
        for (let k = 0; k < 5; k++) {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TELS_IP[k],
                auth_challenge: challenge,
                visitor_id: `vis_ip_a_${k}`
            }, { ip_origen: '10.99.99.99' });
        }
        let rechIp15 = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TELS_IP[6],
                auth_challenge: challenge,
                visitor_id: 'vis_ip_a_6'
            }, { ip_origen: '10.99.99.99' });
        } catch (e) {
            rechIp15 = e.statusCode === 429 && e.code === 'OTP_RATE_LIMIT_IP_15M';
        }
        assert.strictEqual(rechIp15, true, 'Cuota 5/15m por IP debe dar 429');
        console.log('✅ 3. Anti-abuso completo (challenge, cooldown, max intentos, cuotas tel e IP) verificado.');

        // 4. Fallback controlado en cliente nuevo cuando WA está offline > 60 s
        let bloqOffCorto = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TEL_FALLBACK,
                auth_challenge: challenge
            }, { ip_origen: '10.10.4.1', opcionesTest: { simularWaOfflineSegundos: 20 } });
        } catch (e) {
            bloqOffCorto = e.statusCode === 503 && e.code === 'WA_TEMPORALMENTE_NO_DISPONIBLE';
        }
        assert.strictEqual(bloqOffCorto, true, 'WA offline <= 60s debe esperar 503 sin activar fallback');

        const fbRes = await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_FALLBACK,
            auth_challenge: challenge
        }, { ip_origen: '10.10.4.2', opcionesTest: { simularWaOfflineSegundos: 95 } });
        assert.strictEqual(fbRes.fallback_alta_permitido, true);

        const pedFb = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Test Fallback Uno',
            vecino_telefono: TEL_FALLBACK,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 51',
            domicilio_altura: '900',
            items: [{ oferta_id: OFERTA_ID, cantidad: 1 }],
            _otp_test_opts: { simularWaOfflineSegundos: 95 }
        });
        assert.strictEqual(pedFb.fallback_wa_offline, true);
        creadoPedIds.push(Number(pedFb.pedido.id));
        const vecFbRow = await db.query('SELECT pendiente_verificacion_otp, auth_provider FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = $2', [NODO_ID, TEL_FALLBACK]);
        assert.strictEqual(vecFbRow.rows[0].pendiente_verificacion_otp, true);
        assert.strictEqual(vecFbRow.rows[0].auth_provider, 'FALLBACK_WA_OFFLINE');
        console.log('✅ 4. Fallback controlado WA offline > 60s verificado.');

        // 5. Convivencia en MODO_PRUEBA (AUTH_OTP + prefijo sandbox + tope 30/día + reset conserva amigo cómplice)
        await nodosService.cambiarModoPruebaNodo(NODO_ID, { activar: true, actor: 'Verifier Fase 2' });
        assert.strictEqual(
            debeInterceptarComunicacionSandbox({ esSimulacion: true, modoPruebaNodo: true, canal: CANALES_COMUNICACION_NODOS.AUTH_OTP }),
            false
        );

        const solComp = await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_COMPLICE,
            auth_challenge: challenge,
            visitor_id: 'vis_complice'
        }, { ip_origen: '10.10.5.1' });
        assert.ok(solComp.mensaje_preview.startsWith('🧪 *[Modo Prueba ·'), 'OTP sandbox debe llevar prefijo claro');
        const verComp = await nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, {
            telefono: TEL_COMPLICE,
            codigo: solComp.debug_otp_laboratorio,
            nombre_completo: 'Amigo Complice Uno'
        });
        const compliceId = Number(verComp.vecino.id);
        creadoVecIds.push(compliceId);

        const pedComp = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Amigo Complice Uno',
            vecino_telefono: TEL_COMPLICE,
            portal_token: verComp.portal_token,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 52',
            domicilio_altura: '400',
            items: [{ oferta_id: OFERTA_ID, cantidad: 1 }]
        });
        assert.ok(String(pedComp.pedido.codigo_pedido).startsWith('SIM-NB-'));

        // Probar tope diario MODO_PRUEBA = 30
        await db.query(
            `INSERT INTO public.nodos_auth_otp (nodo_id, telefono_normalizado, codigo_hash, expira_at, ip_origen, es_simulacion, created_at)
             SELECT $1::int, '22188899' || LPAD(gs::text, 2, '0'), 'hs', NOW() + INTERVAL '5m', '10.10.5.99', true, NOW() - INTERVAL '2m'
             FROM generate_series(1, 30) AS gs`,
            [NODO_ID]
        );
        let rechTopeMp = false;
        try {
            await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, {
                telefono: TEL_B,
                auth_challenge: challenge
            }, { ip_origen: '10.10.5.2' });
        } catch (e) {
            rechTopeMp = e.statusCode === 429 && e.code === 'OTP_LIMITE_DIARIO_MODO_PRUEBA';
        }
        assert.strictEqual(rechTopeMp, true, 'Tope diario MODO_PRUEBA 30/d debe dar 429');

        const purgaComp = await nodosService.cambiarModoPruebaNodo(NODO_ID, {
            activar: false,
            confirmar_purga: true,
            conservar_vecinos_verificados: true,
            actor: 'Verifier Fase 2'
        });
        assert.ok(purgaComp.resumen_purga.codigos_otp_purgados >= 31, 'Debe purgar nodos_auth_otp simulados');
        assert.ok(purgaComp.resumen_purga.vecinos_verificados_conservados >= 1);
        const compPost = await db.query('SELECT es_simulacion, saldo_actual, portal_token FROM public.nodos_vecinos WHERE id = $1::int', [compliceId]);
        assert.strictEqual(compPost.rows[0].es_simulacion, false);
        assert.strictEqual(Number(compPost.rows[0].saldo_actual), 0);
        const mcComp = await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(NODO_SLUG, compPost.rows[0].portal_token);
        assert.strictEqual(mcComp.vecino.nombre_completo, 'Amigo Complice Uno');
        console.log('✅ 5. MODO_PRUEBA + AUTH_OTP + tope 30/d + reset conservando amigo cómplice verificados.');

        // 6. Solicitud pública de cambio de teléfono (anti-enumeración) + Migración simple (revoca token viejo)
        const solCamEx = await nodosAuthOtpService.solicitarCambioTelefonoTienda(NODO_SLUG, {
            telefono_anterior: TEL_COMPLICE,
            telefono_nuevo: TEL_MIG_NUEVO,
            nombre_informado: 'Test Amigo Uno',
            motivo: 'Cambié celular'
        }, { ip_origen: '10.10.6.1' });
        const solCamInex = await nodosAuthOtpService.solicitarCambioTelefonoTienda(NODO_SLUG, {
            telefono_anterior: '2218880999',
            telefono_nuevo: TEL_MIG_NUEVO,
            nombre_informado: 'Test Inex Uno',
            motivo: 'No existe'
        }, { ip_origen: '10.10.6.1' });
        assert.strictEqual(solCamEx.mensaje, solCamInex.mensaje, 'Anti-enumeración: misma respuesta si la cuenta existe o no');

        let bloqPatchTel = false;
        try {
            await nodosService.actualizarDatosAdminClienteFinalNodo(verA2.vecino.id, {
                nombre_completo: 'Test Alfa Uno',
                telefono_whatsapp: TEL_MIG_NUEVO
            });
        } catch (e) {
            bloqPatchTel = e.code === 'USAR_MIGRAR_TELEFONO';
        }
        assert.strictEqual(bloqPatchTel, true, 'PATCH directo no debe permitir cambiar WhatsApp sin migrar');

        const tokenViejoAlfa = verARe.portal_token;
        const solListRes = await nodosService.listarSolicitudesCambioTelefonoNodos({ estado: 'PENDIENTE', nodo_id: NODO_ID });
        const solPropia = solListRes.rows.find(r => r.telefono_anterior === TEL_COMPLICE);
        assert.ok(solPropia, 'Solicitud pendiente debe listarse para administración');

        const migRes = await nodosService.migrarOFusionarTelefonoClienteFinalNodo(verA2.vecino.id, {
            telefono_nuevo: TEL_MIG_NUEVO,
            modo: 'MIGRAR',
            motivo: 'Migración E2E',
            actor: 'Admin Verifier'
        });
        assert.strictEqual(migRes.ok, true);
        assert.strictEqual(migRes.modo, 'MIGRAR');
        assert.strictEqual(migRes.telefono_nuevo, TEL_MIG_NUEVO);
        assert.notStrictEqual(migRes.cliente.portal_token, tokenViejoAlfa, 'portal_token debe rotarse tras migración');

        let rechazoTokenViejo = false;
        try {
            await nodosService.obtenerPortalCuentaVecinoMarcaBlanca(NODO_SLUG, tokenViejoAlfa);
        } catch (e) {
            rechazoTokenViejo = e.statusCode === 404;
        }
        assert.strictEqual(rechazoTokenViejo, true, 'Token viejo debe quedar inmediatamente invalidado');
        await libretaDomiciliosService.listarLibretaVecinoPorPortalToken(NODO_SLUG, migRes.cliente.portal_token);
        const pedATelPost = await db.query('SELECT vecino_telefono FROM public.nodos_pedidos_vecinos WHERE id = $1::int', [pedA.pedido.id]);
        assert.strictEqual(pedATelPost.rows[0].vecino_telefono, TEL_MIG_NUEVO);
        console.log('✅ 6. Solicitud anti-enumeración + migración simple con rotación de token verificadas.');

        // 7. Fusión transaccional en colisión `23505` (mismo nodo, domicilios default mismo ámbito, pedidos, CC, avisos, alias)
        await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_COL_PRI, auth_challenge: challenge }, { ip_origen: '10.10.7.1' })
            .then(s => nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_COL_PRI, codigo: s.debug_otp_laboratorio, nombre_completo: 'Test Principal Uno' }));
        await nodosAuthOtpService.solicitarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_COL_DUP, auth_challenge: challenge }, { ip_origen: '10.10.7.2' })
            .then(s => nodosAuthOtpService.verificarCodigoOtpTienda(NODO_SLUG, { telefono: TEL_COL_DUP, codigo: s.debug_otp_laboratorio, nombre_completo: 'Test Duplicada Uno' }));

        const priRow = (await db.query('SELECT id, portal_token FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = $2', [NODO_ID, TEL_COL_PRI])).rows[0];
        const dupRow = (await db.query('SELECT id, portal_token FROM public.nodos_vecinos WHERE nodo_id = $1::int AND telefono_normalizado = $2', [NODO_ID, TEL_COL_DUP])).rows[0];
        creadoVecIds.push(Number(priRow.id), Number(dupRow.id));

        const p1 = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Test Principal Uno',
            vecino_telefono: TEL_COL_PRI,
            portal_token: priRow.portal_token,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 11',
            domicilio_altura: '100',
            items: [{ oferta_id: OFERTA_ID, cantidad: 1 }]
        });
        const p2 = await nodosService.crearPedidoVecinoTienda(NODO_SLUG, {
            vecino_nombre: 'Test Duplicada Uno',
            vecino_telefono: TEL_COL_DUP,
            portal_token: dupRow.portal_token,
            modalidad_entrega: 'ENVIO_BARRIAL',
            domicilio_calle: 'Calle 12',
            domicilio_altura: '200',
            items: [{ oferta_id: OFERTA_ID, cantidad: 2 }]
        });
        creadoPedIds.push(Number(p1.pedido.id), Number(p2.pedido.id));

        await db.query(
            `INSERT INTO public.nodos_pedidos_avisos_pago (pedido_id, nodo_id, vecino_id, monto_informado, titular_emisor)
             VALUES ($1::int, $2::int, $3::int, $4, 'Test Emisor Dup')`,
            [p2.pedido.id, NODO_ID, dupRow.id, p2.pedido.total_vecino]
        );
        await db.query(
            `INSERT INTO public.nodos_alias_vecinos_aprendidos (nodo_id, titular_normalizado, vecino_id, vecino_nombre)
             VALUES ($1::int, 'test_emisor_dup_f2', $2::int, 'Test Duplicada Uno')
             ON CONFLICT (nodo_id, titular_normalizado) DO UPDATE SET vecino_id = EXCLUDED.vecino_id`,
            [NODO_ID, dupRow.id]
        );

        let colision409 = null;
        try {
            await nodosService.migrarOFusionarTelefonoClienteFinalNodo(priRow.id, {
                telefono_nuevo: TEL_COL_DUP,
                modo: 'MIGRAR',
                actor: 'Admin Verifier'
            });
        } catch (e) {
            colision409 = e;
        }
        assert.strictEqual(colision409?.statusCode, 409);
        assert.strictEqual(colision409?.code, 'COLISION_TELEFONO_VECINO');
        assert.strictEqual(colision409?.colision?.vecino_id, Number(dupRow.id));

        const esperadoSaldoTotal = Number((Number(p1.pedido.total_vecino) + Number(p2.pedido.total_vecino)).toFixed(2));
        const fusRes = await nodosService.migrarOFusionarTelefonoClienteFinalNodo(priRow.id, {
            telefono_nuevo: TEL_COL_DUP,
            modo: 'FUSIONAR',
            actor: 'Admin Verifier'
        });
        assert.strictEqual(fusRes.ok, true);
        assert.strictEqual(fusRes.modo, 'FUSIONAR');
        assert.strictEqual(fusRes.vecino_absorbido_id, Number(dupRow.id));
        assert.strictEqual(Number(fusRes.cliente.saldo_actual), esperadoSaldoTotal, 'Saldo recalculado tras fusión debe sumar ambos pedidos');

        const domsFusRes = await db.query('SELECT es_predeterminado FROM public.nodos_vecinos_domicilios WHERE vecino_id = $1::int AND activo = true', [priRow.id]);
        assert.strictEqual(domsFusRes.rowCount, 2, 'Deben conservarse los 2 domicilios');
        assert.strictEqual(domsFusRes.rows.filter(r => r.es_predeterminado).length, 1, 'Solo 1 domicilio predeterminado tras fusión');

        const dupPost = await db.query('SELECT activo, portal_token, saldo_actual FROM public.nodos_vecinos WHERE id = $1::int', [dupRow.id]);
        assert.strictEqual(dupPost.rows[0].activo, false);
        assert.strictEqual(dupPost.rows[0].portal_token, null);
        assert.strictEqual(Number(dupPost.rows[0].saldo_actual), 0);
        console.log('✅ 7. Fusión transaccional completa ante colisión 23505 verificada sin pérdida de datos.');
    } finally {
        await db.query(
            `UPDATE public.nodos_maestro SET modo_prueba = $2 WHERE id = $1::int`,
            [NODO_ID, modoPruebaOrig]
        ).catch(() => {});
        await limpiarFixtures(NODO_ID, CLEAN_TELS, creadoPedIds, creadoVecIds);
        await db.query("UPDATE public.nodos_articulos_catalogo SET disponibilidad_stock_modo = 'AUTO' WHERE id = 2").catch(() => {});
        await db.end().catch(() => {});
    }
}

run()
    .then(() => {
        console.log('🎉 SUITE E2E FASE 2 OTP & MIGRACIÓN COMPLETADA CON ÉXITO.');
        process.exit(0);
    })
    .catch((err) => {
        console.error('❌ FALLÓ SUITE E2E FASE 2 OTP:', err);
        process.exit(1);
    });
