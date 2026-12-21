/**
 * ============================================================================
 * MODAL COMPARTIDO DE ENTREGA / RETIRO EN DEPÓSITO (LAMDA)
 * ============================================================================
 * Reutilizable desde Producción (:3002) y Pizarra Principal (:3000).
 * - Datos de quien retira 100% OPCIONALES, nunca bloqueantes.
 * - Firma digital opcional con PointerEvent + devicePixelRatio + fondo blanco.
 * - Tarjeta-constancia PNG (900x620) compuesta en cliente con logo LAMDA.
 * - Despacho omnicanal interno vía backend (:3004 WhatsApp + SMTP Email),
 *   cero wa.me / mailto:.
 */
(function (global) {
    'use strict';

    if (global.__LAMDA_RETIRO_DEPOSITO_MODAL_READY__) return;
    global.__LAMDA_RETIRO_DEPOSITO_MODAL_READY__ = true;

    const MODAL_ID = 'lamda-retiro-deposito-modal-overlay';
    const STYLE_ID = 'lamda-retiro-deposito-modal-styles';
    const PREVIEW_ID = 'lamda-retiro-constancia-preview-overlay';
    const LOGO_URL = '/api/produccion/retiros-deposito/logo-lamda.png';

    let _state = null;

    function esc(v) {
        return String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function construirMensajeRetiroLocal({ clienteNombre, numeroPedido, horaTexto, receptorNombre, receptorDni, observaciones }) {
        const cli = String(clienteNombre || '').trim();
        const nro = String(numeroPedido || '').trim();
        const hora = String(horaTexto || '').trim();
        const rec = String(receptorNombre || '').trim();
        const dni = String(receptorDni || '').trim();
        const obs = String(observaciones || '').trim();

        const saludo = cli ? `Hola ${cli},` : 'Hola,';
        const horaTxt = hora ? ` hoy a las ${hora} hs` : '';
        const pedTxt = nro ? `el pedido #${nro}` : 'tu pedido';
        const linea1 = `${saludo} te confirmamos que ${pedTxt} fue retirado en nuestro depósito${horaTxt}.`;

        const partes = [];
        if (rec && dni) {
            partes.push(`Retiró: ${rec} (DNI ${dni})`);
        } else if (rec) {
            partes.push(`Retiró: ${rec}`);
        } else if (dni) {
            partes.push(`DNI de quien retiró: ${dni}`);
        }
        if (obs) {
            if (partes.length > 0) {
                partes[0] = `${partes[0]} — ${obs}`;
            } else {
                partes.push(`Referencia: ${obs}`);
            }
        }

        const out = [linea1];
        if (partes.length > 0) out.push(`${partes.join(' ')}.`);
        out.push('¡Muchas gracias!');
        return out.join('\n');
    }

    function formatearTelDisplay(raw) {
        const d = String(raw || '').replace(/\D/g, '');
        if (d.length === 13 && d.startsWith('549')) {
            return `+54 9 (${d.slice(3, 6)}) ${d.slice(6, 9)}-${d.slice(9, 13)}`;
        }
        if (d.length === 12 && d.startsWith('54')) {
            return `+54 (${d.slice(2, 5)}) ${d.slice(5, 8)}-${d.slice(8, 12)}`;
        }
        if (d.length === 10) {
            return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}`;
        }
        return raw || '';
    }

    function inyectarEstilos() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${MODAL_ID} {
                position: fixed;
                inset: 0;
                z-index: 21050;
                background: rgba(15, 23, 42, 0.72);
                backdrop-filter: blur(3px);
                display: none;
                align-items: center;
                justify-content: center;
                padding: 14px;
                font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif;
                color: #0f172a;
                box-sizing: border-box;
            }
            #${MODAL_ID}.visible { display: flex; }
            #${MODAL_ID} * { box-sizing: border-box; }
            .lrd-dialog {
                width: 100%;
                max-width: 820px;
                max-height: 94vh;
                background: #ffffff;
                border-radius: 16px;
                border: 1px solid #cbd5e1;
                box-shadow: 0 24px 60px rgba(15, 23, 42, 0.42);
                display: flex;
                flex-direction: column;
                overflow: hidden;
            }
            .lrd-header {
                padding: 14px 18px;
                background: linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #14532d 100%);
                color: #ffffff;
                display: flex;
                justify-content: space-between;
                align-items: flex-start;
                gap: 12px;
                flex-shrink: 0;
            }
            .lrd-title { margin: 0; font-size: 1.05rem; font-weight: 800; letter-spacing: -0.01em; }
            .lrd-sub { margin-top: 4px; font-size: 0.78rem; color: #cbd5e1; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
            .lrd-pill {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                padding: 2px 8px;
                border-radius: 999px;
                font-size: 0.72rem;
                font-weight: 700;
                background: rgba(255,255,255,0.14);
                color: #ffffff;
            }
            .lrd-pill-ok { background: #16a34a; color: #ffffff; }
            .lrd-pill-warn { background: #d97706; color: #ffffff; }
            .lrd-close {
                background: rgba(255,255,255,0.16);
                border: 1px solid rgba(255,255,255,0.25);
                color: #ffffff;
                width: 34px;
                height: 34px;
                border-radius: 9px;
                font-size: 20px;
                font-weight: 800;
                cursor: pointer;
                line-height: 1;
                flex-shrink: 0;
            }
            .lrd-close:hover { background: rgba(255,255,255,0.28); }
            .lrd-body {
                padding: 14px 18px;
                overflow-y: auto;
                flex: 1;
                background: #f8fafc;
                display: flex;
                flex-direction: column;
                gap: 12px;
            }
            .lrd-card {
                background: #ffffff;
                border: 1px solid #e2e8f0;
                border-radius: 12px;
                padding: 12px 14px;
            }
            .lrd-card-title {
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                font-size: 0.85rem;
                font-weight: 800;
                color: #0f172a;
                margin-bottom: 8px;
            }
            .lrd-opt-badge {
                font-size: 0.7rem;
                font-weight: 700;
                color: #0369a1;
                background: #e0f2fe;
                border: 1px solid #bae6fd;
                border-radius: 999px;
                padding: 2px 8px;
            }
            .lrd-chips {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin-bottom: 10px;
            }
            .lrd-chip {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                padding: 5px 10px;
                border-radius: 999px;
                border: 1px solid #cbd5e1;
                background: #f8fafc;
                color: #1e293b;
                font-size: 0.76rem;
                font-weight: 700;
                cursor: pointer;
                transition: all 0.14s;
            }
            .lrd-chip:hover { background: #e2e8f0; }
            .lrd-chip.active {
                background: #0f766e;
                color: #ffffff;
                border-color: #0f766e;
            }
            .lrd-grid-3 {
                display: grid;
                grid-template-columns: 1.3fr 0.7fr 1.2fr;
                gap: 8px;
            }
            .lrd-grid-2 {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 10px;
            }
            @media (max-width: 720px) {
                .lrd-grid-3, .lrd-grid-2 { grid-template-columns: 1fr; }
                .lrd-dialog { max-height: 97vh; }
            }
            .lrd-label {
                display: block;
                font-size: 0.72rem;
                font-weight: 700;
                color: #475569;
                margin-bottom: 3px;
            }
            .lrd-input, .lrd-select, .lrd-textarea {
                width: 100%;
                padding: 7px 10px;
                border: 1px solid #cbd5e1;
                border-radius: 8px;
                font-size: 0.82rem;
                color: #0f172a;
                background: #ffffff;
                font-family: inherit;
            }
            .lrd-input:focus, .lrd-select:focus, .lrd-textarea:focus {
                outline: none;
                border-color: #0f766e;
                box-shadow: 0 0 0 2px rgba(15, 118, 110, 0.14);
            }
            .lrd-sig-toggle {
                margin-top: 10px;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                flex-wrap: wrap;
            }
            .lrd-btn-mini {
                padding: 5px 10px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                background: #f1f5f9;
                color: #1e293b;
                font-size: 0.74rem;
                font-weight: 700;
                cursor: pointer;
            }
            .lrd-btn-mini:hover { background: #e2e8f0; }
            .lrd-sig-wrap {
                margin-top: 8px;
                border: 1.5px dashed #94a3b8;
                border-radius: 10px;
                padding: 8px;
                background: #f8fafc;
            }
            .lrd-sig-canvas {
                width: 100%;
                height: 150px;
                display: block;
                background: #ffffff;
                border: 1px solid #cbd5e1;
                border-radius: 8px;
                touch-action: none;
                cursor: crosshair;
            }
            .lrd-channel-box {
                border: 1.5px solid #cbd5e1;
                border-radius: 10px;
                padding: 10px;
                background: #ffffff;
                display: flex;
                flex-direction: column;
                gap: 6px;
            }
            .lrd-channel-box.active-wa { border-color: #10b981; box-shadow: 0 0 0 2px rgba(16,185,129,0.12); }
            .lrd-channel-box.active-em { border-color: #6366f1; box-shadow: 0 0 0 2px rgba(99,102,241,0.12); }
            .lrd-contact-list {
                display: flex;
                flex-direction: column;
                gap: 4px;
                max-height: 120px;
                overflow-y: auto;
            }
            .lrd-contact-item {
                display: flex;
                align-items: flex-start;
                gap: 7px;
                padding: 5px 7px;
                border-radius: 7px;
                border: 1px solid #e2e8f0;
                background: #f8fafc;
                font-size: 0.76rem;
                cursor: pointer;
            }
            .lrd-contact-item.silenced {
                background: #fff7ed;
                border-color: #fed7aa;
                opacity: 0.7;
                cursor: not-allowed;
            }
            .lrd-feedback {
                display: none;
                padding: 9px 12px;
                border-radius: 9px;
                font-size: 0.8rem;
                font-weight: 700;
                line-height: 1.4;
            }
            .lrd-footer {
                padding: 12px 18px;
                background: #ffffff;
                border-top: 1px solid #e2e8f0;
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 8px;
                flex-wrap: wrap;
                flex-shrink: 0;
            }
            .lrd-btn-sec {
                padding: 9px 14px;
                border-radius: 9px;
                border: 1px solid #cbd5e1;
                background: #f1f5f9;
                color: #334155;
                font-size: 0.82rem;
                font-weight: 800;
                cursor: pointer;
            }
            .lrd-btn-sec:hover { background: #e2e8f0; }
            .lrd-btn-pri {
                padding: 10px 18px;
                border-radius: 9px;
                border: none;
                background: linear-gradient(135deg, #16a34a 0%, #059669 100%);
                color: #ffffff;
                font-size: 0.86rem;
                font-weight: 800;
                cursor: pointer;
                box-shadow: 0 4px 12px rgba(22, 163, 74, 0.25);
            }
            .lrd-btn-pri:disabled, .lrd-btn-sec:disabled {
                opacity: 0.6;
                cursor: wait;
            }
            #${PREVIEW_ID} {
                position: fixed;
                inset: 0;
                z-index: 21100;
                background: rgba(15, 23, 42, 0.82);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
            }
        `;
        document.head.appendChild(st);
    }

    function asegurarContenedorDom() {
        inyectarEstilos();
        let el = document.getElementById(MODAL_ID);
        if (!el) {
            el = document.createElement('div');
            el.id = MODAL_ID;
            el.addEventListener('click', (ev) => {
                if (ev.target === el && _state && !_state.enviando) {
                    cerrarModal();
                }
            });
            document.body.appendChild(el);
        }
        return el;
    }

    function cerrarModal() {
        const el = document.getElementById(MODAL_ID);
        if (el) el.classList.remove('visible');
        const prev = document.getElementById(PREVIEW_ID);
        if (prev) prev.remove();
    }

    function cargarImagen(src) {
        return new Promise((resolve) => {
            if (!src) return resolve(null);
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => resolve(null);
            img.src = src;
        });
    }

    /**
     * Compone una tarjeta-constancia limpia en PNG (900x620) con logo LAMDA,
     * datos del pedido/retirador y la firma digital sobre fondo blanco sólido.
     */
    async function componerTarjetaConstanciaPng({
        logoUrl = LOGO_URL,
        clienteNombre = '',
        codigoBunker = '',
        pedidoId = '',
        fechaHoraTexto = '',
        receptorNombre = '',
        receptorDni = '',
        receptorVinculo = '',
        observaciones = '',
        operadorNombre = '',
        firmaDataUrl = ''
    } = {}) {
        const W = 900;
        const H = 620;
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const ctx = canvas.getContext('2d');

        // Fondo blanco sólido
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);

        // Borde exterior suave
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.strokeRect(10, 10, W - 20, H - 20);

        // Banda superior corporativa
        const grad = ctx.createLinearGradient(10, 10, W - 10, 104);
        grad.addColorStop(0, '#0f172a');
        grad.addColorStop(0.6, '#1e293b');
        grad.addColorStop(1, '#14532d');
        ctx.fillStyle = grad;
        ctx.fillRect(10, 10, W - 20, 92);

        const [logoImg, sigImg] = await Promise.all([
            cargarImagen(logoUrl),
            cargarImagen(firmaDataUrl)
        ]);

        // Logo LAMDA en la cabecera izquierda
        if (logoImg && logoImg.naturalWidth > 0) {
            const boxH = 60;
            const ratio = logoImg.naturalWidth / logoImg.naturalHeight;
            const boxW = Math.min(180, Math.round(boxH * ratio));
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(28, 26, boxW + 16, boxH + 4);
            ctx.drawImage(logoImg, 36, 28, boxW, boxH);
        } else {
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 26px Segoe UI, Arial, sans-serif';
            ctx.fillText('LAMDA', 34, 66);
        }

        // Título a la derecha del logo
        ctx.fillStyle = '#ffffff';
        ctx.font = 'bold 22px Segoe UI, Arial, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText('CONSTANCIA DE RETIRO EN DEPÓSITO', W - 32, 52);
        ctx.fillStyle = '#bbf7d0';
        ctx.font = 'bold 16px Segoe UI, Arial, sans-serif';
        ctx.fillText(`Pedido #${pedidoId || '-'}`, W - 32, 80);
        ctx.textAlign = 'left';

        // Bloque de datos del retiro
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(32, 122, W - 64, 188);
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(32, 122, W - 64, 188);

        const filas = [
            ['Cliente:', `${clienteNombre || '-'}${codigoBunker ? ` (${codigoBunker})` : ''}`],
            ['Fecha y Hora:', fechaHoraTexto || new Date().toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })],
            ['Retiró:', receptorNombre ? `${receptorNombre}${receptorVinculo ? ` · ${receptorVinculo}` : ''}${receptorDni ? ` · DNI ${receptorDni}` : ''}` : (receptorDni ? `DNI ${receptorDni}` : 'Retiro presencial en mostrador')],
            ['Observación:', observaciones || 'Sin observaciones adicionales'],
            ['Entregó (Depósito):', operadorNombre || 'Equipo Depósito LAMDA']
        ];

        let y = 154;
        filas.forEach(([lbl, val]) => {
            ctx.fillStyle = '#475569';
            ctx.font = 'bold 15px Segoe UI, Arial, sans-serif';
            ctx.fillText(lbl, 50, y);

            ctx.fillStyle = '#0f172a';
            ctx.font = '600 15px Segoe UI, Arial, sans-serif';
            const valStr = String(val || '').slice(0, 72);
            ctx.fillText(valStr, 215, y);
            y += 33;
        });

        // Recuadro de firma
        ctx.fillStyle = '#475569';
        ctx.font = 'bold 14px Segoe UI, Arial, sans-serif';
        ctx.fillText('Firma de conformidad de quien retira:', 32, 336);

        const sigX = 32;
        const sigY = 348;
        const sigW = W - 64;
        const sigH = 216;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(sigX, sigY, sigW, sigH);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sigX, sigY, sigW, sigH);

        if (sigImg && sigImg.naturalWidth > 0) {
            const pad = 16;
            const maxW = sigW - pad * 2;
            const maxH = sigH - pad * 2;
            const scale = Math.min(maxW / sigImg.naturalWidth, maxH / sigImg.naturalHeight);
            const drawW = sigImg.naturalWidth * scale;
            const drawH = sigImg.naturalHeight * scale;
            const drawX = sigX + (sigW - drawW) / 2;
            const drawY = sigY + (sigH - drawH) / 2;
            ctx.drawImage(sigImg, drawX, drawY, drawW, drawH);
        }

        // Pie de constancia
        ctx.fillStyle = '#64748b';
        ctx.font = '12px Segoe UI, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Sistema LAMDA · Comprobante digital de entrega presencial en depósito', W / 2, H - 24);
        ctx.textAlign = 'left';

        return canvas.toDataURL('image/png');
    }

    function inicializarPadFirma() {
        const canvas = document.getElementById('lrd-sig-canvas');
        if (!canvas || !_state) return;

        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const cssW = canvas.clientWidth || 640;
        const cssH = canvas.clientHeight || 150;
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);

        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cssW, cssH);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        let drawing = false;
        let lastX = 0;
        let lastY = 0;

        const getPos = (ev) => {
            const rect = canvas.getBoundingClientRect();
            return {
                x: ev.clientX - rect.left,
                y: ev.clientY - rect.top
            };
        };

        const endStroke = () => {
            if (!drawing) return;
            drawing = false;
            _state.hasSignature = true;
            _state.firmaDataUrl = canvas.toDataURL('image/png');
            actualizarEstadoFirmaUI();
        };

        canvas.addEventListener('pointerdown', (ev) => {
            ev.preventDefault();
            if (canvas.setPointerCapture) {
                try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
            }
            const pos = getPos(ev);
            drawing = true;
            lastX = pos.x;
            lastY = pos.y;
            // Punto inicial visible incluso con un toque corto
            ctx.beginPath();
            ctx.arc(lastX, lastY, 1.2, 0, Math.PI * 2);
            ctx.fillStyle = '#0f172a';
            ctx.fill();
        });

        canvas.addEventListener('pointermove', (ev) => {
            if (!drawing) return;
            ev.preventDefault();
            const pos = getPos(ev);
            ctx.beginPath();
            ctx.moveTo(lastX, lastY);
            ctx.lineTo(pos.x, pos.y);
            ctx.stroke();
            lastX = pos.x;
            lastY = pos.y;
        });

        canvas.addEventListener('pointerup', endStroke);
        canvas.addEventListener('pointercancel', endStroke);
        canvas.addEventListener('lostpointercapture', endStroke);
    }

    function limpiarFirmaPad() {
        const canvas = document.getElementById('lrd-sig-canvas');
        if (canvas) {
            const dpr = Math.max(1, window.devicePixelRatio || 1);
            const cssW = canvas.width / dpr;
            const cssH = canvas.height / dpr;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, cssW, cssH);
        }
        if (_state) {
            _state.hasSignature = false;
            _state.firmaDataUrl = '';
            actualizarEstadoFirmaUI();
        }
    }

    function actualizarEstadoFirmaUI() {
        if (!_state) return;
        const badge = document.getElementById('lrd-sig-badge');
        const btnPreview = document.getElementById('lrd-btn-preview-card');
        const chkAdj = document.getElementById('lrd-chk-adjuntar-firma');
        const lblAdj = document.getElementById('lrd-lbl-adjuntar-firma');

        if (badge) {
            badge.style.display = _state.hasSignature ? 'inline-flex' : 'none';
        }
        if (btnPreview) {
            btnPreview.style.display = _state.hasSignature ? 'inline-flex' : 'none';
        }
        if (chkAdj) {
            chkAdj.disabled = !_state.hasSignature;
            if (_state.hasSignature && !_state.adjuntoTocadoManualmente) {
                chkAdj.checked = true;
            } else if (!_state.hasSignature) {
                chkAdj.checked = false;
            }
        }
        if (lblAdj) {
            lblAdj.style.opacity = _state.hasSignature ? '1' : '0.55';
        }
    }

    function actualizarPreviewMensaje() {
        if (!_state || _state.mensajeEditadoManual) return;
        const inpMsg = document.getElementById('lrd-msg-preview');
        if (!inpMsg) return;
        const ctx = _state.ctx;
        const rec = document.getElementById('lrd-rec-nombre')?.value.trim() || '';
        const dni = document.getElementById('lrd-rec-dni')?.value.trim() || '';
        const obs = document.getElementById('lrd-rec-obs')?.value.trim() || '';
        inpMsg.value = construirMensajeRetiroLocal({
            clienteNombre: ctx.cliente.nombre,
            numeroPedido: ctx.presupuesto.id,
            horaTexto: ctx.hora_actual_ar,
            receptorNombre: rec,
            receptorDni: dni,
            observaciones: obs
        });
    }

    function actualizarCanalesVisual() {
        const chkWa = document.getElementById('lrd-canal-wa');
        const chkEm = document.getElementById('lrd-canal-em');
        const boxWa = document.getElementById('lrd-box-wa');
        const boxEm = document.getElementById('lrd-box-em');
        const wrapAsunto = document.getElementById('lrd-wrap-asunto');
        const btnConfirmar = document.getElementById('lrd-btn-confirmar');

        const waOn = Boolean(chkWa?.checked);
        const emOn = Boolean(chkEm?.checked);
        if (boxWa) boxWa.classList.toggle('active-wa', waOn);
        if (boxEm) boxEm.classList.toggle('active-em', emOn);
        if (wrapAsunto) wrapAsunto.style.display = emOn ? 'block' : 'none';

        if (btnConfirmar && !_state?.enviando) {
            if (_state?.modoReenvio) {
                btnConfirmar.textContent = '📲 Enviar / Reenviar Notificación';
            } else {
                btnConfirmar.textContent = (waOn || emOn)
                    ? '✅ Confirmar retiro y Notificar'
                    : '✅ Confirmar retiro';
            }
        }
    }

    function obtenerOperadorSeleccionado() {
        const sel = document.getElementById('lrd-operador-select');
        if (!sel || !sel.value) return { id: null, nombre: '' };
        const opt = sel.options[sel.selectedIndex];
        return {
            id: parseInt(sel.value, 10) || null,
            nombre: opt ? opt.getAttribute('data-nombre') || opt.textContent.trim() : ''
        };
    }

    async function generarConstanciaPngSiCorresponde() {
        if (!_state || !_state.hasSignature || !_state.firmaDataUrl) return '';
        const ctx = _state.ctx;
        const op = obtenerOperadorSeleccionado();
        const recNombre = document.getElementById('lrd-rec-nombre')?.value.trim() || '';
        const recDni = document.getElementById('lrd-rec-dni')?.value.trim() || '';
        const obs = document.getElementById('lrd-rec-obs')?.value.trim() || '';
        const fechaHoraTexto = new Date().toLocaleString('es-AR', {
            timeZone: 'America/Argentina/Buenos_Aires',
            dateStyle: 'short',
            timeStyle: 'short'
        }) + ' hs';

        return componerTarjetaConstanciaPng({
            logoUrl: LOGO_URL,
            clienteNombre: ctx.cliente.nombre,
            codigoBunker: ctx.cliente.codigo_bunker_cliente || '',
            pedidoId: ctx.presupuesto.id,
            fechaHoraTexto,
            receptorNombre: recNombre,
            receptorDni: recDni,
            receptorVinculo: _state.vinculoSeleccionado || '',
            observaciones: obs,
            operadorNombre: op.nombre,
            firmaDataUrl: _state.firmaDataUrl
        });
    }

    async function previsualizarTarjetaPng() {
        const dataUrl = await generarConstanciaPngSiCorresponde();
        if (!dataUrl) return;
        let prev = document.getElementById(PREVIEW_ID);
        if (prev) prev.remove();
        prev = document.createElement('div');
        prev.id = PREVIEW_ID;
        prev.innerHTML = `
            <div style="background:#fff;border-radius:14px;padding:14px;max-width:740px;width:100%;box-shadow:0 24px 60px rgba(0,0,0,0.5);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
                    <strong style="font-size:0.95rem;color:#0f172a;">🖼️ Vista previa de Tarjeta-Constancia PNG</strong>
                    <button type="button" id="lrd-prev-close" style="border:none;background:#e2e8f0;color:#0f172a;border-radius:8px;padding:4px 10px;font-weight:800;cursor:pointer;">✕ Cerrar</button>
                </div>
                <img src="${dataUrl}" alt="Constancia de Retiro" style="width:100%;height:auto;border-radius:8px;border:1px solid #cbd5e1;display:block;" />
            </div>
        `;
        prev.addEventListener('click', (ev) => {
            if (ev.target === prev || ev.target.id === 'lrd-prev-close') prev.remove();
        });
        document.body.appendChild(prev);
    }

    function mostrarFeedback(textoHtml, tipo = 'info') {
        const fb = document.getElementById('lrd-feedback');
        if (!fb) return;
        const estilos = {
            ok: { bg: '#ecfdf5', color: '#065f46', border: '1px solid #6ee7b7' },
            warn: { bg: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' },
            err: { bg: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca' },
            info: { bg: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' }
        };
        const st = estilos[tipo] || estilos.info;
        fb.style.display = 'block';
        fb.style.background = st.bg;
        fb.style.color = st.color;
        fb.style.border = st.border;
        fb.innerHTML = textoHtml;
    }

    function recolectarPayload({ notificar }) {
        const op = obtenerOperadorSeleccionado();
        const usarWa = Boolean(document.getElementById('lrd-canal-wa')?.checked);
        const usarEm = Boolean(document.getElementById('lrd-canal-em')?.checked);

        const waSel = Array.from(document.querySelectorAll('.lrd-chk-wa:checked'))
            .map(i => i.value.trim())
            .filter(Boolean);
        const waManual = document.getElementById('lrd-wa-manual')?.value.trim() || '';
        const waManualNombre = document.getElementById('lrd-wa-manual-nombre')?.value.trim() || '';
        if (waManual) waSel.push(waManual);

        const emSel = Array.from(document.querySelectorAll('.lrd-chk-em:checked'))
            .map(i => i.value.trim())
            .filter(Boolean);
        const emManual = document.getElementById('lrd-em-manual')?.value.trim() || '';
        if (emManual) emSel.push(emManual);

        const guardarManual = Boolean(document.getElementById('lrd-guardar-manual')?.checked);
        const adjFirma = Boolean(document.getElementById('lrd-chk-adjuntar-firma')?.checked && _state.hasSignature);

        return {
            receptor_nombre: document.getElementById('lrd-rec-nombre')?.value.trim() || '',
            receptor_dni: document.getElementById('lrd-rec-dni')?.value.trim() || '',
            receptor_vinculo: _state.vinculoSeleccionado || 'Retiro en Depósito',
            observaciones: document.getElementById('lrd-rec-obs')?.value.trim() || '',
            firma_digital: _state.hasSignature ? _state.firmaDataUrl : null,
            usuario_entrega_id: op.id,
            usuario_entrega_nombre: op.nombre,
            notificar: Boolean(notificar && (usarWa || usarEm)),
            canales: { whatsapp: Boolean(notificar && usarWa), email: Boolean(notificar && usarEm) },
            destinatarios_whatsapp: waSel,
            destinatarios_email: emSel,
            mensaje_texto: document.getElementById('lrd-msg-preview')?.value.trim() || '',
            asunto_email: document.getElementById('lrd-asunto-email')?.value.trim() || '',
            adjuntar_firma: adjFirma,
            guardar_contacto_manual: Boolean(guardarManual && (waManual || emManual)),
            wa_manual_numero: waManual,
            wa_manual_nombre: waManualNombre,
            wa_manual_cargo: 'Retiro en Depósito',
            email_manual: emManual
        };
    }

    async function enviarAccionModal({ notificar }) {
        if (!_state || _state.enviando) return;
        const ctx = _state.ctx;
        const payload = recolectarPayload({ notificar });

        if (notificar && (payload.canales.whatsapp || payload.canales.email)) {
            const faltaWa = payload.canales.whatsapp && payload.destinatarios_whatsapp.length === 0;
            const faltaEm = payload.canales.email && payload.destinatarios_email.length === 0;
            if (faltaWa && !payload.canales.email) {
                mostrarFeedback('Seleccioná al menos un teléfono de WhatsApp o ingresá uno manual (o usá "Solo marcar entregado").', 'warn');
                return;
            }
            if (faltaEm && !payload.canales.whatsapp) {
                mostrarFeedback('Seleccioná al menos un correo electrónico o ingresá uno manual (o usá "Solo marcar entregado").', 'warn');
                return;
            }
            if (faltaWa && faltaEm) {
                mostrarFeedback('Seleccioná al menos un destinatario válido en WhatsApp o Email.', 'warn');
                return;
            }
        }

        const btnSec = document.getElementById('lrd-btn-solo-marcar');
        const btnPri = document.getElementById('lrd-btn-confirmar');
        _state.enviando = true;
        if (btnSec) btnSec.disabled = true;
        if (btnPri) {
            btnPri.disabled = true;
            btnPri.textContent = '⏳ Procesando...';
        }

        try {
            if (payload.adjuntar_firma && _state.hasSignature) {
                payload.constancia_png_base64 = await generarConstanciaPngSiCorresponde();
            }

            const endpoint = _state.modoReenvio
                ? `/api/produccion/retiros-deposito/${encodeURIComponent(ctx.presupuesto.id)}/reenviar-notificacion`
                : `/api/produccion/retiros-deposito/${encodeURIComponent(ctx.presupuesto.id)}/confirmar`;

            const res = await fetch(endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json().catch(() => ({}));

            if (res.status === 409 && data.code === 'YA_ENTREGADO_DEPOSITO') {
                _state.modoReenvio = true;
                mostrarFeedback(
                    `Este pedido ya había sido marcado como retirado en depósito. Podés reenviar la notificación desde acá sin duplicar la entrega.`,
                    'warn'
                );
                if (btnSec) btnSec.style.display = 'none';
                _state.enviando = false;
                if (btnPri) btnPri.disabled = false;
                actualizarCanalesVisual();
                return;
            }

            if (!res.ok || !data.success) {
                throw new Error(data.error || `Error HTTP ${res.status}`);
            }

            const noti = data.notificacion || {};
            const det = noti.detalle || {};
            const resumenPartes = [_state.modoReenvio ? '📲 Notificación procesada.' : '✅ Retiro en depósito registrado correctamente.'];

            if (det.whatsapp?.attempted) {
                resumenPartes.push(
                    det.whatsapp.success
                        ? `• WhatsApp ${det.whatsapp.simulated ? '(Simulado Lab) ' : ''}enviado a ${det.whatsapp.destinatarios.join(', ')}`
                        : `• ❌ WhatsApp falló: ${det.whatsapp.error}`
                );
            }
            if (det.email?.attempted) {
                resumenPartes.push(
                    det.email.success
                        ? `• Email ${det.email.simulated ? '(Simulado Lab) ' : ''}enviado a ${det.email.destinatarios.join(', ')}`
                        : `• ❌ Email falló: ${det.email.error}`
                );
            }

            const huboFalloNoti = noti.estado === 'ERROR' || noti.estado === 'PARCIAL';
            mostrarFeedback(resumenPartes.join('<br>'), huboFalloNoti ? 'warn' : 'ok');

            if (typeof _state.onConfirmado === 'function') {
                Promise.resolve(_state.onConfirmado(data)).catch(() => {});
            }

            if (huboFalloNoti) {
                // Dejar abierto en modo reenvío sin duplicar el evento de entrega
                _state.modoReenvio = true;
                if (btnSec) btnSec.style.display = 'none';
                _state.enviando = false;
                if (btnPri) {
                    btnPri.disabled = false;
                    btnPri.textContent = '🔁 Reintentar envío';
                }
                return;
            }

            setTimeout(() => {
                cerrarModal();
            }, notificar ? 1200 : 500);
        } catch (err) {
            mostrarFeedback(`❌ ${esc(err.message)}`, 'err');
            _state.enviando = false;
            if (btnSec) btnSec.disabled = false;
            if (btnPri) btnPri.disabled = false;
            actualizarCanalesVisual();
        }
    }

    function renderModalContenido(ctx) {
        const el = asegurarContenedorDom();
        const p = ctx.presupuesto;
        const c = ctx.cliente;
        const isMobile = window.innerWidth < 768 || ('ontouchstart' in window && navigator.maxTouchPoints > 0);
        const colabActivo = (() => {
            try { return JSON.parse(localStorage.getItem('colaboradorActivo') || 'null'); } catch (_) { return null; }
        })();

        const chipsHtml = (ctx.retiradores_frecuentes || []).map((rf, idx) => {
            const icono = rf.origen === 'titular' ? '👤' : (rf.origen === 'historico' ? '🕒' : '👥');
            const sub = rf.vinculo ? ` (${rf.vinculo})` : '';
            const title = [rf.dni ? `DNI ${rf.dni}` : '', rf.observaciones || ''].filter(Boolean).join(' · ');
            return `<button type="button" class="lrd-chip" data-chip-idx="${idx}" title="${esc(title)}">${icono} ${esc(rf.nombre)}${esc(sub)}</button>`;
        }).join('') + `<button type="button" class="lrd-chip" data-chip-tercero="1">🚚 Tercero / Transporte</button>`;

        const waHtml = (ctx.contactos_whatsapp || []).length > 0
            ? ctx.contactos_whatsapp.map((w, i) => `
                <label class="lrd-contact-item ${w.silenciado_global ? 'silenced' : ''}">
                    <input type="checkbox" class="lrd-chk-wa" value="${esc(w.numero)}" ${w.checked ? 'checked' : ''} ${w.silenciado_global ? 'disabled' : ''} style="margin-top:2px;accent-color:#10b981;">
                    <div style="flex:1;min-width:0;">
                        <div style="font-weight:700;color:#0f172a;">
                            ${esc(w.nombre || 'Contacto')}
                            ${w.cargo ? `<span style="color:#64748b;font-weight:600;">(${esc(w.cargo)})</span>` : ''}
                            ${w.silenciado_global ? `<span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:4px;padding:0 4px;font-size:0.65rem;margin-left:4px;">🔇 Sin automáticos</span>` : ''}
                        </div>
                        <div style="color:#475569;font-size:0.72rem;">📱 ${esc(formatearTelDisplay(w.numero))}</div>
                    </div>
                </label>
            `).join('')
            : `<div style="font-size:0.74rem;color:#64748b;padding:4px;">Sin WhatsApp configurado en ficha.</div>`;

        const emHtml = (ctx.contactos_email || []).length > 0
            ? ctx.contactos_email.map(em => `
                <label class="lrd-contact-item ${em.silenciado_global ? 'silenced' : ''}">
                    <input type="checkbox" class="lrd-chk-em" value="${esc(em.email)}" ${em.checked ? 'checked' : ''} ${em.silenciado_global ? 'disabled' : ''} style="margin-top:2px;accent-color:#6366f1;">
                    <div style="flex:1;min-width:0;">
                        <div style="font-weight:700;color:#0f172a;">
                            ${esc(em.nombre || 'Correo')}
                            ${em.cargo ? `<span style="color:#64748b;font-weight:600;">(${esc(em.cargo)})</span>` : ''}
                        </div>
                        <div style="color:#475569;font-size:0.72rem;word-break:break-all;">📧 ${esc(em.email)}</div>
                    </div>
                </label>
            `).join('')
            : `<div style="font-size:0.74rem;color:#64748b;padding:4px;">Sin correos válidos en ficha.</div>`;

        const operadoresOpts = [`<option value="">-- Operador depósito (opcional) --</option>`]
            .concat((ctx.operadores || []).map(u => {
                const sel = colabActivo && Number(colabActivo.id) === Number(u.id) ? 'selected' : '';
                return `<option value="${u.id}" data-nombre="${esc(u.nombre_completo)}" ${sel}>${esc(u.nombre_completo)}</option>`;
            })).join('');

        const yaEntregado = Boolean(p.ya_entregado_deposito);
        const ev = ctx.ultimo_evento_deposito;
        const firmaPrevia = yaEntregado && ev?.firma_digital ? String(ev.firma_digital) : '';

        el.innerHTML = `
            <div class="lrd-dialog" role="dialog" aria-modal="true" aria-labelledby="lrd-modal-title">
                <div class="lrd-header">
                    <div>
                        <h3 id="lrd-modal-title" class="lrd-title">🏪 ${yaEntregado ? 'Retiro Registrado en Depósito' : 'Registrar Retiro en Depósito'} — Pedido #${esc(p.id)}</h3>
                        <div class="lrd-sub">
                            <strong>${esc(c.nombre)}</strong>
                            ${c.codigo_bunker_cliente ? `<span class="lrd-pill">${esc(c.codigo_bunker_cliente)}</span>` : ''}
                            <span class="lrd-pill">📦 ${p.cant_items} ítems (${p.total_unidades} u.)</span>
                            <span class="lrd-pill ${p.esta_facturado ? 'lrd-pill-ok' : 'lrd-pill-warn'}">${p.esta_facturado ? '🟢 Facturado' : '⚠️ Sin facturar'}</span>
                        </div>
                    </div>
                    <button type="button" class="lrd-close" id="lrd-btn-close" title="Cerrar">×</button>
                </div>

                <div class="lrd-body">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                        <div style="font-size:0.76rem;color:#475569;">
                            ${yaEntregado && ev ? `<strong>Entregado el:</strong> ${new Date(ev.fecha_entrega).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' })}${ev.usuario_entrega_nombre ? ` por ${esc(ev.usuario_entrega_nombre)}` : ''}` : 'Confirmá el retiro presencial y notificá al cliente en un paso.'}
                        </div>
                        <div style="min-width:220px;">
                            <select id="lrd-operador-select" class="lrd-select" aria-label="Operador de depósito">${operadoresOpts}</select>
                        </div>
                    </div>

                    <div class="lrd-card">
                        <div class="lrd-card-title">
                            <span>👤 ¿Quién retira el pedido?</span>
                            <span class="lrd-opt-badge">100% Opcional · Nunca bloqueante</span>
                        </div>

                        <div class="lrd-chips" id="lrd-chips-bar">${chipsHtml}</div>

                        <div class="lrd-grid-3">
                            <div>
                                <label class="lrd-label" for="lrd-rec-nombre">Nombre / Quién retira</label>
                                <input type="text" id="lrd-rec-nombre" class="lrd-input" placeholder="Ej: Juan / Retira titular" value="${esc(ev?.receptor_nombre || '')}" />
                            </div>
                            <div>
                                <label class="lrd-label" for="lrd-rec-dni">DNI (opcional)</label>
                                <input type="text" id="lrd-rec-dni" class="lrd-input" placeholder="Sin puntos" value="${esc(ev?.dni_receptor || '')}" />
                            </div>
                            <div>
                                <label class="lrd-label" for="lrd-rec-obs">Observación / Patente / Transporte</label>
                                <input type="text" id="lrd-rec-obs" class="lrd-input" placeholder="Ej: Auto gris / Comisionista" value="${esc(ev?.observaciones || '')}" />
                            </div>
                        </div>

                        <div class="lrd-sig-toggle">
                            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                                <button type="button" id="lrd-btn-toggle-sig" class="lrd-btn-mini">
                                    ✍️ ${isMobile ? 'Ocultar firma en pantalla' : 'Agregar firma en pantalla (opcional)'}
                                </button>
                                <span id="lrd-sig-badge" style="display:${firmaPrevia ? 'inline-flex' : 'none'};background:#dcfce7;color:#166534;border:1px solid #86efac;border-radius:999px;padding:2px 8px;font-size:0.72rem;font-weight:700;">
                                    ✓ Firma capturada
                                </span>
                                <button type="button" id="lrd-btn-preview-card" class="lrd-btn-mini" style="display:${firmaPrevia ? 'inline-flex' : 'none'};background:#e0f2fe;color:#075985;border-color:#bae6fd;">
                                    👁️ Ver tarjeta PNG
                                </button>
                            </div>
                            <button type="button" id="lrd-btn-clear-sig" class="lrd-btn-mini" style="display:${isMobile ? 'inline-flex' : 'none'};">🗑️ Limpiar firma</button>
                        </div>

                        <div id="lrd-sig-wrap" class="lrd-sig-wrap" style="display:${isMobile ? 'block' : 'none'};">
                            <canvas id="lrd-sig-canvas" class="lrd-sig-canvas"></canvas>
                            <div style="font-size:0.71rem;color:#64748b;margin-top:4px;">Firmá con el dedo, lápiz o mouse dentro del recuadro blanco.</div>
                        </div>
                    </div>

                    <div class="lrd-card">
                        <div class="lrd-card-title">
                            <span>📲 Aviso inmediato al cliente (Motor LAMDA)</span>
                            <label id="lrd-lbl-adjuntar-firma" style="display:inline-flex;align-items:center;gap:5px;font-size:0.74rem;font-weight:700;color:#0f172a;cursor:pointer;opacity:${firmaPrevia ? '1' : '0.55'};">
                                <input type="checkbox" id="lrd-chk-adjuntar-firma" ${firmaPrevia ? 'checked' : 'disabled'} style="accent-color:#0f766e;" />
                                📎 Adjuntar constancia con firma (PNG)
                            </label>
                        </div>

                        <div class="lrd-grid-2">
                            <div id="lrd-box-wa" class="lrd-channel-box ${ctx.canales_default?.whatsapp ? 'active-wa' : ''}">
                                <label style="display:flex;align-items:center;justify-content:space-between;font-size:0.8rem;font-weight:800;color:#065f46;cursor:pointer;">
                                    <span><input type="checkbox" id="lrd-canal-wa" ${ctx.canales_default?.whatsapp ? 'checked' : ''} style="accent-color:#10b981;margin-right:5px;" /> WhatsApp (:3004)</span>
                                </label>
                                <div class="lrd-contact-list">${waHtml}</div>
                                <div style="display:grid;grid-template-columns:1.1fr 0.9fr;gap:5px;margin-top:2px;">
                                    <input type="tel" id="lrd-wa-manual" class="lrd-input" placeholder="+ Otro WhatsApp (ej: 2215551234)" style="font-size:0.75rem;padding:5px 7px;" />
                                    <input type="text" id="lrd-wa-manual-nombre" class="lrd-input" placeholder="Nombre (opcional)" style="font-size:0.75rem;padding:5px 7px;" />
                                </div>
                            </div>

                            <div id="lrd-box-em" class="lrd-channel-box ${ctx.canales_default?.email ? 'active-em' : ''}">
                                <label style="display:flex;align-items:center;justify-content:space-between;font-size:0.8rem;font-weight:800;color:#3730a3;cursor:pointer;">
                                    <span><input type="checkbox" id="lrd-canal-em" ${ctx.canales_default?.email ? 'checked' : ''} style="accent-color:#6366f1;margin-right:5px;" /> Email SMTP</span>
                                </label>
                                <div class="lrd-contact-list">${emHtml}</div>
                                <input type="email" id="lrd-em-manual" class="lrd-input" placeholder="+ Otro Email manual" style="font-size:0.75rem;padding:5px 7px;margin-top:2px;" />
                            </div>
                        </div>

                        ${c.bunker_id ? `
                        <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.73rem;color:#475569;margin-top:7px;cursor:pointer;">
                            <input type="checkbox" id="lrd-guardar-manual" checked style="accent-color:#0f766e;" />
                            💾 Guardar destinatario manual en ficha Búnker (activar "Notificar entregas")
                        </label>` : ''}

                        <div id="lrd-wrap-asunto" style="margin-top:8px;display:${ctx.canales_default?.email ? 'block' : 'none'};">
                            <label class="lrd-label" for="lrd-asunto-email">Asunto Email</label>
                            <input type="text" id="lrd-asunto-email" class="lrd-input" value="${esc(ctx.asunto_default)}" />
                        </div>

                        <div style="margin-top:8px;">
                            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
                                <label class="lrd-label" for="lrd-msg-preview" style="margin:0;">Vista previa editable del mensaje</label>
                                <button type="button" id="lrd-btn-reset-msg" class="lrd-btn-mini" style="display:none;">↺ Restablecer texto</button>
                            </div>
                            <textarea id="lrd-msg-preview" rows="3" class="lrd-textarea">${esc(ctx.mensaje_default)}</textarea>
                        </div>
                    </div>

                    <div id="lrd-feedback" class="lrd-feedback"></div>
                </div>

                <div class="lrd-footer">
                    <button type="button" id="lrd-btn-cancel" class="lrd-btn-sec">Cancelar</button>
                    <div style="display:flex;gap:8px;flex-wrap:wrap;">
                        ${!yaEntregado ? `<button type="button" id="lrd-btn-solo-marcar" class="lrd-btn-sec">Solo marcar entregado (sin notificar)</button>` : ''}
                        <button type="button" id="lrd-btn-confirmar" class="lrd-btn-pri"></button>
                    </div>
                </div>
            </div>
        `;

        el.classList.add('visible');

        // Wiring de eventos
        document.getElementById('lrd-btn-close')?.addEventListener('click', () => { if (!_state?.enviando) cerrarModal(); });
        document.getElementById('lrd-btn-cancel')?.addEventListener('click', () => { if (!_state?.enviando) cerrarModal(); });

        // Chips de retiradores frecuentes
        document.querySelectorAll('#lrd-chips-bar .lrd-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#lrd-chips-bar .lrd-chip').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                const inpNom = document.getElementById('lrd-rec-nombre');
                const inpDni = document.getElementById('lrd-rec-dni');
                const inpObs = document.getElementById('lrd-rec-obs');

                if (btn.hasAttribute('data-chip-tercero')) {
                    _state.vinculoSeleccionado = 'Tercero / Transporte';
                    if (inpNom) { inpNom.value = ''; inpNom.focus(); }
                    if (inpDni) inpDni.value = '';
                } else {
                    const idx = parseInt(btn.getAttribute('data-chip-idx'), 10);
                    const rf = (ctx.retiradores_frecuentes || [])[idx];
                    if (rf) {
                        _state.vinculoSeleccionado = rf.vinculo || 'Retiro en Depósito';
                        if (inpNom) inpNom.value = rf.nombre || '';
                        if (inpDni && rf.dni) inpDni.value = rf.dni;
                        if (inpObs && rf.observaciones && !inpObs.value.trim()) inpObs.value = rf.observaciones;
                    }
                }
                actualizarPreviewMensaje();
            });
        });

        ['lrd-rec-nombre', 'lrd-rec-dni', 'lrd-rec-obs'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', () => actualizarPreviewMensaje());
        });

        const msgArea = document.getElementById('lrd-msg-preview');
        const btnResetMsg = document.getElementById('lrd-btn-reset-msg');
        if (msgArea) {
            msgArea.addEventListener('input', () => {
                _state.mensajeEditadoManual = true;
                if (btnResetMsg) btnResetMsg.style.display = 'inline-flex';
            });
        }
        if (btnResetMsg) {
            btnResetMsg.addEventListener('click', () => {
                _state.mensajeEditadoManual = false;
                btnResetMsg.style.display = 'none';
                actualizarPreviewMensaje();
            });
        }

        // Firma pad
        const sigWrap = document.getElementById('lrd-sig-wrap');
        const btnToggleSig = document.getElementById('lrd-btn-toggle-sig');
        const btnClearSig = document.getElementById('lrd-btn-clear-sig');
        let padInicializado = false;
        if (isMobile) {
            setTimeout(() => { inicializarPadFirma(); padInicializado = true; }, 40);
        }
        btnToggleSig?.addEventListener('click', () => {
            const visible = sigWrap.style.display !== 'none';
            if (visible) {
                sigWrap.style.display = 'none';
                if (btnClearSig) btnClearSig.style.display = 'none';
                btnToggleSig.textContent = '✍️ Agregar firma en pantalla (opcional)';
            } else {
                sigWrap.style.display = 'block';
                if (btnClearSig) btnClearSig.style.display = 'inline-flex';
                btnToggleSig.textContent = '✍️ Ocultar firma en pantalla';
                if (!padInicializado) {
                    setTimeout(() => { inicializarPadFirma(); padInicializado = true; }, 30);
                }
            }
        });
        btnClearSig?.addEventListener('click', limpiarFirmaPad);
        document.getElementById('lrd-btn-preview-card')?.addEventListener('click', previsualizarTarjetaPng);
        document.getElementById('lrd-chk-adjuntar-firma')?.addEventListener('change', () => {
            _state.adjuntoTocadoManualmente = true;
        });

        document.getElementById('lrd-canal-wa')?.addEventListener('change', actualizarCanalesVisual);
        document.getElementById('lrd-canal-em')?.addEventListener('change', actualizarCanalesVisual);
        actualizarCanalesVisual();

        document.getElementById('lrd-btn-solo-marcar')?.addEventListener('click', () => enviarAccionModal({ notificar: false }));
        document.getElementById('lrd-btn-confirmar')?.addEventListener('click', () => enviarAccionModal({ notificar: true }));
    }

    async function abrir({ presupuestoId, onConfirmado = null, modoReenvio = false } = {}) {
        const el = asegurarContenedorDom();
        el.innerHTML = `
            <div class="lrd-dialog" style="max-width:460px;padding:26px;text-align:center;">
                <div style="font-size:1.6rem;margin-bottom:8px;">🏪</div>
                <div style="font-weight:800;font-size:0.95rem;color:#0f172a;">Cargando datos del pedido #${esc(presupuestoId)}...</div>
                <div style="font-size:0.78rem;color:#64748b;margin-top:4px;">Consultando ficha de cliente, contactos y retiradores frecuentes</div>
            </div>
        `;
        el.classList.add('visible');

        try {
            const res = await fetch(`/api/produccion/retiros-deposito/${encodeURIComponent(presupuestoId)}/contexto`);
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) {
                throw new Error(json.error || 'No se pudo cargar el contexto del retiro.');
            }
            const ctx = json.data;
            _state = {
                ctx,
                onConfirmado,
                modoReenvio: Boolean(modoReenvio || ctx.presupuesto?.ya_entregado_deposito),
                enviando: false,
                hasSignature: Boolean(ctx.presupuesto?.ya_entregado_deposito && ctx.ultimo_evento_deposito?.firma_digital),
                firmaDataUrl: ctx.presupuesto?.ya_entregado_deposito ? (ctx.ultimo_evento_deposito?.firma_digital || '') : '',
                vinculoSeleccionado: ctx.ultimo_evento_deposito?.receptor_vinculo || 'Retiro en Depósito',
                mensajeEditadoManual: false,
                adjuntoTocadoManualmente: false
            };
            renderModalContenido(ctx);
        } catch (err) {
            el.innerHTML = `
                <div class="lrd-dialog" style="max-width:460px;padding:24px;text-align:center;">
                    <div style="font-size:1.6rem;margin-bottom:8px;">❌</div>
                    <div style="font-weight:800;color:#991b1b;margin-bottom:8px;">${esc(err.message)}</div>
                    <button type="button" id="lrd-err-close" class="lrd-btn-sec">Cerrar</button>
                </div>
            `;
            document.getElementById('lrd-err-close')?.addEventListener('click', cerrarModal);
        }
    }

    const AVISO_MODAL_ID = 'lamda-aviso-listo-modal-overlay';
    let _avisoState = null;

    function formatearChipAvisoListo(avisoEnviadoAt, avisoDetalle) {
        if (!avisoEnviadoAt) {
            return {
                avisado: false,
                texto: '📲 Avisar listo',
                tooltip: 'Avisar al cliente por WhatsApp que su pedido está listo para retirar'
            };
        }
        const dt = new Date(avisoEnviadoAt);
        if (isNaN(dt.getTime())) {
            return {
                avisado: true,
                texto: '✓ Avisado',
                tooltip: 'Pedido ya avisado como listo para retirar (clic para ver o reenviar)'
            };
        }
        const tzOpts = { timeZone: 'America/Argentina/Buenos_Aires' };
        const hoyKey = new Intl.DateTimeFormat('en-CA', tzOpts).format(new Date());
        const dtKey = new Intl.DateTimeFormat('en-CA', tzOpts).format(dt);
        const horaStr = new Intl.DateTimeFormat('es-AR', { ...tzOpts, hour: '2-digit', minute: '2-digit', hour12: false }).format(dt);
        const fechaCorta = new Intl.DateTimeFormat('es-AR', { ...tzOpts, day: '2-digit', month: '2-digit' }).format(dt);

        const waDests = Array.isArray(avisoDetalle?.whatsapp?.destinatarios) ? avisoDetalle.whatsapp.destinatarios : [];
        const emDests = Array.isArray(avisoDetalle?.email?.destinatarios) ? avisoDetalle.email.destinatarios : [];
        const todosDests = [...waDests, ...emDests];
        const destTxt = todosDests.length > 0 ? ` a ${todosDests.join(', ')}` : '';
        const cuandoTxt = (hoyKey === dtKey) ? `hoy a las ${horaStr}` : `el ${fechaCorta} a las ${horaStr}`;

        return {
            avisado: true,
            texto: (hoyKey === dtKey) ? `✓ Avisado ${horaStr}` : `✓ Avisado ${fechaCorta} ${horaStr}`,
            tooltip: `Avisado ${cuandoTxt}${destTxt}. Clic para ver o reenviar.`
        };
    }

    function asegurarContenedorAvisoDom() {
        inyectarEstilos();
        let el = document.getElementById(AVISO_MODAL_ID);
        if (!el) {
            el = document.createElement('div');
            el.id = AVISO_MODAL_ID;
            el.style.cssText = 'position:fixed;inset:0;z-index:21060;background:rgba(15,23,42,0.72);backdrop-filter:blur(3px);display:none;align-items:center;justify-content:center;padding:14px;font-family:Inter,Segoe UI,system-ui,-apple-system,sans-serif;color:#0f172a;box-sizing:border-box;';
            el.addEventListener('click', (ev) => {
                if (ev.target === el && _avisoState && !_avisoState.enviando) {
                    cerrarAvisoListo();
                }
            });
            document.body.appendChild(el);
        }
        return el;
    }

    function cerrarAvisoListo() {
        const el = document.getElementById(AVISO_MODAL_ID);
        if (el) el.style.display = 'none';
        _avisoState = null;
    }

    function mostrarFeedbackAviso(textoHtml, tipo = 'info') {
        const fb = document.getElementById('lal-feedback');
        if (!fb) return;
        const estilos = {
            ok: { bg: '#ecfdf5', color: '#065f46', border: '1px solid #6ee7b7' },
            warn: { bg: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d' },
            err: { bg: '#fef2f2', color: '#991b1b', border: '1px solid #fecaca' },
            info: { bg: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe' }
        };
        const st = estilos[tipo] || estilos.info;
        fb.style.display = 'block';
        fb.style.background = st.bg;
        fb.style.color = st.color;
        fb.style.border = st.border;
        fb.innerHTML = textoHtml;
    }

    function actualizarEstadoBotonAviso() {
        if (!_avisoState || _avisoState.enviando) return;
        const usarWa = Boolean(document.getElementById('lal-canal-wa')?.checked);
        const usarEm = Boolean(document.getElementById('lal-canal-em')?.checked);
        const waBox = document.getElementById('lal-box-wa');
        const emWrap = document.getElementById('lal-em-body');
        if (waBox) waBox.classList.toggle('active-wa', usarWa);
        if (emWrap) emWrap.style.display = usarEm ? 'flex' : 'none';

        const waSel = Array.from(document.querySelectorAll('.lal-chk-wa:checked')).map(i => i.value.trim()).filter(Boolean);
        const waManDigits = (document.getElementById('lal-wa-manual')?.value || '').replace(/\D/g, '');
        const waTotal = waSel.length + (waManDigits.length >= 8 ? 1 : 0);

        const emSel = Array.from(document.querySelectorAll('.lal-chk-em:checked')).map(i => i.value.trim()).filter(Boolean);
        const emMan = (document.getElementById('lal-em-manual')?.value || '').trim();
        const emManOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emMan);
        const emTotal = emSel.length + (emManOk ? 1 : 0);

        const listo = (usarWa && waTotal > 0) || (usarEm && emTotal > 0);
        const btn = document.getElementById('lal-btn-enviar');
        if (!btn) return;
        btn.disabled = !listo;
        btn.style.opacity = listo ? '1' : '0.5';
        btn.style.cursor = listo ? 'pointer' : 'not-allowed';

        const esReenvio = Boolean(_avisoState.ctx?.ya_avisado);
        const ambos = usarWa && waTotal > 0 && usarEm && emTotal > 0;
        const soloEm = (!usarWa || waTotal === 0) && usarEm && emTotal > 0;
        if (esReenvio) {
            btn.textContent = ambos ? '🔁 Reenviar (WA + Email)' : (soloEm ? '🔁 Reenviar por Email' : '🔁 Reenviar aviso');
        } else {
            btn.textContent = ambos ? '📲 Enviar aviso (WA + Email)' : (soloEm ? '📧 Enviar aviso por Email' : '📲 Enviar aviso por WhatsApp');
        }
    }

    async function enviarAccionAvisoListo() {
        if (!_avisoState || _avisoState.enviando) return;
        const ctx = _avisoState.ctx;
        const usarWa = Boolean(document.getElementById('lal-canal-wa')?.checked);
        const usarEm = Boolean(document.getElementById('lal-canal-em')?.checked);
        const waSel = Array.from(document.querySelectorAll('.lal-chk-wa:checked')).map(i => i.value.trim()).filter(Boolean);
        const waManual = (document.getElementById('lal-wa-manual')?.value || '').trim();
        const waManualNombre = (document.getElementById('lal-wa-manual-nombre')?.value || '').trim();
        if (waManual && waManual.replace(/\D/g, '').length >= 8) waSel.push(waManual);

        const emSel = Array.from(document.querySelectorAll('.lal-chk-em:checked')).map(i => i.value.trim()).filter(Boolean);
        const emManual = (document.getElementById('lal-em-manual')?.value || '').trim();
        if (emManual && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emManual)) emSel.push(emManual);

        const msgTexto = (document.getElementById('lal-msg-preview')?.value || '').trim();
        const asuntoEm = (document.getElementById('lal-asunto-email')?.value || '').trim();
        const guardarManual = Boolean(document.getElementById('lal-guardar-manual')?.checked);

        const btn = document.getElementById('lal-btn-enviar');
        _avisoState.enviando = true;
        if (btn) {
            btn.disabled = true;
            btn.style.cursor = 'wait';
            btn.textContent = '⏳ Enviando...';
        }

        try {
            const res = await fetch(`/api/produccion/retiros-deposito/${encodeURIComponent(ctx.presupuesto.id)}/avisar-listo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    canales: { whatsapp: usarWa && waSel.length > 0, email: usarEm && emSel.length > 0 },
                    destinatarios_whatsapp: waSel,
                    destinatarios_email: emSel,
                    mensaje_texto: msgTexto,
                    asunto_email: asuntoEm,
                    confirmar_reenvio: Boolean(ctx.ya_avisado),
                    guardar_contacto_manual: Boolean(guardarManual && (waManual || emManual)),
                    wa_manual_numero: waManual,
                    wa_manual_nombre: waManualNombre,
                    wa_manual_cargo: 'Retiro en Depósito',
                    email_manual: emManual
                })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) {
                throw new Error(data.error || `Error HTTP ${res.status}`);
            }

            const det = data.notificacion?.detalle || {};
            const partes = ['✅ Aviso procesado correctamente.'];
            if (det.whatsapp?.attempted) {
                partes.push(det.whatsapp.success
                    ? `• WhatsApp ${det.whatsapp.simulated ? '(Simulado Lab) ' : ''}enviado a ${det.whatsapp.destinatarios.join(', ')}`
                    : `• ❌ WhatsApp falló: ${det.whatsapp.error}`);
            }
            if (det.email?.attempted) {
                partes.push(det.email.success
                    ? `• Email ${det.email.simulated ? '(Simulado Lab) ' : ''}enviado a ${det.email.destinatarios.join(', ')}`
                    : `• ❌ Email falló: ${det.email.error}`);
            }

            const parcial = data.notificacion?.estado === 'PARCIAL';
            mostrarFeedbackAviso(partes.join('<br>'), parcial ? 'warn' : 'ok');

            if (typeof _avisoState.onEnviado === 'function') {
                Promise.resolve(_avisoState.onEnviado(data)).catch(() => {});
            }

            setTimeout(() => cerrarAvisoListo(), parcial ? 1800 : 1000);
        } catch (err) {
            mostrarFeedbackAviso(`❌ ${esc(err.message)}`, 'err');
            if (_avisoState) {
                _avisoState.enviando = false;
                actualizarEstadoBotonAviso();
            }
        }
    }

    function renderAvisoListoContenido(ctx) {
        const el = asegurarContenedorAvisoDom();
        const p = ctx.presupuesto;
        const c = ctx.cliente;
        const waList = ctx.contactos_whatsapp || [];
        const emList = ctx.contactos_email || [];
        const tieneWaActivo = waList.some(w => !w.silenciado_global && w.checked);
        const mostrarEmInicial = Boolean(ctx.canales_default?.email);

        let bannerReenvioHtml = '';
        if (ctx.ya_avisado && ctx.ultimo_aviso?.enviado_at) {
            const chipPrev = formatearChipAvisoListo(ctx.ultimo_aviso.enviado_at, ctx.ultimo_aviso.detalle);
            bannerReenvioHtml = `
                <div style="background:#fffbeb;border:1px solid #fcd34d;color:#92400e;border-radius:9px;padding:8px 11px;font-size:0.78rem;line-height:1.4;">
                    ⚠️ <strong>Ya avisado:</strong> ${esc(chipPrev.tooltip.replace(' Clic para ver o reenviar.', ''))}. Confirmá solo si necesitás reenviarlo.
                </div>
            `;
        }

        const waItemsHtml = waList.length > 0
            ? waList.map(w => `
                <label class="lrd-contact-item ${w.silenciado_global ? 'silenced' : ''}">
                    <input type="checkbox" class="lal-chk-wa" value="${esc(w.numero)}" ${w.checked ? 'checked' : ''} ${w.silenciado_global ? 'disabled' : ''} style="margin-top:2px;accent-color:#10b981;">
                    <div style="flex:1;min-width:0;">
                        <div style="font-weight:700;color:#0f172a;">
                            ${esc(w.nombre || 'Contacto')}${w.cargo ? ` <span style="color:#64748b;font-weight:600;">(${esc(w.cargo)})</span>` : ''}
                            ${w.silenciado_global ? `<span style="background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:4px;padding:0 4px;font-size:0.65rem;margin-left:4px;">🔇 Sin automáticos</span>` : ''}
                        </div>
                        <div style="color:#475569;font-size:0.72rem;">📱 ${esc(formatearTelDisplay(w.numero))}</div>
                    </div>
                </label>
            `).join('')
            : `<div style="font-size:0.75rem;color:#9a3412;background:#fff7ed;border:1px solid #fed7aa;border-radius:7px;padding:6px 8px;">Este cliente no tiene teléfono válido configurado. Cargá uno abajo para avisarle.</div>`;

        const emItemsHtml = emList.length > 0
            ? emList.map(em => `
                <label class="lrd-contact-item ${em.silenciado_global ? 'silenced' : ''}">
                    <input type="checkbox" class="lal-chk-em" value="${esc(em.email)}" ${em.checked ? 'checked' : ''} ${em.silenciado_global ? 'disabled' : ''} style="margin-top:2px;accent-color:#6366f1;">
                    <div style="flex:1;min-width:0;">
                        <div style="font-weight:700;color:#0f172a;">${esc(em.nombre || 'Correo')}${em.cargo ? ` <span style="color:#64748b;font-weight:600;">(${esc(em.cargo)})</span>` : ''}</div>
                        <div style="color:#475569;font-size:0.72rem;word-break:break-all;">📧 ${esc(em.email)}</div>
                    </div>
                </label>
            `).join('')
            : `<div style="font-size:0.74rem;color:#64748b;padding:3px 2px;">Sin correos válidos en ficha.</div>`;

        el.innerHTML = `
            <div class="lrd-dialog" style="max-width:560px;" role="dialog" aria-modal="true" aria-labelledby="lal-title">
                <div class="lrd-header" style="background:linear-gradient(135deg,#0f172a 0%,#115e59 100%);">
                    <div>
                        <h3 id="lal-title" class="lrd-title">📲 Avisar Pedido Listo para Retirar — #${esc(p.id)}</h3>
                        <div class="lrd-sub">
                            <strong>${esc(c.nombre)}</strong>
                            ${c.codigo_bunker_cliente ? `<span class="lrd-pill">${esc(c.codigo_bunker_cliente)}</span>` : ''}
                            <span class="lrd-pill">📦 ${p.cant_items} ítems (${p.total_unidades} u.)</span>
                        </div>
                    </div>
                    <button type="button" class="lrd-close" id="lal-btn-close" title="Cerrar">×</button>
                </div>

                <div class="lrd-body">
                    ${bannerReenvioHtml}

                    <div id="lal-box-wa" class="lrd-channel-box ${!mostrarEmInicial || tieneWaActivo ? 'active-wa' : ''}">
                        <label style="display:flex;align-items:center;justify-content:space-between;font-size:0.82rem;font-weight:800;color:#065f46;cursor:pointer;">
                            <span><input type="checkbox" id="lal-canal-wa" ${tieneWaActivo || !mostrarEmInicial ? 'checked' : ''} style="accent-color:#10b981;margin-right:5px;" /> WhatsApp (:3004)</span>
                        </label>
                        <div class="lrd-contact-list">${waItemsHtml}</div>
                        <div style="display:grid;grid-template-columns:1.15fr 0.85fr;gap:5px;margin-top:3px;">
                            <input type="tel" id="lal-wa-manual" class="lrd-input" placeholder="+ WhatsApp manual (ej: 2215551234)" style="font-size:0.76rem;padding:6px 8px;" />
                            <input type="text" id="lal-wa-manual-nombre" class="lrd-input" placeholder="Nombre (opcional)" style="font-size:0.76rem;padding:6px 8px;" />
                        </div>
                    </div>

                    <div class="lrd-channel-box" style="padding:8px 10px;">
                        <label style="display:flex;align-items:center;gap:6px;font-size:0.78rem;font-weight:700;color:#3730a3;cursor:pointer;">
                            <input type="checkbox" id="lal-canal-em" ${mostrarEmInicial ? 'checked' : ''} style="accent-color:#6366f1;" />
                            📧 También / enviar por Email SMTP
                        </label>
                        <div id="lal-em-body" style="display:${mostrarEmInicial ? 'flex' : 'none'};flex-direction:column;gap:6px;margin-top:6px;">
                            <div class="lrd-contact-list">${emItemsHtml}</div>
                            <input type="email" id="lal-em-manual" class="lrd-input" placeholder="+ Otro Email manual" style="font-size:0.76rem;padding:6px 8px;" />
                            <div>
                                <label class="lrd-label" for="lal-asunto-email">Asunto Email</label>
                                <input type="text" id="lal-asunto-email" class="lrd-input" value="${esc(ctx.asunto_default)}" style="font-size:0.76rem;padding:6px 8px;" />
                            </div>
                        </div>
                    </div>

                    ${c.bunker_id ? `
                    <label style="display:inline-flex;align-items:center;gap:6px;font-size:0.73rem;color:#475569;cursor:pointer;">
                        <input type="checkbox" id="lal-guardar-manual" checked style="accent-color:#0f766e;" />
                        💾 Guardar destinatario manual en ficha Búnker
                    </label>` : ''}

                    <div class="lrd-card" style="padding:10px 12px;">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                            <label class="lrd-label" for="lal-msg-preview" style="margin:0;">Vista previa editable del mensaje</label>
                            <button type="button" id="lal-btn-reset-msg" class="lrd-btn-mini" style="display:none;">↺ Restablecer</button>
                        </div>
                        <textarea id="lal-msg-preview" rows="3" class="lrd-textarea">${esc(ctx.mensaje_default)}</textarea>
                    </div>

                    <div id="lal-feedback" class="lrd-feedback"></div>
                </div>

                <div class="lrd-footer">
                    <button type="button" id="lal-btn-cancel" class="lrd-btn-sec">Cancelar</button>
                    <button type="button" id="lal-btn-enviar" class="lrd-btn-pri">📲 Enviar aviso por WhatsApp</button>
                </div>
            </div>
        `;
        el.style.display = 'flex';

        document.getElementById('lal-btn-close')?.addEventListener('click', () => { if (!_avisoState?.enviando) cerrarAvisoListo(); });
        document.getElementById('lal-btn-cancel')?.addEventListener('click', () => { if (!_avisoState?.enviando) cerrarAvisoListo(); });
        document.getElementById('lal-btn-enviar')?.addEventListener('click', enviarAccionAvisoListo);

        const msgArea = document.getElementById('lal-msg-preview');
        const btnReset = document.getElementById('lal-btn-reset-msg');
        msgArea?.addEventListener('input', () => {
            if (btnReset) btnReset.style.display = msgArea.value === ctx.mensaje_default ? 'none' : 'inline-flex';
        });
        btnReset?.addEventListener('click', () => {
            if (msgArea) msgArea.value = ctx.mensaje_default;
            btnReset.style.display = 'none';
        });
        msgArea?.addEventListener('keydown', (ev) => {
            if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
                ev.preventDefault();
                const btn = document.getElementById('lal-btn-enviar');
                if (btn && !btn.disabled) enviarAccionAvisoListo();
            }
        });

        ['lal-canal-wa', 'lal-canal-em', 'lal-wa-manual', 'lal-em-manual'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', actualizarEstadoBotonAviso);
            document.getElementById(id)?.addEventListener('change', actualizarEstadoBotonAviso);
        });
        el.querySelectorAll('.lal-chk-wa, .lal-chk-em').forEach(chk => {
            chk.addEventListener('change', actualizarEstadoBotonAviso);
        });

        actualizarEstadoBotonAviso();

        // Foco rápido en WhatsApp manual si no hay ningún número activo
        if (!tieneWaActivo) {
            setTimeout(() => document.getElementById('lal-wa-manual')?.focus(), 50);
        }
    }

    async function abrirAvisoListo({ presupuestoId, onEnviado = null } = {}) {
        const el = asegurarContenedorAvisoDom();
        el.innerHTML = `
            <div class="lrd-dialog" style="max-width:420px;padding:24px;text-align:center;">
                <div style="font-size:1.5rem;margin-bottom:8px;">📲</div>
                <div style="font-weight:800;font-size:0.94rem;color:#0f172a;">Preparando aviso del pedido #${esc(presupuestoId)}...</div>
                <div style="font-size:0.78rem;color:#64748b;margin-top:4px;">Consultando contactos de la ficha del cliente</div>
            </div>
        `;
        el.style.display = 'flex';

        try {
            const res = await fetch(`/api/produccion/retiros-deposito/${encodeURIComponent(presupuestoId)}/aviso-listo/contexto`);
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) {
                throw new Error(json.error || 'No se pudo cargar el contexto del aviso.');
            }
            _avisoState = {
                ctx: json.data,
                onEnviado,
                enviando: false
            };
            renderAvisoListoContenido(json.data);
        } catch (err) {
            el.innerHTML = `
                <div class="lrd-dialog" style="max-width:420px;padding:22px;text-align:center;">
                    <div style="font-size:1.5rem;margin-bottom:8px;">❌</div>
                    <div style="font-weight:800;color:#991b1b;margin-bottom:10px;">${esc(err.message)}</div>
                    <button type="button" id="lal-err-close" class="lrd-btn-sec">Cerrar</button>
                </div>
            `;
            document.getElementById('lal-err-close')?.addEventListener('click', cerrarAvisoListo);
        }
    }

    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
            const avisoEl = document.getElementById(AVISO_MODAL_ID);
            if (avisoEl && avisoEl.style.display === 'flex' && (!_avisoState || !_avisoState.enviando)) {
                cerrarAvisoListo();
                return;
            }
            const prev = document.getElementById(PREVIEW_ID);
            if (prev) {
                prev.remove();
                return;
            }
            const el = document.getElementById(MODAL_ID);
            if (el && el.classList.contains('visible') && (!_state || !_state.enviando)) {
                cerrarModal();
            }
        }
    });

    global.LamdaRetiroDepositoModal = {
        abrir,
        cerrar: cerrarModal,
        abrirAvisoListo,
        cerrarAvisoListo,
        formatearChipAvisoListo,
        componerTarjetaConstanciaPng
    };
})(window);
