const HTML_PRIVACIDAD = `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Política de Privacidad | LAMDA — SERRANO MARTIN IGNACIO</title>
    <meta name="robots" content="index, follow">
    <link rel="canonical" href="https://lamdaser.com/privacidad">
    <style>
        :root { --ink:#222221; --steel:#5a5b5e; --plum:#82467E; --bg:#faf9f8; --card:#ffffff; --line:#e6e3e0; }
        body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; background:var(--bg); color:var(--ink); line-height:1.65; }
        header { background:var(--card); border-bottom:1px solid var(--line); padding:18px 24px; }
        header a { color:var(--plum); text-decoration:none; font-weight:600; font-size:14px; }
        main { max-width:820px; margin:28px auto; padding:28px 32px; background:var(--card); border:1px solid var(--line); border-radius:10px; box-sizing:border-box; }
        h1 { margin:0 0 6px; font-size:26px; color:var(--ink); }
        .sub { margin:0 0 24px; font-size:13px; color:var(--steel); }
        h2 { margin:24px 0 8px; font-size:18px; color:var(--plum); }
        ul { padding-left:20px; }
        li { margin-bottom:6px; }
        .box { background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:14px 16px; font-size:14px; }
        footer { max-width:820px; margin:0 auto 36px; padding:0 12px; font-size:12px; color:var(--steel); text-align:center; }
        @media (max-width:600px) { main { margin:14px; padding:20px; } }
    </style>
</head>
<body>
    <header>
        <a href="/">← Volver a LAMDA (lamdaser.com)</a>
    </header>
    <main>
        <h1>Política de Privacidad</h1>
        <p class="sub">Última actualización: 14 de diciembre de 2026 · Vigente para los portales y servicios de mensajería oficial de LAMDA.</p>

        <div class="box">
            <strong>Responsable del tratamiento / Titular legal:</strong> SERRANO MARTIN IGNACIO (nombre comercial: <strong>LAMDA</strong>)<br>
            <strong>CUIT:</strong> 23-24892174-9<br>
            <strong>Domicilio fiscal y comercial:</strong> 19 E 40 Y 41 406, La Plata (CP 1900), Provincia de Buenos Aires, Argentina<br>
            <strong>Sitio web:</strong> <a href="https://lamdaser.com/">https://lamdaser.com/</a><br>
            <strong>Correo de contacto:</strong> miserrano75@gmail.com · <strong>Teléfono / WhatsApp:</strong> +54 9 221 661-5746
        </div>

        <h2>1. Datos personales que recopilamos</h2>
        <p>En el marco de la operación de nuestras tiendas barriales, portal de nodos y plataforma comercial mayorista, únicamente solicitamos y tratamos los datos estrictamente necesarios para operar los pedidos y validar la identidad del usuario:</p>
        <ul>
            <li><strong>Datos identificatorios y de contacto:</strong> nombre completo, número de teléfono móvil (WhatsApp) y, de forma opcional, dirección de correo electrónico.</li>
            <li><strong>Datos de entrega (cuando el usuario solicita envío a domicilio):</strong> calle, altura, piso/departamento, referencias y coordenadas de ubicación confirmadas por el usuario en el mapa de entrega.</li>
            <li><strong>Datos de pedidos y facturación:</strong> detalle de productos solicitados, importes, método de pago seleccionado y comprobantes fiscales o de transferencia asociados.</li>
        </ul>

        <h2>2. Uso de WhatsApp Business Cloud API (Meta)</h2>
        <p>LAMDA utiliza la plataforma oficial <strong>WhatsApp Business Cloud API</strong> provista por Meta Platforms, Inc. exclusivamente para:</p>
        <ul>
            <li>Verificar la identidad y sesión del usuario mediante un flujo iniciado por el propio usuario (<em>Click-to-Verify</em>) o códigos de acceso solicitados expresamente.</li>
            <li>Confirmar el estado de pedidos, horarios de retiro o entrega, comprobantes y avisos operativos solicitados por el cliente.</li>
            <li>No enviamos publicidad masiva no solicitada ni compartimos números telefónicos con terceros ajenos a la operación logística del pedido.</li>
        </ul>

        <h2>3. Confidencialidad y no comercialización de datos</h2>
        <p>LAMDA <strong>no vende, alquila ni cede</strong> bases de datos personales a terceros con fines comerciales o publicitarios. El acceso a los datos queda restringido al personal operativo de LAMDA y, cuando corresponde para concretar el retiro o entrega barrial, al titular del nodo asignado elegido por el propio comprador.</p>

        <h2>4. Seguridad y conservación</h2>
        <p>Implementamos cifrado en tránsito (HTTPS/TLS), validación criptográfica de webhooks mediante HMAC-SHA256 y aislamiento por sesión autenticada. Conservamos los datos únicamente durante el tiempo necesario para cumplir obligaciones comerciales, fiscales y de soporte posventa.</p>

        <h2>5. Derechos ARCO y eliminación de datos (Ley 25.326 — Argentina)</h2>
        <p>Conforme a la Ley N° 25.326 de Protección de los Datos Personales de la República Argentina, todo titular puede ejercer gratuitamente sus derechos de acceso, rectificación, actualización o supresión de sus datos personales en cualquier momento. El procedimiento detallado para solicitar la baja y eliminación de datos se encuentra disponible en <a href="/eliminacion-datos">/eliminacion-datos</a>.</p>
    </main>
    <footer>
        Titular: <strong>SERRANO MARTIN IGNACIO</strong> · CUIT 23-24892174-9 · 19 E 40 Y 41 406, La Plata (1900), Buenos Aires, Argentina
    </footer>
</body>
</html>
`;

