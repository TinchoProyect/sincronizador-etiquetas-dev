const express = require('express');
const router = express.Router();
const onboardingController = require('../controllers/b2bOnboardingController');

// Enviar invitación de onboarding por WhatsApp
router.post('/invitar', onboardingController.invitarCliente);

// Validar token de invitación (cuando el cliente entra con el enlace)
router.get('/validar-token', onboardingController.validarToken);

// Registrar correo y contraseña para crear la cuenta
router.post('/completar-onboarding', onboardingController.completarOnboarding);

// Solicitar código OTP por WhatsApp (autoservicio)
router.post('/otp/solicitar', onboardingController.solicitarOtp);

// Verificar el código OTP e iniciar el onboarding
router.post('/otp/verificar', onboardingController.verificarOtp);

// Acceso maestro espejo (bypass de login para administrador)
router.get('/acceso-maestro/:clienteId', onboardingController.accesoMaestro);

// Cambiar contraseña en Supabase Cloud
router.post('/cambiar-password', onboardingController.cambiarPassword);

// Generar enlace y QR de vinculación rápida de dispositivo (PWA / Web)
router.post('/generar-vinculo-dispositivo', onboardingController.generarVinculoDispositivo);

// Login sin contraseña por WhatsApp multi-contacto + consulta segura de invitación (?t=)
router.post('/auth-whatsapp/solicitar', onboardingController.solicitarAuthWhatsapp);
router.post('/auth-whatsapp/verificar', onboardingController.verificarAuthWhatsapp);
router.get('/invitacion-estado/:token', onboardingController.consultarEstadoInvitacion);
router.get('/contactos-autorizados', onboardingController.listarContactosAutorizados);
router.post('/enviar-acceso-contacto', onboardingController.enviarAccesoContactoAutorizado);

// Recuperación segura de contraseña server-side (OTP scrypt + reset_token único)
router.post('/recuperar-clave/solicitar', onboardingController.solicitarRecuperacionClave);
router.post('/recuperar-clave/verificar', onboardingController.verificarOtpRecuperacionClave);
router.post('/recuperar-clave/confirmar', onboardingController.confirmarNuevaClaveRecuperacion);

// Gestión de Operadores / Colaboradores de Pre-Armado de Pedidos B2B
router.get('/delegaciones/:clienteId', onboardingController.listarDelegacionesCliente);
router.post('/habilitar-colaborador', onboardingController.habilitarColaboradorPrepedido);
router.post('/delegaciones/:id/desvincular-dispositivo', onboardingController.desvincularDispositivoDelegacion);
router.delete('/delegaciones/:id', onboardingController.revocarDelegacionCliente);

module.exports = router;
