/**
 * Genera un instructivo PDF puntual (1 página) para Matías sobre las
 * operaciones específicas de su Tienda / Nodo en LAMDA (sin explicar Manos Libres básico).
 *
 * Salida por defecto: C:\Users\Martin\Desktop\Instructivo_Matias_Nodos_Retiro_y_Reparto_LAMDA.pdf
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const PDFDocument = require('pdfkit');

function resolverRutaDesktop() {
  const candidatos = [
    path.join(os.homedir(), 'Desktop'),
    path.join(os.homedir(), 'Escritorio'),
    'C:\\Users\\Martin\\Desktop'
  ];
  for (const dir of candidatos) {
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(os.homedir(), 'Desktop');
}

function dibujarBloquePaso(doc, { numero, titulo, bullets, y, accent = '#b45309', bg = '#fffbeb', border = '#fcd34d' }) {
  const left = 42;
  const width = 511;
  const textX = left + 42;
  const textWidth = width - 58; // margen derecho cómodo de 16pt dentro de la tarjeta

  doc.font('Helvetica-Bold').fontSize(10.5);
  const titleH = doc.heightOfString(titulo, { width: textWidth });
  let bulletsH = 0;
  doc.font('Helvetica').fontSize(9);
  for (const b of bullets) {
    bulletsH += doc.heightOfString(`• ${b}`, { width: textWidth, lineGap: 2 }) + 6;
  }
  const boxH = Math.max(76, 14 + titleH + 7 + bulletsH + 10);

  doc.save();
  doc.fillColor(bg).roundedRect(left, y, width, boxH, 7).fill();
  doc.strokeColor(border).lineWidth(1).roundedRect(left, y, width, boxH, 7).stroke();
  doc.fillColor(accent).roundedRect(left, y, 5, boxH, 3).fill();

  doc.fillColor(accent).circle(left + 23, y + 21, 10.5).fill();
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#ffffff')
     .text(String(numero), left + 12.5, y + 16, { width: 21, align: 'center' });

  doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#0f172a')
     .text(titulo, textX, y + 14, { width: textWidth });

  let cy = y + 14 + titleH + 7;
  doc.font('Helvetica').fontSize(9).fillColor('#334155');
  for (const b of bullets) {
    doc.text(`• ${b}`, textX, cy, { width: textWidth, lineGap: 2 });
    cy += doc.heightOfString(`• ${b}`, { width: textWidth, lineGap: 2 }) + 6;
  }
  doc.restore();
  return y + boxH + 11;
}

async function generarInstructivoMatiasNodosPDF(rutaSalidaArg = null) {
  const desktopDir = resolverRutaDesktop();
  const outPath = rutaSalidaArg || path.join(desktopDir, 'Instructivo_Matias_Nodos_Retiro_y_Reparto_LAMDA.pdf');

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 34, bottom: 30, left: 42, right: 42 },
    info: {
      Title: 'Instructivo Operativo Matias — Pedidos de Tienda / Nodo (Paraiso)',
      Author: 'LAMDA'
    }
  });

  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  const logoPath = path.join(__dirname, '..', 'src', 'app-etiquetas', 'img', 'logo_LAMDA.png');
  if (fs.existsSync(logoPath)) {
    doc.image(logoPath, 42, 34, { height: 28 });
  } else {
    doc.font('Helvetica-Bold').fontSize(16).fillColor('#0f172a').text('LAMDA', 42, 38);
  }

  doc.font('Helvetica-Bold').fontSize(13.5).fillColor('#0f172a')
     .text('Guía Rápida · Pedidos de tu Tienda (Paraíso)', 140, 34, { width: 413, align: 'right' });
  doc.font('Helvetica').fontSize(8.5).fillColor('#475569')
     .text('Lo específico de tu Nodo en Manos Libres, Retiro del Galpón y Hoja de Ruta', 140, 52, { width: 413, align: 'right' });

  doc.strokeColor('#cbd5e1').lineWidth(0.8).moveTo(42, 72).lineTo(553, 72).stroke();

  let y = 84;

  y = dibujarBloquePaso(doc, {
    numero: 1,
    titulo: 'Cerrar un pedido de Paraíso en Manos Libres (sin ir a la PC)',
    accent: '#15803d',
    bg: '#f0fdf4',
    border: '#86efac',
    y,
    bullets: [
      'Pistoleá el código de barras de abajo de la Hoja Vecino (ej. 8234969-1) o el QR del pedido. Si el canasto tiene 1 solo pedido pendiente, también podés pistolear directo el QR Maestro de la Hoja Resumen.',
      'Al completar el 100% de las bolsas, la Zebra imprime automáticamente el par de etiquetas (bolsa del vecino + identificación de canasto) — no hace falta pistolear CMD-OFF para que imprima.',
      'Los pedidos de Paraíso pasan automáticamente a "Retira por Depósito" (no quedan en "Pedidos Listos" ni van al reparto de camionetas LAMDA).'
    ]
  });

  y = dibujarBloquePaso(doc, {
    numero: 2,
    titulo: 'Llevarse los canastos e Iniciar Hoja de Ruta en el celular',
    accent: '#1d4ed8',
    bg: '#eff6ff',
    border: '#93c5fd',
    y,
    bullets: [
      'Al tocar "Iniciar Ruta" (o "Continuar Reparto") en tu panel del celular, el sistema registra en un solo paso tu retiro del depósito (descuenta stock y cuenta corriente 1 sola vez) y pasa los pedidos en Producción a "En Reparto de Nodos".',
      'Si una parada muestra la alerta "Revisar ubicación", tocá "Ubicar dirección escrita" dentro del botón Pin antes de abrir Google Maps para corregir pines movidos al centro del barrio.'
    ]
  });

  y = dibujarBloquePaso(doc, {
    numero: 3,
    titulo: 'Pedidos "Fuera de zona a coordinar" (pago bloqueado hasta que aprobás)',
    accent: '#0369a1',
    bg: '#f0f9ff',
    border: '#7dd3fc',
    y,
    bullets: [
      'Si un cliente pide para fuera del polígono de Paraíso (ej. casco de La Plata), NO ve el alias ni puede transferir hasta que vos confirmes si se lo podés llevar.',
      'Te llega un mensaje prearmado a tu WhatsApp y un aviso azul en la portada de tu panel. Coordinás con el cliente, cargás $0 o el envío acordado y tocás "Aprobar envío" para habilitarle recién ahí el link de pago.'
    ]
  });

  y = dibujarBloquePaso(doc, {
    numero: 4,
    titulo: 'Cerrar siempre cada entrega con "Entregado" + Recordatorio en portada',
    accent: '#b45309',
    bg: '#fffbeb',
    border: '#fcd34d',
    y,
    bullets: [
      'Al entregar en mano, tocá "Marcar Entregado" en la Hoja de Ruta: cierra el circuito simultáneamente en tu tienda y en Producción LAMDA.',
      'Si algún pedido salió a repartir o quedó en hoja de ruta sin cierre, vas a ver una tarjeta fija en la portada ("Tenés N pedido(s) en reparto pendiente(s) de confirmar") con 3 botones de 1 toque: "Ya lo entregué", "Sigue en reparto / Reprogramar" o "No estaba".'
    ]
  });

  doc.font('Helvetica').fontSize(7.5).fillColor('#64748b')
     .text('LAMDA · Documento operativo para Gestión de Nodo Retiro en Depósito (Paraíso) · Mantener siempre cerradas las entregas del día.',
           42, 795, { width: 511, align: 'center' });

  doc.end();
  await new Promise((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('error', reject);
  });

  const st = fs.statSync(outPath);
  return { outPath, bytes: st.size };
}

if (require.main === module) {
  generarInstructivoMatiasNodosPDF()
    .then(res => {
      console.log(`✅ PDF generado: ${res.outPath} (${res.bytes} bytes)`);
      process.exit(0);
    })
    .catch(err => {
      console.error('❌ Error generando PDF:', err.message);
      process.exit(1);
    });
}

module.exports = { generarInstructivoMatiasNodosPDF };