const HTML_ELIMINACION = `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Eliminación de Datos de Usuario | LAMDA — SERRANO MARTIN IGNACIO</title>
    <meta name="robots" content="index, follow">
    <link rel="canonical" href="https://lamdaser.com/eliminacion-datos">
    <style>
        :root { --ink:#222221; --steel:#5a5b5e; --plum:#82467E; --bg:#faf9f8; --card:#ffffff; --line:#e6e3e0; }
        body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; background:var(--bg); color:var(--ink); line-height:1.65; }
        header { background:var(--card); border-bottom:1px solid var(--line); padding:18px 24px; display:flex; gap:18px; flex-wrap:wrap; }
        header a { color:var(--plum); text-decoration:none; font-weight:600; font-size:14px; }
        main { max-width:820px; margin:28px auto; padding:28px 32px; background:var(--card); border:1px solid var(--line); border-radius:10px; box-sizing:border-box; }
        h1 { margin:0 0 6px; font-size:26px; color:var(--ink); }
        .sub { margin:0 0 24px; font-size:13px; color:var(--steel); }
        h2 { margin:24px 0 8px; font-size:18px; color:var(--plum); }
        ol, ul { padding-left:20px; }
        li { margin-bottom:8px; }
        .box { background:var(--bg); border:1px solid var(--line); border-radius:8px; padding:14px 16px; font-size:14px; }
        footer { max-width:820px; margin:0 auto 36px; padding:0 12px; font-size:12px; color:var(--steel); text-align:center; }
        @media (max-width:600px) { main { margin:14px; padding:20px; } }
    </style>
</head>
<body>
    <header>
        <a href="/">← Inicio (lamdaser.com)</a>
        <a href="/privacidad">Política de Privacidad</a>
    </header>
    <main>
        <h1>Instrucciones para la Eliminación de Datos de Usuario</h1>
        <p class="sub">Última actualización: 14 de diciembre de 2026 · Responsable: SERRANO MARTIN IGNACIO (LAMDA · CUIT 23-24892174-9)</p>

        <p>En cumplimiento de la Ley N° 25.326 de Protección de los Datos Personales (Argentina) y las políticas de plataforma de Meta / WhatsApp Business, cualquier usuario que haya interactuado con nuestras tiendas o servicios de mensajería puede solicitar la eliminación o anonimización de sus datos personales en cualquier momento.</p>

        <h2>Cómo solicitar la eliminación de tus datos</h2>
        <ol>
            <li>Enviá un correo electrónico a <strong>miserrano75@gmail.com</strong> con el asunto <code>Solicitud de eliminación de datos — LAMDA</code> (o un mensaje por WhatsApp al <strong>+54 9 221 661-5746</strong>).</li>
            <li>Indicá tu <strong>nombre completo</strong> y el <strong>número de teléfono móvil</strong> o correo electrónico con el que te registraste o autenticaste en el servicio.</li>
            <li>Verificaremos tu identidad para evitar bajas no autorizadas de terceros y procederemos a eliminar tus datos de contacto, domicilios guardados y tokens de sesión activos dentro de los <strong>5 días hábiles</strong> siguientes (en concordancia con los plazos de la Ley 25.326).</li>
        </ol>

        <h2>Alcance y excepciones legales</h2>
        <div class="box">
            <ul>
                <li>Se eliminan o anonimizan de forma irreversible tus sesiones activas, verificaciones de WhatsApp/OTP y libreta de direcciones.</li>
                <li>Únicamente podrán conservarse bloqueados los registros contables o comprobantes fiscales estrictamente exigidos por la normativa impositiva argentina vigente (ARCA / ex-AFIP) durante el plazo legal obligatorio, sin ningún uso comercial ni de contacto.</li>
            </ul>
        </div>
    </main>
    <footer>
        Titular: <strong>SERRANO MARTIN IGNACIO</strong> · CUIT 23-24892174-9 · 19 E 40 Y 41 406, La Plata (1900), Buenos Aires, Argentina
    </footer>
</body>
</html>
`;

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (p === '/mayorista' || p === '/mayorista/') {
      return Response.redirect(`${url.origin}/${url.search}`, 301);
    }
    if (p === '/q6l4hs6buyz1jjfrirf264udnv4ahr.html') {
      return new Response('q6l4hs6buyz1jjfrirf264udnv4ahr', {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-cache, no-store, must-revalidate'
        }
      });
    }
    if (p === '/privacidad' || p === '/privacidad/') {
      return new Response(HTML_PRIVACIDAD, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=300'
        }
      });
    }
    if (p === '/eliminacion-datos' || p === '/eliminacion-datos/') {
      return new Response(HTML_ELIMINACION, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=300'
        }
      });
    }
    return new Response('Not Found', { status: 404 });
  }
};
