import QRCode from 'qrcode';

function escHtml(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function abrirRotuloRetiroImprimible({
  id,
  clienteNombre = '',
  producto = '',
  articuloSugerido = null,
  bultos = 1,
  tipoBulto = 'Bolsa',
  kilos = 0,
  codigoArticulo = '',
  numeroLote = '',
  sinDatosEtiqueta = false,
  motivoSinEtiqueta = '',
  motivo = '',
  responsableNombre = '',
  responsableCargo = '',
  responsableCelular = '',
  qrUrl = ''
}) {
  let qrDataUrl = '';
  if (qrUrl) {
    try {
      qrDataUrl = await QRCode.toDataURL(qrUrl, { margin: 1, width: 160 });
    } catch (_) {}
  }

  const unitLower = String(tipoBulto || 'Bolsa');
  const unitTxt = Number(bultos) === 1
    ? unitLower
    : (unitLower.endsWith('s') ? unitLower : `${unitLower}s`);

  const artLoteTxt = (!sinDatosEtiqueta && codigoArticulo && numeroLote)
    ? `Art. ${codigoArticulo}  |  Lote: ${numeroLote}`
    : ([
      codigoArticulo ? `Art. ${codigoArticulo}` : null,
      numeroLote ? `Lote ${numeroLote}` : null
    ].filter(Boolean).join(' · ') + (sinDatosEtiqueta ? ` (Sin etiqueta completa: ${motivoSinEtiqueta || 'No especificado'})` : '')).trim() || 'Sin especificar';

  const sugTxt = articuloSugerido?.articulo_numero
    ? ` (Ref. [${articuloSugerido.articulo_numero}] ${articuloSugerido.descripcion || ''})`
    : '';

  const respFull = [
    responsableNombre || 'No especificado',
    responsableCargo ? `(${responsableCargo})` : '',
    responsableCelular ? `Tel: ${responsableCelular}` : ''
  ].filter(Boolean).join(' · ');

  const fechaStr = new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
  const win = window.open('', '_blank', 'width=860,height=960');
  if (!win) {
    throw new Error('Tu navegador bloqueó la ventana de impresión. Permití ventanas emergentes para imprimir el rótulo.');
  }

  win.document.open();
  win.document.write(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>Rótulo Retiro #RT-${escHtml(id)}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #0f172a; background: #fff; }
    .wrap { max-width: 740px; margin: 12px auto; border: 3px dashed #c2410c; border-radius: 14px; padding: 20px; }
    .banner { background: #c2410c; color: #fff; text-align: center; padding: 14px; border-radius: 10px; font-size: 22px; font-weight: 900; letter-spacing: 0.03em; }
    .top { display: flex; justify-content: space-between; align-items: center; gap: 16px; margin: 16px 0; padding-bottom: 14px; border-bottom: 2px solid #cbd5e1; }
    .id { font-size: 34px; font-weight: 900; margin: 4px 0; }
    .qty-box { background: #fff7ed; border: 2px solid #fdba74; border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
    .qty-lbl { font-size: 11px; font-weight: 800; color: #9a3412; text-transform: uppercase; }
    .qty-val { font-size: 28px; font-weight: 900; margin-top: 4px; }
    .row { border-bottom: 1px solid #e2e8f0; padding: 10px 0; }
    .k { font-size: 11px; font-weight: 800; color: #64748b; text-transform: uppercase; margin-bottom: 3px; }
    .v { font-size: 16px; font-weight: 700; }
    .prep { margin-top: 16px; background: #fef3c7; border: 2px solid #f59e0b; border-radius: 10px; padding: 12px 14px; font-size: 13px; color: #78350f; line-height: 1.45; }
    .no-print { margin: 14px auto; max-width: 740px; display: flex; gap: 10px; justify-content: flex-end; }
    .btn { padding: 10px 18px; border-radius: 8px; border: none; font-weight: 800; cursor: pointer; font-size: 14px; }
    .btn-print { background: #c2410c; color: #fff; }
    @media print { .no-print { display: none; } body { margin: 0; } }
  </style>
</head>
<body>
  <div class="no-print">
    <button class="btn btn-print" onclick="window.print()">🖨️ Imprimir / Guardar PDF</button>
  </div>
  <div class="wrap">
    <div class="banner">MERCADERÍA PARA RETIRO — NO VENDER</div>
    <div class="top">
      <div>
        <div style="font-weight:800; color:#64748b; font-size:13px;">LAMDA LOGÍSTICA</div>
        <div class="id">#RT-${escHtml(id)}</div>
        <div style="font-size:12px; color:#475569;">Emitido: ${escHtml(fechaStr)}</div>
      </div>
      ${qrDataUrl ? `<div style="text-align:center; border:1px solid #cbd5e1; border-radius:8px; padding:6px;"><img src="${qrDataUrl}" style="width:110px; height:110px; display:block;" /><div style="font-size:10px; font-weight:700; color:#475569; margin-top:2px;">QR de seguimiento</div></div>` : ''}
    </div>

    <div class="qty-box">
      <div class="qty-lbl">Cantidad física a retirar</div>
      <div class="qty-val">${escHtml(bultos)} ${escHtml(unitTxt)} &nbsp;•&nbsp; ${escHtml(kilos)} kg totales</div>
    </div>

    <div class="row"><div class="k">Cliente / Local</div><div class="v">${escHtml(clienteNombre || 'Cliente LAMDA')}</div></div>
    <div class="row"><div class="k">Mercadería declarada</div><div class="v">${escHtml(producto)}${escHtml(sugTxt)}</div></div>
    <div class="row"><div class="k">Motivo</div><div class="v" style="font-weight:600;">${escHtml(motivo || 'No especificado')}</div></div>
    <div class="row"><div class="k">Artículo y Lote</div><div class="v" style="font-weight:600;">${escHtml(artLoteTxt)}</div></div>
    <div class="row" style="border-bottom:none;"><div class="k">Preparado en local por</div><div class="v" style="font-weight:600;">${escHtml(respFull)}</div></div>

    <div class="prep">
      <strong>INSTRUCCIONES ANTES DE QUE PASE EL CHOFER:</strong><br />
      1. Cerrá o sellá bien el envase (con cinta o bolsa cerrada) para evitar derrames o contaminación.<br />
      2. Pegá este rótulo en lugar visible y dejá el bulto separado de la mercadería en venta.
    </div>
  </div>
</body>
</html>`);
  win.document.close();
}
