'use strict';

(function () {
    const TOTAL_STEPS = 5;
    const STORAGE_CONTACTO_KEY = 'lamda_retiro_contacto_v1';

    const CARGOS = [
        'Titular / Dueño',
        'Encargado/a',
        'Depósito / Recepción',
        'Empleado/a',
        'Administración',
        'Mostrador',
        'Otro'
    ];

    const MOTIVOS = [
        { id: 'plaga', label: '🐛 Plaga / Bichos', valor: 'Mal estado / Plaga' },
        { id: 'mal_estado', label: '⚠️ Mal estado / Calidad', valor: 'Mal estado / Calidad' },
        { id: 'humedad', label: '💧 Humedad u Olor', valor: 'Humedad u Olor' },
        { id: 'excedente', label: '📦 Excedente de pedido', valor: 'Excedente de pedido' },
        { id: 'error_despacho', label: '🔄 Error en despacho', valor: 'Error en despacho' },
        { id: 'vencimiento', label: '⏳ Próximo a vencer', valor: 'Próximo a vencer' },
        { id: 'otro', label: '✏️ Otro motivo', valor: 'Otro motivo' }
    ];

    const TIPOS_BULTO = ['Bolsa', 'Caja', 'Paquete', 'Balde'];

    const MOTIVOS_SIN_ETIQUETA = [
        'Se borró o rompió la etiqueta',
        'Ya se abrió / trasvasó la mercadería',
        'No tiene etiqueta visible',
        'No logro identificar el número',
        'Otro motivo'
    ];

    const pathMatch = /\/checkin-retiro\/([^/?#]+)/i.exec(window.location.pathname || '');
    const hashParam = new URLSearchParams(window.location.search).get('hash');
    const HASH = (pathMatch ? pathMatch[1] : (hashParam || '')).trim();

    const state = {
        step: 1,
        editable: true,
        orden: null,
        contactosConocidos: [],
        contactoRef: '',
        celularMascara: '',
        editandoCelular: true,
        modoNuevoContacto: false,
        cargoPreset: '',
        cargoOtro: '',
        motivoBase: '',
        motivoDetalle: '',
        bultos: 1,
        tipoBulto: 'Bolsa',
        modoPeso: 'TOTAL', // 'CADA' | 'TOTAL'
        kilosInput: '',
        sinDatosEtiqueta: false,
        motivoSinEtiqChip: '',
        submitting: false,
        modoEdicionRapida: false,
        tieneCheckinPrevio: false,
        lookupTimer: null,
        lookupResult: null,
        lookupCodigoLast: '',
        qrDataCache: null,
        evidencias: [],
        evCategoria: 'defecto',
        uploadingEvidencias: 0
    };

    function $(id) { return document.getElementById(id); }

    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatCelularArg(raw) {
        const digits = String(raw || '').replace(/\D/g, '').slice(0, 13);
        if (!digits) return '';
        let d = digits;
        if (d.startsWith('549') && d.length > 3) d = d.slice(3);
        else if (d.startsWith('54') && d.length > 2) d = d.slice(2);
        if (d.startsWith('0') && d.length > 1) d = d.slice(1);
        d = d.slice(0, 11);
        if (d.startsWith('11')) {
            if (d.length <= 2) return d;
            if (d.length <= 6) return `${d.slice(0, 2)} ${d.slice(2)}`;
            return `${d.slice(0, 2)} ${d.slice(2, 6)}-${d.slice(6)}`;
        }
        if (d.length <= 3) return d;
        if (d.length <= 6) return `${d.slice(0, 3)} ${d.slice(3)}`;
        return `${d.slice(0, 3)} ${d.slice(3, 6)}-${d.slice(6)}`;
    }

    function parseNum(val) {
        const n = parseFloat(String(val || '').replace(',', '.').trim());
        return Number.isFinite(n) ? n : NaN;
    }

    function pluralUnidad(tipo, cant) {
        const t = String(tipo || 'Bolsa').toLowerCase();
        if (Number(cant) === 1) return t;
        return t.endsWith('s') ? t : `${t}s`;
    }

    function calcularKilosTotales() {
        const n = parseNum(state.kilosInput);
        if (!(n > 0)) return 0;
        const raw = (state.bultos >= 2 && state.modoPeso === 'CADA') ? (n * state.bultos) : n;
        return Math.round(raw * 100) / 100;
    }

    function getCargoFinal() {
        if (state.cargoPreset === 'Otro') {
            return String($('inp-cargo-otro')?.value || '').trim();
        }
        return state.cargoPreset;
    }

    function getMotivoFinal() {
        const det = String($('inp-motivo-detalle')?.value || '').trim();
        if (!state.motivoBase) return '';
        if (state.motivoBase === 'Otro motivo') return det;
        return det ? `${state.motivoBase} — ${det}` : state.motivoBase;
    }

    function detectarSospechaInversion() {
        const b = Number(state.bultos || 1);
        const kgRaw = parseNum(state.kilosInput);
        const kTot = calcularKilosTotales();
        if (!(b > 1 && kgRaw > 0)) return false;
        if (state.modoPeso === 'TOTAL') {
            return (b >= 4 && kgRaw <= 2) || (b >= 5 && kgRaw < b * 0.35);
        }
        return (b >= 4 && kgRaw <= 1) || (b >= 5 && kgRaw <= 1.5 && kTot <= b * 1.5);
    }

    function esDispositivoMovilUi() {
        if (typeof window === 'undefined') return false;
        const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        return window.innerWidth < 768 || (coarse && window.innerWidth < 1024);
    }

    function actualizarLabelQrDispositivo() {
        const esMovil = esDispositivoMovilUi();
        const bannerBtn = $('btn-pc-qr-banner');
        if (bannerBtn) {
            bannerBtn.textContent = esMovil
                ? '📱 Abrir en otro celular (QR)'
                : '📱 ¿Estás en la PC? Pasar al celular (QR)';
        }
    }

    function validarPaso(num) {
        if (num === 1) {
            const nom = String($('inp-nombre')?.value || '').trim();
            const ape = String($('inp-apellido')?.value || '').trim();
            const cargo = getCargoFinal();
            const celDigits = String($('inp-celular')?.value || '').replace(/\D/g, '');
            const celOk = (Boolean(state.contactoRef) && !state.editandoCelular) || celDigits.length >= 8;
            return nom.length >= 2 && ape.length >= 2 && cargo.length >= 2 && celOk;
        }
        if (num === 2) {
            const prod = String($('inp-producto')?.value || '').trim();
            const mot = getMotivoFinal();
            return prod.length >= 2 && mot.length >= 3;
        }
        if (num === 3) {
            return Number(state.bultos) >= 1 && calcularKilosTotales() > 0;
        }
        if (num === 4) {
            const cod = String($('inp-cod-articulo')?.value || '').trim();
            const lote = String($('inp-num-lote')?.value || '').trim();
            if (!state.sinDatosEtiqueta && cod.length >= 1 && lote.length >= 1) return true;
            if (!state.sinDatosEtiqueta) return false;
            const motSin = String($('inp-motivo-sin-etiqueta')?.value || '').trim();
            return motSin.length >= 3;
        }
        if (num === 5) {
            return !state.submitting && state.uploadingEvidencias === 0;
        }
        return false;
    }

    function validarTodosLosPasos() {
        return validarPaso(1) && validarPaso(2) && validarPaso(3) && validarPaso(4) && validarPaso(5);
    }

    function validarPasoActual() {
        return state.modoEdicionRapida ? validarTodosLosPasos() : validarPaso(state.step);
    }

    function renderCelularPaso1() {
        const lockedBox = $('celular-registrado-box');
        const inpCel = $('inp-celular');
        const lblMask = $('lbl-celular-mascara');
        if (!lockedBox || !inpCel) return;

        const usarLocked = Boolean(state.contactoRef) && !state.editandoCelular;
        lockedBox.classList.toggle('hidden', !usarLocked);
        inpCel.classList.toggle('hidden', usarLocked);
        if (usarLocked && lblMask) {
            lblMask.textContent = state.celularMascara || '••• ****';
        }
    }

    function aplicarContactoConocido(c, { enfocarFaltante = true } = {}) {
        if (!c) return;
        state.contactoRef = c.contacto_ref || '';
        state.celularMascara = c.celular_mascara || '';
        state.editandoCelular = !state.contactoRef;
        state.modoNuevoContacto = false;

        if ($('inp-nombre')) $('inp-nombre').value = c.nombre || '';
        if ($('inp-apellido')) $('inp-apellido').value = c.apellido || '';
        if ($('inp-celular')) $('inp-celular').value = '';

        const cargoInit = c.cargo || '';
        if (cargoInit) {
            if (CARGOS.includes(cargoInit) && cargoInit !== 'Otro') {
                state.cargoPreset = cargoInit;
                if ($('inp-cargo-otro')) {
                    $('inp-cargo-otro').value = '';
                    $('inp-cargo-otro').classList.add('hidden');
                }
            } else {
                state.cargoPreset = 'Otro';
                if ($('inp-cargo-otro')) {
                    $('inp-cargo-otro').value = cargoInit;
                    $('inp-cargo-otro').classList.remove('hidden');
                }
            }
        } else {
            state.cargoPreset = '';
            if ($('inp-cargo-otro')) {
                $('inp-cargo-otro').value = '';
                $('inp-cargo-otro').classList.add('hidden');
            }
        }

        const hintEl = $('contacto-enriquecer-hint');
        if (hintEl) {
            hintEl.classList.toggle('hidden', !(c.incompleto || !c.nombre || !c.apellido || !cargoInit));
        }
        $('contactos-nombre-dropdown')?.classList.add('hidden');

        renderContactosConocidos();
        renderChipsCargos();
        renderCelularPaso1();
        actualizarUI();

        if (enfocarFaltante) {
            if (!c.nombre) $('inp-nombre')?.focus();
            else if (!c.apellido) $('inp-apellido')?.focus();
        }
    }

    function activarModoNuevoContacto({ limpiarNombre = true } = {}) {
        state.contactoRef = '';
        state.celularMascara = '';
        state.editandoCelular = true;
        state.modoNuevoContacto = true;

        if (limpiarNombre && $('inp-nombre')) $('inp-nombre').value = '';
        if ($('inp-apellido')) $('inp-apellido').value = '';
        if ($('inp-celular')) $('inp-celular').value = '';
        state.cargoPreset = '';
        if ($('inp-cargo-otro')) {
            $('inp-cargo-otro').value = '';
            $('inp-cargo-otro').classList.add('hidden');
        }
        $('contacto-enriquecer-hint')?.classList.add('hidden');
        $('contactos-nombre-dropdown')?.classList.add('hidden');

        renderContactosConocidos();
        renderChipsCargos();
        renderCelularPaso1();
        actualizarUI();
        if (limpiarNombre) $('inp-nombre')?.focus();
    }

    function renderContactosConocidos() {
        const box = $('contactos-conocidos-box');
        const chipsEl = $('contactos-conocidos-chips');
        if (!box || !chipsEl) return;

        const lista = Array.isArray(state.contactosConocidos) ? state.contactosConocidos : [];
        if (lista.length === 0) {
            box.classList.add('hidden');
            return;
        }

        box.classList.remove('hidden');
        const chipsHtml = lista.map(c => {
            const activo = state.contactoRef && state.contactoRef === c.contacto_ref && !state.modoNuevoContacto;
            const ico = c.es_linea_empresa ? '🏪' : '👤';
            return `<button type="button" class="ret-contact-chip ${activo ? 'active' : ''}" data-cref="${esc(c.contacto_ref)}">${ico} ${esc(c.label)} <span class="ret-chip-mask">· ${esc(c.celular_mascara)}</span></button>`;
        }).join('');
        const nuevoBtnHtml = `<button type="button" id="btn-contacto-nuevo" class="ret-contact-chip new-btn ${state.modoNuevoContacto ? 'active' : ''}">➕ Otra persona / Nuevo</button>`;
        chipsEl.innerHTML = chipsHtml + nuevoBtnHtml;

        chipsEl.querySelectorAll('[data-cref]').forEach(btn => {
            btn.onclick = () => {
                const ref = btn.getAttribute('data-cref');
                const found = lista.find(x => x.contacto_ref === ref);
                if (found) aplicarContactoConocido(found);
            };
        });
        const btnNuevo = $('btn-contacto-nuevo');
        if (btnNuevo) {
            btnNuevo.onclick = () => activarModoNuevoContacto({ limpiarNombre: true });
        }
    }

    function mostrarDropdownNombresContacto(queryRaw) {
        const dd = $('contactos-nombre-dropdown');
        if (!dd) return;
        const q = String(queryRaw || '').trim().toLowerCase();
        const lista = Array.isArray(state.contactosConocidos) ? state.contactosConocidos : [];
        if (q.length < 2 || lista.length === 0 || state.modoNuevoContacto) {
            dd.classList.add('hidden');
            return;
        }
        const matches = lista.filter(c => {
            const hay = `${c.nombre} ${c.apellido} ${c.label}`.toLowerCase();
            return hay.includes(q) && c.contacto_ref !== state.contactoRef;
        });
        if (matches.length === 0) {
            dd.classList.add('hidden');
            return;
        }
        dd.innerHTML = `
            <div class="ret-dropdown-head">
                <span>Contactos guardados del local</span>
                <button type="button" id="btn-close-contact-dd" class="ret-dropdown-close" aria-label="Cerrar">✕</button>
            </div>
            ${matches.map(c => `
                <div class="ret-dropdown-item" data-dd-cref="${esc(c.contacto_ref)}">
                    ${c.es_linea_empresa ? '🏪' : '👤'} ${esc(c.label)}
                    <span style="color:#64748b; font-size:0.78rem;">${c.cargo_display ? `· ${esc(c.cargo_display)}` : ''} · ${esc(c.celular_mascara)}</span>
                </div>
            `).join('')}
        `;
        dd.classList.remove('hidden');
        $('btn-close-contact-dd')?.addEventListener('click', (e) => {
            e.stopPropagation();
            dd.classList.add('hidden');
        });
        dd.querySelectorAll('[data-dd-cref]').forEach(el => {
            el.onclick = () => {
                const ref = el.getAttribute('data-dd-cref');
                const found = lista.find(x => x.contacto_ref === ref);
                if (found) aplicarContactoConocido(found);
            };
        });
    }

    function renderChipsCargos() {
        const box = $('cargo-chips');
        if (!box) return;
        box.innerHTML = CARGOS.map(c => `
            <button type="button" class="ret-chip ${state.cargoPreset === c ? 'active' : ''}" data-cargo="${esc(c)}">${esc(c)}</button>
        `).join('');
        box.querySelectorAll('button').forEach(btn => {
            btn.onclick = () => {
                state.cargoPreset = btn.getAttribute('data-cargo');
                $('inp-cargo-otro').classList.toggle('hidden', state.cargoPreset !== 'Otro');
                if (state.cargoPreset === 'Otro') $('inp-cargo-otro').focus();
                renderChipsCargos();
                actualizarUI();
            };
        });
    }

    function renderChipsMotivos() {
        const box = $('motivo-chips');
        if (!box) return;
        box.innerHTML = MOTIVOS.map(m => `
            <button type="button" class="ret-chip ${state.motivoBase === m.valor ? 'active' : ''}" data-motivo="${esc(m.valor)}">${esc(m.label)}</button>
        `).join('');
        box.querySelectorAll('button').forEach(btn => {
            btn.onclick = () => {
                state.motivoBase = btn.getAttribute('data-motivo');
                if (state.motivoBase === 'Otro motivo') $('inp-motivo-detalle').focus();
                renderChipsMotivos();
                actualizarUI();
            };
        });
    }

    function renderPaso3() {
        const boxTipos = $('tipo-bulto-chips');
        if (boxTipos) {
            boxTipos.innerHTML = TIPOS_BULTO.map(tb => `
                <button type="button" class="ret-chip ${state.tipoBulto === tb ? 'active' : ''}" data-tb="${esc(tb)}">${esc(tb)}</button>
            `).join('');
            boxTipos.querySelectorAll('button').forEach(btn => {
                btn.onclick = () => {
                    state.tipoBulto = btn.getAttribute('data-tb');
                    renderPaso3();
                    actualizarUI();
                };
            });
        }

        $('inp-bultos').value = String(state.bultos);
        $('lbl-bultos-unidad').textContent = pluralUnidad(state.tipoBulto, state.bultos);

        const multi = state.bultos >= 2;
        $('modo-peso-wrap').classList.toggle('hidden', !multi);
        $('btn-modo-cada').classList.toggle('active', state.modoPeso === 'CADA');
        $('btn-modo-total').classList.toggle('active', state.modoPeso === 'TOTAL');

        const uni = state.tipoBulto.toLowerCase();
        $('lbl-peso-titulo').textContent = !multi
            ? `2) ¿Cuánto pesa esa ${uni} (en kg)?`
            : (state.modoPeso === 'CADA'
                ? `2) ¿Cuánto pesa CADA ${uni} (en kg)?`
                : `2) ¿Cuánto pesan los ${state.bultos} envases EN TOTAL (en kg)?`);

        const pesosComunes = [1, 2, 5, 10, 20];
        const boxPesos = $('peso-rapido-chips');
        boxPesos.innerHTML = pesosComunes.map(p => `
            <button type="button" class="ret-chip ${parseNum(state.kilosInput) === p ? 'active' : ''}" data-kg="${p}">${p} kg</button>
        `).join('');
        boxPesos.querySelectorAll('button').forEach(btn => {
            btn.onclick = () => {
                state.kilosInput = btn.getAttribute('data-kg');
                $('inp-kilos').value = state.kilosInput;
                renderPaso3();
                actualizarUI();
            };
        });

        const totalKg = calcularKilosTotales();
        const prod = String($('inp-producto')?.value || '').trim() || 'mercadería';
        const resumenEl = $('resumen-envases-live');
        if (totalKg > 0) {
            const detalleModo = (multi && state.modoPeso === 'CADA')
                ? ` (${parseNum(state.kilosInput)} kg c/u)`
                : '';
            resumenEl.innerHTML = `El chofer va a retirar: <strong>${state.bultos} ${esc(pluralUnidad(state.tipoBulto, state.bultos))}</strong> de <strong>${esc(prod)}</strong> — <strong>${totalKg} kg totales</strong>${esc(detalleModo)}.`;
        } else {
            resumenEl.textContent = `Indicá cuántos kilos pesa para completar este paso.`;
        }

        const sospecha = detectarSospechaInversion();
        const warnBox = $('guardia-inversion-box');
        warnBox.classList.toggle('hidden', !sospecha);
        if (sospecha) {
            const kgRaw = parseNum(state.kilosInput);
            const invBultos = Math.max(1, Math.round(kgRaw));
            const invUni = pluralUnidad(state.tipoBulto, invBultos);
            const curUni = pluralUnidad(state.tipoBulto, state.bultos);
            $('guardia-inversion-texto').textContent = state.modoPeso === 'TOTAL'
                ? `¿Seguro son ${state.bultos} ${curUni} que pesan ${kgRaw} kg en total, o es ${invBultos} ${invUni} de ${state.bultos} kg?`
                : `Cargaste ${state.bultos} ${curUni} de ${kgRaw} kg c/u (${totalKg} kg totales). ¿Seguro no es ${invBultos} ${invUni} de ${state.bultos} kg?`;
        }
    }

    function renderChipsSinEtiqueta() {
        const box = $('motivo-sin-etiqueta-chips');
        if (!box) return;
        box.innerHTML = MOTIVOS_SIN_ETIQUETA.map(m => `
            <button type="button" class="ret-chip ${state.motivoSinEtiqChip === m ? 'active' : ''}" data-ms="${esc(m)}">${esc(m)}</button>
        `).join('');
        box.querySelectorAll('button').forEach(btn => {
            btn.onclick = () => {
                const v = btn.getAttribute('data-ms');
                state.motivoSinEtiqChip = v;
                if (v !== 'Otro motivo') {
                    $('inp-motivo-sin-etiqueta').value = v;
                } else {
                    $('inp-motivo-sin-etiqueta').value = '';
                    $('inp-motivo-sin-etiqueta').focus();
                }
                renderChipsSinEtiqueta();
                actualizarUI();
            };
        });
    }

    function renderResumenFinal(targetEl) {
        if (!targetEl) return;
        const nomCompleto = [
            String($('inp-nombre')?.value || '').trim(),
            String($('inp-apellido')?.value || '').trim()
        ].filter(Boolean).join(' ');
        const cargo = getCargoFinal();
        const celMostrar = (!state.editandoCelular && state.contactoRef && state.celularMascara)
            ? state.celularMascara
            : String($('inp-celular')?.value || '').trim();
        const prod = String($('inp-producto')?.value || '').trim();
        const mot = getMotivoFinal();
        const totalKg = calcularKilosTotales();
        const envaseTxt = `${state.bultos} ${pluralUnidad(state.tipoBulto, state.bultos)} · ${totalKg} kg totales`;
        const cod = String($('inp-cod-articulo')?.value || '').trim();
        const lote = String($('inp-num-lote')?.value || '').trim();
        const motSin = String($('inp-motivo-sin-etiqueta')?.value || '').trim();
        let etiqTxt = '';
        if (!state.sinDatosEtiqueta && cod && lote) {
            etiqTxt = `Art. ${cod} · Lote ${lote}`;
        } else if (cod || lote) {
            const partes = [cod ? `Art. ${cod}` : null, lote ? `Lote ${lote}` : null].filter(Boolean).join(' · ');
            etiqTxt = `${partes} (Incompleto: ${motSin || 'Sin dato'})`;
        } else {
            etiqTxt = `Sin etiqueta completa (${motSin || 'No especificado'})`;
        }
        const artMatch = state.lookupResult && state.lookupResult.found ? state.lookupResult : null;

        targetEl.innerHTML = `
            <div class="ret-summary-row"><span class="ret-summary-k">Preparó</span><span class="ret-summary-v">${esc(nomCompleto)} (${esc(cargo)})</span></div>
            <div class="ret-summary-row"><span class="ret-summary-k">Celular</span><span class="ret-summary-v">${esc(celMostrar)}</span></div>
            <div class="ret-summary-row"><span class="ret-summary-k">Producto</span><span class="ret-summary-v">${esc(prod)}</span></div>
            ${artMatch ? `<div class="ret-summary-row"><span class="ret-summary-k">Art. detectado</span><span class="ret-summary-v" style="color:#065f46;">[${esc(artMatch.articulo_numero)}] ${esc(artMatch.descripcion)}</span></div>` : ''}
            <div class="ret-summary-row"><span class="ret-summary-k">Motivo</span><span class="ret-summary-v">${esc(mot)}</span></div>
            <div class="ret-summary-row"><span class="ret-summary-k">Cantidad</span><span class="ret-summary-v">${esc(envaseTxt)}</span></div>
            <div class="ret-summary-row"><span class="ret-summary-k">Art. y Lote</span><span class="ret-summary-v">${esc(etiqTxt)}</span></div>
            ${state.evidencias.length > 0 ? `<div class="ret-summary-row"><span class="ret-summary-k">Evidencia</span><span class="ret-summary-v">📎 ${state.evidencias.filter(e => e.tipo_media === 'foto').length} foto(s) · ${state.evidencias.filter(e => e.tipo_media === 'video').length} video</span></div>` : ''}
        `;
    }

    const EV_CATEGORIAS = [
        { id: 'defecto', label: '🐛 Defecto / Producto' },
        { id: 'etiqueta_lote', label: '🏷️ Etiqueta / Lote' },
        { id: 'envase', label: '📦 Envase' }
    ];

    function renderEvidenciasStep5() {
        const catsEl = $('ev-cat-chips');
        if (catsEl) {
            catsEl.innerHTML = EV_CATEGORIAS.map(c => `
                <button type="button" class="ret-ev-cat-chip ${state.evCategoria === c.id ? 'active' : ''}" data-cat="${c.id}">${esc(c.label)}</button>
            `).join('');
            catsEl.querySelectorAll('button').forEach(btn => {
                btn.onclick = () => {
                    state.evCategoria = btn.getAttribute('data-cat');
                    renderEvidenciasStep5();
                };
            });
        }

        const fotos = state.evidencias.filter(e => e.tipo_media === 'foto');
        const videos = state.evidencias.filter(e => e.tipo_media === 'video');
        if ($('ev-cnt-fotos')) $('ev-cnt-fotos').textContent = String(fotos.length);
        if ($('ev-cnt-fotos-desk')) $('ev-cnt-fotos-desk').textContent = String(fotos.length);
        if ($('ev-cnt-videos')) $('ev-cnt-videos').textContent = String(videos.length);
        if ($('ev-cnt-videos-desk')) $('ev-cnt-videos-desk').textContent = String(videos.length);
        const fotoDisabled = fotos.length >= 4 || state.uploadingEvidencias > 0;
        const vidDisabled = videos.length >= 1 || state.uploadingEvidencias > 0;
        $('lbl-btn-ev-foto-cam')?.classList.toggle('disabled', fotoDisabled);
        $('lbl-btn-ev-foto-gal')?.classList.toggle('disabled', fotoDisabled);
        $('lbl-btn-ev-video-cam')?.classList.toggle('disabled', vidDisabled);
        $('lbl-btn-ev-video-gal')?.classList.toggle('disabled', vidDisabled);

        const tipEl = $('ev-sub-tip');
        if (tipEl) {
            const motTxt = `${state.motivoBase || ''} ${$('inp-motivo-detalle')?.value || ''}`.toLowerCase();
            if (/plaga|bicho|mal estado|humedad|olor|envase/.test(motTxt)) {
                tipEl.textContent = 'Recomendado si lo tenés a mano: 1 foto del producto/bulto, 1 foto de la etiqueta del lote y opcional 1 video corto de hasta 15 seg.';
            } else {
                tipEl.textContent = 'Sumá fotos del producto o etiqueta, o un video corto de hasta 15 seg para agilizar la revisión.';
            }
        }

        const gal = $('ev-gallery-list');
        if (!gal) return;
        gal.innerHTML = state.evidencias.map(ev => {
            const urlFile = `/api/public/retiro/${encodeURIComponent(HASH)}/evidencia/${encodeURIComponent(ev.evidencia_uid)}`;
            const urlPoster = `/api/public/retiro/${encodeURIComponent(HASH)}/evidencia/${encodeURIComponent(ev.evidencia_uid)}/poster`;
            const mediaHtml = ev.tipo_media === 'video'
                ? `<video controls playsinline preload="metadata" poster="${esc(urlPoster)}" src="${esc(urlFile)}"></video>`
                : `<img src="${esc(urlFile)}" alt="Foto evidencia">`;
            const metaTxt = ev.tipo_media === 'video'
                ? `🎥 ${ev.duration_sec || 0}s${ev.recortado_max_sec ? ' (15s)' : ''}`
                : `📷 ${ev.categoria === 'etiqueta_lote' ? 'Etiqueta' : (ev.categoria === 'envase' ? 'Envase' : 'Producto')}`;
            return `
                <div class="ret-ev-item">
                    ${mediaHtml}
                    <button type="button" class="ret-ev-del" data-del-uid="${esc(ev.evidencia_uid)}" title="Quitar">✕</button>
                    <div class="ret-ev-item-meta">${esc(metaTxt)}</div>
                </div>
            `;
        }).join('');

        gal.querySelectorAll('[data-del-uid]').forEach(btn => {
            btn.onclick = async () => {
                const uid = btn.getAttribute('data-del-uid');
                try {
                    const res = await fetch(`/api/public/retiro/${encodeURIComponent(HASH)}/evidencia/${encodeURIComponent(uid)}`, { method: 'DELETE' });
                    if (res.ok) {
                        state.evidencias = state.evidencias.filter(x => x.evidencia_uid !== uid);
                        renderEvidenciasStep5();
                        renderResumenFinal($('resumen-final-card'));
                    }
                } catch (_) {}
            };
        });
    }

    function leerDuracionVideoLocal(file) {
        return new Promise((resolve) => {
            try {
                const url = URL.createObjectURL(file);
                const v = document.createElement('video');
                v.preload = 'metadata';
                v.onloadedmetadata = () => {
                    const d = Number(v.duration || 0);
                    URL.revokeObjectURL(url);
                    resolve(Number.isFinite(d) ? d : 0);
                };
                v.onerror = () => {
                    URL.revokeObjectURL(url);
                    resolve(0);
                };
                v.src = url;
            } catch (_) {
                resolve(0);
            }
        });
    }

    function mostrarAvisoEvidencia(msg) {
        const box = $('ev-notice-inline');
        if (!box) return;
        if (!msg) {
            box.classList.add('hidden');
            box.textContent = '';
            return;
        }
        box.textContent = msg;
        box.classList.remove('hidden');
    }

    function subirArchivoEvidenciaPublica(file) {
        return new Promise((resolve) => {
            state.uploadingEvidencias += 1;
            const progBox = $('ev-upload-status');
            const progTxt = $('ev-upload-text');
            const progBar = $('ev-upload-bar');
            progBox?.classList.remove('hidden');
            if (progTxt) progTxt.textContent = `Subiendo ${file.name}...`;
            if (progBar) progBar.style.width = '5%';
            renderEvidenciasStep5();
            actualizarUI();

            const fd = new FormData();
            fd.append('archivo', file);
            fd.append('categoria', state.evCategoria || 'defecto');
            const artSug = state.lookupResult?.found ? state.lookupResult.articulo_numero : '';
            const codInf = String($('inp-cod-articulo')?.value || '').trim();
            const loteInf = String($('inp-num-lote')?.value || '').trim();
            if (artSug || codInf) fd.append('articulo_numero', artSug || codInf);
            if (loteInf) fd.append('numero_lote', loteInf);

            const xhr = new XMLHttpRequest();
            xhr.open('POST', `/api/public/retiro/${encodeURIComponent(HASH)}/evidencia`, true);
            xhr.upload.onprogress = (ev) => {
                if (ev.lengthComputable && progBar) {
                    const pct = Math.min(95, Math.max(8, Math.round((ev.loaded / ev.total) * 100)));
                    progBar.style.width = `${pct}%`;
                    if (progTxt) progTxt.textContent = pct >= 95 ? 'Procesando archivo en servidor...' : `Subiendo... ${pct}%`;
                }
            };
            xhr.onload = () => {
                state.uploadingEvidencias = Math.max(0, state.uploadingEvidencias - 1);
                if (state.uploadingEvidencias === 0) progBox?.classList.add('hidden');
                try {
                    const json = JSON.parse(xhr.responseText || '{}');
                    if (xhr.status >= 200 && xhr.status < 300 && json.success && json.evidencia) {
                        state.evidencias.push(json.evidencia);
                        if (json.evidencia.recortado_max_sec) {
                            mostrarAvisoEvidencia('El video superaba los 15 seg y fue recortado automáticamente a los primeros 15 segundos.');
                        }
                    } else {
                        mostrarAvisoEvidencia(json.error || 'No se pudo subir el archivo.');
                    }
                } catch (_) {
                    mostrarAvisoEvidencia('Error procesando respuesta del servidor.');
                }
                renderEvidenciasStep5();
                renderResumenFinal($('resumen-final-card'));
                actualizarUI();
                resolve();
            };
            xhr.onerror = () => {
                state.uploadingEvidencias = Math.max(0, state.uploadingEvidencias - 1);
                if (state.uploadingEvidencias === 0) progBox?.classList.add('hidden');
                mostrarAvisoEvidencia('Error de conexión al subir la evidencia. Podés reintentar o confirmar igual sin subir archivos.');
                renderEvidenciasStep5();
                actualizarUI();
                resolve();
            };
            xhr.send(fd);
        });
    }

    async function buscarArticuloPorCodigo(codigoRaw) {
        const clean = String(codigoRaw || '').trim();
        const box = $('box-lookup-articulo');
        if (!box) return;
        if (clean.length < 2) {
            state.lookupResult = null;
            state.lookupCodigoLast = '';
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }
        if (clean === state.lookupCodigoLast && state.lookupResult) return;

        box.classList.remove('hidden', 'ret-lookup-ok', 'ret-lookup-miss');
        box.innerHTML = `<span style="color:#64748b;">Buscando código <strong>${esc(clean)}</strong>...</span>`;
        try {
            const res = await fetch(`/api/public/retiro/${encodeURIComponent(HASH)}/buscar-articulo?codigo=${encodeURIComponent(clean)}`);
            const data = await res.json();
            if (String($('inp-cod-articulo')?.value || '').trim() !== clean) return;
            state.lookupCodigoLast = clean;
            state.lookupResult = data;

            if (data.success && data.found) {
                box.classList.add('ret-lookup-ok');
                const prodActual = String($('inp-producto')?.value || '').trim().toLowerCase();
                const showApplyBtn = !prodActual || prodActual !== String(data.descripcion || '').trim().toLowerCase();
                box.innerHTML = `
                    <div class="ret-lookup-title">✅ Artículo encontrado: [${esc(data.articulo_numero)}] ${esc(data.descripcion)}</div>
                    <div>Verificá que sea la mercadería que devolvés. Si ves otro producto distinto, revisá el código ingresado.</div>
                    ${showApplyBtn ? `<button type="button" id="btn-usar-desc-lookup" class="ret-lookup-apply">Usar "${esc(data.descripcion)}"</button>` : ''}
                `;
                const btnUsar = $('btn-usar-desc-lookup');
                if (btnUsar) {
                    btnUsar.onclick = () => {
                        $('inp-producto').value = data.descripcion;
                        btnUsar.remove();
                    };
                }
            } else if (clean.length >= 3) {
                box.classList.add('ret-lookup-miss');
                box.innerHTML = `
                    <div class="ret-lookup-title">ℹ️ No encontramos un artículo exacto con "${esc(clean)}"</div>
                    <div>Revisá si hay algún número mal tipeado. Si así figura en tu etiqueta, podés continuar igual sin problema.</div>
                `;
            } else {
                box.classList.add('hidden');
            }
        } catch (_) {
            box.classList.add('hidden');
        }
    }

    async function abrirModalQrCelular() {
        const modal = $('modal-qr-handoff');
        const stage = $('qr-handoff-stage');
        if (!modal || !stage) return;
        modal.classList.remove('hidden');

        if (!state.qrDataCache) {
            stage.innerHTML = `<div class="ret-spinner"></div><p class="ret-muted" style="margin:8px 0 0; font-size:0.82rem;">Generando QR...</p>`;
            try {
                const res = await fetch(`/api/public/retiro/${encodeURIComponent(HASH)}/qr`);
                const data = await res.json();
                if (!res.ok || !data.success || !data.qr_data_url) {
                    throw new Error(data.error || 'No se pudo generar el QR');
                }
                state.qrDataCache = data;
            } catch (err) {
                stage.innerHTML = `<div style="color:#b91c1c; font-weight:700; font-size:0.85rem;">${esc(err.message)}</div>`;
                return;
            }
        }

        stage.innerHTML = `<img id="qr-handoff-img" src="${esc(state.qrDataCache.qr_data_url)}" alt="QR Check-in Retiro" />`;
    }

    function actualizarAccionesCompletada() {
        const btnRotulo = $('btn-descargar-rotulo');
        if (btnRotulo) {
            btnRotulo.href = `/api/public/retiro/${encodeURIComponent(HASH)}/rotulo-pdf`;
        }
        const btnWa = $('btn-avisar-wa-lamda');
        if (btnWa) {
            const waNum = String(state.orden?.whatsapp_empresa || '5492216615746').replace(/\D/g, '') || '5492216615746';
            const idOrd = state.orden?.id_orden || '';
            const cliNom = state.orden?.cliente_nombre || '';
            const prod = String($('inp-producto')?.value || '').trim();
            const totalKg = calcularKilosTotales();
            const txt = `Hola LAMDA! Dejé cargado y separado el retiro #RT-${idOrd}${cliNom ? ` (${cliNom})` : ''}: ${state.bultos} ${pluralUnidad(state.tipoBulto, state.bultos)} · ${totalKg} kg de ${prod}.`;
            btnWa.href = `https://wa.me/${waNum}?text=${encodeURIComponent(txt)}`;
        }
    }

    function actualizarResumenesAcordeon() {
        const nomCompleto = [
            String($('inp-nombre')?.value || '').trim(),
            String($('inp-apellido')?.value || '').trim()
        ].filter(Boolean).join(' ');
        const cargo = getCargoFinal();
        const prod = String($('inp-producto')?.value || '').trim();
        const mot = getMotivoFinal();
        const totalKg = calcularKilosTotales();
        const cod = String($('inp-cod-articulo')?.value || '').trim();
        const lote = String($('inp-num-lote')?.value || '').trim();
        const motSin = String($('inp-motivo-sin-etiqueta')?.value || '').trim();

        if ($('acc-sum-1')) $('acc-sum-1').textContent = nomCompleto ? `${nomCompleto}${cargo ? ` (${cargo})` : ''}` : 'Sin completar';
        if ($('acc-sum-2')) $('acc-sum-2').textContent = prod ? `${prod}${mot ? ` · ${mot}` : ''}` : 'Sin completar';
        if ($('acc-sum-3')) $('acc-sum-3').textContent = totalKg > 0 ? `${state.bultos} ${pluralUnidad(state.tipoBulto, state.bultos)} · ${totalKg} kg` : 'Sin completar';
        if ($('acc-sum-4')) {
            $('acc-sum-4').textContent = (!state.sinDatosEtiqueta && cod && lote)
                ? `Art. ${cod} · Lote ${lote}`
                : (state.sinDatosEtiqueta ? `Sin códigos (${motSin || 'pendiente'})` : 'Sin completar');
        }
        if ($('acc-sum-5')) {
            const nf = state.evidencias.filter(e => e.tipo_media === 'foto').length;
            const nv = state.evidencias.filter(e => e.tipo_media === 'video').length;
            $('acc-sum-5').textContent = (nf + nv) > 0 ? `${nf} foto(s) · ${nv} video` : 'Sin archivos adjuntos';
        }
    }

    function activarModoEdicionRapida() {
        state.modoEdicionRapida = true;
        $('view-loading').classList.add('hidden');
        $('view-completada').classList.add('hidden');
        $('view-wizard').classList.remove('hidden');
        $('view-wizard').classList.add('ret-edit-all-mode');
        $('wizard-footer').classList.remove('hidden');
        $('step-badge').classList.remove('hidden');
        $('btn-abrir-qr-movil')?.classList.remove('hidden');
        document.querySelectorAll('.ret-step-panel').forEach(sec => sec.classList.remove('collapsed'));
        actualizarUI();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function actualizarUI() {
        const viewWiz = $('view-wizard');
        if (viewWiz) viewWiz.classList.toggle('ret-edit-all-mode', state.modoEdicionRapida);
        $('edit-mode-banner')?.classList.toggle('hidden', !state.modoEdicionRapida);

        if (state.modoEdicionRapida) {
            for (let i = 1; i <= TOTAL_STEPS; i++) {
                const sec = $(`step-${i}`);
                if (sec) sec.classList.remove('hidden');
            }
            $('step-badge').textContent = '✏️ Edición rápida';
            $('progress-track').classList.add('hidden');
            $('btn-step-back').classList.toggle('hidden', !state.tieneCheckinPrevio);
            renderPaso3();
            $('box-sin-etiqueta').classList.toggle('hidden', !state.sinDatosEtiqueta);
            $('btn-toggle-sin-etiqueta').classList.toggle('active', state.sinDatosEtiqueta);
            $('box-inputs-etiqueta').classList.toggle('hidden', state.sinDatosEtiqueta);
            renderEvidenciasStep5();
            actualizarResumenesAcordeon();
        } else {
            for (let i = 1; i <= TOTAL_STEPS; i++) {
                const sec = $(`step-${i}`);
                if (sec) sec.classList.toggle('hidden', i !== state.step);
            }
            $('step-badge').textContent = `Paso ${state.step} de ${TOTAL_STEPS}`;
            $('progress-track').classList.remove('hidden');
            $('progress-fill').style.width = `${(state.step / TOTAL_STEPS) * 100}%`;
            $('btn-step-back').classList.toggle('hidden', state.step === 1);

            if (state.step === 3) renderPaso3();
            if (state.step === 4) {
                $('box-sin-etiqueta').classList.toggle('hidden', !state.sinDatosEtiqueta);
                $('btn-toggle-sin-etiqueta').classList.toggle('active', state.sinDatosEtiqueta);
                $('box-inputs-etiqueta').classList.toggle('hidden', state.sinDatosEtiqueta);
            }
            if (state.step === 5) {
                renderResumenFinal($('resumen-final-card'));
                renderEvidenciasStep5();
            }
        }

        const btnNext = $('btn-next');
        btnNext.disabled = !validarPasoActual();
        if (state.modoEdicionRapida) {
            btnNext.classList.add('confirm');
            btnNext.textContent = state.uploadingEvidencias > 0
                ? 'Subiendo evidencia...'
                : (state.submitting ? 'Guardando cambios...' : '💾 Guardar cambios');
        } else if (state.step === TOTAL_STEPS) {
            btnNext.classList.add('confirm');
            btnNext.textContent = state.uploadingEvidencias > 0
                ? 'Subiendo evidencia...'
                : (state.submitting ? 'Guardando...' : '✅ Confirmar Pre-retiro');
        } else {
            btnNext.classList.remove('confirm');
            btnNext.textContent = 'Continuar →';
        }
        $('wizard-error-inline').classList.add('hidden');
    }

    function showErrorView(titulo, desc) {
        state.modoEdicionRapida = false;
        $('view-loading').classList.add('hidden');
        $('view-wizard').classList.add('hidden');
        $('view-wizard').classList.remove('ret-edit-all-mode');
        $('wizard-footer').classList.add('hidden');
        $('step-badge').classList.add('hidden');
        $('btn-abrir-qr-movil')?.classList.add('hidden');
        $('progress-track').classList.add('hidden');
        $('btn-step-back').classList.add('hidden');
        $('bloqueado-titulo').textContent = titulo;
        $('bloqueado-desc').textContent = desc;
        $('view-bloqueado').classList.remove('hidden');
    }

    function showCompletedView(editable) {
        state.modoEdicionRapida = false;
        $('view-loading').classList.add('hidden');
        $('view-wizard').classList.add('hidden');
        $('view-wizard').classList.remove('ret-edit-all-mode');
        $('wizard-footer').classList.add('hidden');
        $('step-badge').classList.add('hidden');
        $('btn-abrir-qr-movil')?.classList.add('hidden');
        $('progress-track').classList.add('hidden');
        $('btn-step-back').classList.add('hidden');
        renderResumenFinal($('comp-resumen-box'));
        actualizarAccionesCompletada();
        $('btn-modificar-enviado').classList.toggle('hidden', !editable);
        $('view-completada').classList.remove('hidden');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    async function enviarConfirmacion() {
        state.submitting = true;
        actualizarUI();

        const sinEtiqExplicito = Boolean(state.sinDatosEtiqueta);
        const cod = sinEtiqExplicito ? '' : String($('inp-cod-articulo')?.value || '').trim();
        const lote = sinEtiqExplicito ? '' : String($('inp-num-lote')?.value || '').trim();
        const sinEtiq = sinEtiqExplicito || !cod || !lote;
        const usarRef = Boolean(state.contactoRef) && !state.editandoCelular;
        const payload = {
            responsable_nombre: String($('inp-nombre')?.value || '').trim(),
            responsable_apellido: String($('inp-apellido')?.value || '').trim(),
            responsable_cargo: getCargoFinal(),
            responsable_celular: usarRef ? '' : String($('inp-celular')?.value || '').trim(),
            contacto_ref: usarRef ? state.contactoRef : null,
            descripcion_externa: String($('inp-producto')?.value || '').trim(),
            motivo: getMotivoFinal(),
            bultos: Number(state.bultos),
            tipo_bulto: state.tipoBulto,
            kilos: calcularKilosTotales(),
            codigo_articulo_informado: sinEtiq ? null : (cod || null),
            numero_lote_informado: sinEtiq ? null : (lote || null),
            sin_datos_etiqueta: sinEtiq,
            motivo_sin_etiqueta: sinEtiq ? String($('inp-motivo-sin-etiqueta')?.value || '').trim() : null
        };

        try {
            const res = await fetch(`/api/public/retiro/${encodeURIComponent(HASH)}/confirmar`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (!res.ok || !data.success) {
                throw new Error(data.error || 'No se pudo guardar el pre-retiro.');
            }

            try {
                const lsPrev = JSON.parse(localStorage.getItem(STORAGE_CONTACTO_KEY) || 'null') || {};
                localStorage.setItem(STORAGE_CONTACTO_KEY, JSON.stringify({
                    nombre: payload.responsable_nombre,
                    apellido: payload.responsable_apellido,
                    cargo: payload.responsable_cargo,
                    celular: payload.responsable_celular || (usarRef ? (lsPrev.celular || '') : ''),
                    contacto_ref: payload.contacto_ref || '',
                    celular_mascara: state.celularMascara || ''
                }));
            } catch (_) {}

            state.tieneCheckinPrevio = true;
            showCompletedView(true);
        } catch (err) {
            const errBox = $('wizard-error-inline');
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        } finally {
            state.submitting = false;
            if (!$('view-wizard').classList.contains('hidden')) {
                actualizarUI();
            }
        }
    }

    function precargarDatos(d) {
        if (d.cliente_nombre) {
            const pillRow = $('cliente-pill-row');
            const pill = $('cliente-pill');
            pill.textContent = `🏪 ${d.cliente_nombre} · Ticket #RT-${d.id_orden}`;
            pillRow.classList.remove('hidden');
        }

        state.contactosConocidos = Array.isArray(d.contactos_conocidos) ? d.contactos_conocidos : [];

        let lsData = null;
        try {
            lsData = JSON.parse(localStorage.getItem(STORAGE_CONTACTO_KEY) || 'null');
        } catch (_) {}

        $('inp-nombre').value = d.responsable_nombre || lsData?.nombre || '';
        $('inp-apellido').value = d.responsable_apellido || lsData?.apellido || '';

        const lsRefValido = lsData?.contacto_ref
            ? state.contactosConocidos.find(c => c.contacto_ref === lsData.contacto_ref)
            : null;
        if (d.responsable_contacto_ref) {
            state.contactoRef = d.responsable_contacto_ref;
            state.celularMascara = d.responsable_celular_mascara || '';
            state.editandoCelular = false;
            $('inp-celular').value = '';
        } else if (!d.responsable_celular && lsRefValido) {
            state.contactoRef = lsRefValido.contacto_ref;
            state.celularMascara = lsRefValido.celular_mascara || '';
            state.editandoCelular = false;
            $('inp-celular').value = '';
        } else {
            state.contactoRef = '';
            state.celularMascara = '';
            state.editandoCelular = true;
            $('inp-celular').value = formatCelularArg(d.responsable_celular || lsData?.celular || '');
        }

        const cargoInit = d.responsable_cargo || lsData?.cargo || '';
        if (cargoInit) {
            if (CARGOS.includes(cargoInit) && cargoInit !== 'Otro') {
                state.cargoPreset = cargoInit;
            } else {
                state.cargoPreset = 'Otro';
                $('inp-cargo-otro').value = cargoInit;
                $('inp-cargo-otro').classList.remove('hidden');
            }
        }
        renderCelularPaso1();

        const det = d.detalles || {};
        if (det.descripcion_externa) $('inp-producto').value = det.descripcion_externa;
        if (det.motivo) {
            const matchMot = MOTIVOS.find(m => det.motivo.startsWith(m.valor));
            if (matchMot) {
                state.motivoBase = matchMot.valor;
                const resto = det.motivo.slice(matchMot.valor.length).replace(/^\s*[—-]\s*/, '').trim();
                $('inp-motivo-detalle').value = resto;
            } else {
                state.motivoBase = 'Otro motivo';
                $('inp-motivo-detalle').value = det.motivo;
            }
        }
        if (det.bultos) state.bultos = Math.max(1, parseInt(det.bultos, 10) || 1);
        if (det.tipo_bulto && TIPOS_BULTO.includes(det.tipo_bulto)) state.tipoBulto = det.tipo_bulto;
        if (det.kilos) {
            state.modoPeso = 'TOTAL';
            state.kilosInput = String(det.kilos);
            $('inp-kilos').value = state.kilosInput;
        }
        if (det.codigo_articulo_informado) {
            $('inp-cod-articulo').value = det.codigo_articulo_informado;
            if (det.articulo_numero_sugerido) {
                state.lookupResult = {
                    success: true,
                    found: true,
                    articulo_numero: det.articulo_numero_sugerido,
                    descripcion: det.articulo_descripcion_sugerida || det.articulo_numero_sugerido
                };
            } else {
                buscarArticuloPorCodigo(det.codigo_articulo_informado);
            }
        }
        if (det.numero_lote_informado) $('inp-num-lote').value = det.numero_lote_informado;
        if (det.sin_datos_etiqueta) {
            state.sinDatosEtiqueta = Boolean(det.sin_datos_etiqueta);
            $('inp-motivo-sin-etiqueta').value = det.motivo_sin_etiqueta || '';
            if (MOTIVOS_SIN_ETIQUETA.includes(det.motivo_sin_etiqueta)) {
                state.motivoSinEtiqChip = det.motivo_sin_etiqueta;
            }
        }
        state.evidencias = Array.isArray(d.evidencias) ? d.evidencias.slice() : [];
    }

    async function procesarFotosSeleccionadas(fileList) {
        const files = Array.from(fileList || []);
        mostrarAvisoEvidencia('');
        for (const file of files) {
            const actuales = state.evidencias.filter(x => x.tipo_media === 'foto').length;
            if (actuales >= 4) {
                mostrarAvisoEvidencia('Máximo 4 fotos por retiro alcanzado.');
                break;
            }
            if (file.size > 12 * 1024 * 1024) {
                mostrarAvisoEvidencia(`La foto "${file.name}" supera los 12 MB permitidos.`);
                continue;
            }
            await subirArchivoEvidenciaPublica(file);
        }
    }

    async function procesarVideoSeleccionado(file) {
        mostrarAvisoEvidencia('');
        if (!file) return;
        if (state.evidencias.some(x => x.tipo_media === 'video')) {
            mostrarAvisoEvidencia('Ya cargaste 1 video. Eliminá el actual si querés subir otro.');
            return;
        }
        if (file.size > 35 * 1024 * 1024) {
            mostrarAvisoEvidencia('El video supera los 35 MB permitidos.');
            return;
        }
        const dur = await leerDuracionVideoLocal(file);
        if (dur > 15.4) {
            mostrarAvisoEvidencia(`El video dura ${Math.round(dur)}s: se conservarán automáticamente los primeros 15 segundos.`);
        }
        await subirArchivoEvidenciaPublica(file);
    }

    function bindEvents() {
        $('btn-step-back').onclick = () => {
            if (state.modoEdicionRapida) {
                if (state.tieneCheckinPrevio) showCompletedView(true);
                return;
            }
            if (state.step > 1) {
                state.step -= 1;
                actualizarUI();
            }
        };

        $('btn-next').onclick = () => {
            if (!validarPasoActual()) return;
            if (state.modoEdicionRapida) {
                enviarConfirmacion();
                return;
            }
            if (state.step < TOTAL_STEPS) {
                state.step += 1;
                actualizarUI();
                window.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
                enviarConfirmacion();
            }
        };

        $('btn-modificar-enviado').onclick = () => {
            state.tieneCheckinPrevio = true;
            activarModoEdicionRapida();
        };

        $('btn-edit-ver-resumen')?.addEventListener('click', () => {
            state.tieneCheckinPrevio = true;
            showCompletedView(true);
        });

        document.querySelectorAll('.ret-acc-head').forEach(btn => {
            btn.addEventListener('click', () => {
                if (!state.modoEdicionRapida) return;
                const panel = btn.closest('.ret-step-panel');
                if (!panel) return;
                const isCollapsed = panel.classList.toggle('collapsed');
                btn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
            });
        });

        $('inp-nombre').addEventListener('input', (e) => {
            mostrarDropdownNombresContacto(e.target.value);
            actualizarUI();
        });
        $('inp-apellido').addEventListener('input', actualizarUI);
        $('inp-cargo-otro').addEventListener('input', actualizarUI);
        $('inp-celular').addEventListener('input', (e) => {
            e.target.value = formatCelularArg(e.target.value);
            if (state.editandoCelular && String(e.target.value || '').replace(/\D/g, '').length > 0) {
                state.contactoRef = '';
                state.celularMascara = '';
            }
            actualizarUI();
        });
        $('btn-cambiar-celular')?.addEventListener('click', () => {
            state.editandoCelular = true;
            state.contactoRef = '';
            state.celularMascara = '';
            renderCelularPaso1();
            if ($('inp-celular')) {
                $('inp-celular').value = '';
                $('inp-celular').focus();
            }
            renderContactosConocidos();
            actualizarUI();
        });

        $('inp-producto').addEventListener('input', actualizarUI);
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.ret-autocomplete-wrap')) {
                $('contactos-nombre-dropdown')?.classList.add('hidden');
            }
        });
        $('inp-motivo-detalle').addEventListener('input', actualizarUI);

        $('btn-bultos-menos').onclick = () => {
            state.bultos = Math.max(1, state.bultos - 1);
            if (state.bultos === 1) state.modoPeso = 'TOTAL';
            actualizarUI();
        };
        $('btn-bultos-mas').onclick = () => {
            state.bultos += 1;
            actualizarUI();
        };
        $('inp-bultos').addEventListener('input', (e) => {
            const val = parseInt(e.target.value, 10);
            state.bultos = Number.isFinite(val) && val >= 1 ? val : 1;
            if (state.bultos === 1) state.modoPeso = 'TOTAL';
            actualizarUI();
        });
        $('btn-modo-cada').onclick = () => {
            state.modoPeso = 'CADA';
            actualizarUI();
        };
        $('btn-modo-total').onclick = () => {
            state.modoPeso = 'TOTAL';
            actualizarUI();
        };
        $('inp-kilos').addEventListener('input', (e) => {
            state.kilosInput = e.target.value;
            actualizarUI();
        });
        $('btn-intercambiar-bultos-kg').onclick = () => {
            const actualBultos = Number(state.bultos || 1);
            const actualKilos = parseNum(state.kilosInput);
            if (actualKilos > 0) {
                state.bultos = Math.max(1, Math.round(actualKilos));
                state.kilosInput = String(actualBultos);
                state.modoPeso = 'TOTAL';
                $('inp-kilos').value = state.kilosInput;
                actualizarUI();
            }
        };

        $('inp-cod-articulo').addEventListener('input', (e) => {
            actualizarUI();
            clearTimeout(state.lookupTimer);
            const val = e.target.value;
            state.lookupTimer = setTimeout(() => buscarArticuloPorCodigo(val), 300);
        });
        $('inp-num-lote').addEventListener('input', actualizarUI);
        $('btn-toggle-sin-etiqueta').onclick = () => {
            state.sinDatosEtiqueta = !state.sinDatosEtiqueta;
            if (state.sinDatosEtiqueta) {
                if ($('inp-cod-articulo')) $('inp-cod-articulo').value = '';
                if ($('inp-num-lote')) $('inp-num-lote').value = '';
                state.lookupResult = null;
                state.lookupCodigoLast = '';
                const lkBox = $('box-lookup-articulo');
                if (lkBox) {
                    lkBox.classList.add('hidden');
                    lkBox.innerHTML = '';
                }
            }
            actualizarUI();
        };
        $('inp-motivo-sin-etiqueta').addEventListener('input', actualizarUI);

        if ($('btn-abrir-qr-movil')) $('btn-abrir-qr-movil').onclick = abrirModalQrCelular;
        if ($('btn-pc-qr-banner')) $('btn-pc-qr-banner').onclick = abrirModalQrCelular;
        const cerrarQr = () => $('modal-qr-handoff')?.classList.add('hidden');
        if ($('btn-qr-cerrar')) $('btn-qr-cerrar').onclick = cerrarQr;
        if ($('btn-qr-cerrar-x')) $('btn-qr-cerrar-x').onclick = cerrarQr;
        if ($('modal-qr-handoff')) {
            $('modal-qr-handoff').addEventListener('click', (e) => {
                if (e.target === $('modal-qr-handoff')) cerrarQr();
            });
        }
        if ($('btn-qr-copy-link')) {
            $('btn-qr-copy-link').onclick = async () => {
                const url = state.qrDataCache?.url_publica || window.location.href;
                try {
                    await navigator.clipboard.writeText(url);
                    $('btn-qr-copy-link').textContent = '✅ Enlace copiado';
                    setTimeout(() => { $('btn-qr-copy-link').textContent = '📋 Copiar enlace'; }, 2000);
                } catch (_) {}
            };
        }

        $('inp-ev-foto-cam')?.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            await procesarFotosSeleccionadas(files);
        });
        $('inp-ev-foto-gal')?.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []);
            e.target.value = '';
            await procesarFotosSeleccionadas(files);
        });
        $('inp-ev-video-cam')?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            await procesarVideoSeleccionado(file);
        });
        $('inp-ev-video-gal')?.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            await procesarVideoSeleccionado(file);
        });
    }

    async function init() {
        if (!HASH) {
            showErrorView('Enlace incompleto', 'Falta el código identificador del retiro en la URL.');
            return;
        }
        actualizarLabelQrDispositivo();
        window.addEventListener('resize', actualizarLabelQrDispositivo);
        bindEvents();
        renderChipsCargos();
        renderChipsMotivos();
        renderChipsSinEtiqueta();

        try {
            const res = await fetch(`/api/public/retiro/${encodeURIComponent(HASH)}`);
            const json = await res.json();
            if (!res.ok || !json.success || !json.data) {
                throw new Error(json.error || 'No se encontró el aviso de retiro.');
            }
            const d = json.data;
            state.orden = d;
            precargarDatos(d);
            renderContactosConocidos();
            renderChipsCargos();
            renderChipsMotivos();
            renderChipsSinEtiqueta();

            if (!d.editable) {
                if (d.detalles && d.detalles.descripcion_externa) {
                    showCompletedView(false);
                } else {
                    showErrorView('Retiro ya procesado', 'Este retiro ya fue retirado o cerrado por logística.');
                }
                return;
            }

            if (d.estado_logistico === 'PENDIENTE_VALIDACION' && d.detalles && d.detalles.descripcion_externa) {
                state.tieneCheckinPrevio = true;
                activarModoEdicionRapida();
                return;
            }

            $('view-loading').classList.add('hidden');
            $('view-wizard').classList.remove('hidden');
            $('wizard-footer').classList.remove('hidden');
            $('step-badge').classList.remove('hidden');
            $('btn-abrir-qr-movil').classList.remove('hidden');
            $('progress-track').classList.remove('hidden');
            actualizarUI();
        } catch (err) {
            showErrorView('Enlace no disponible', err.message || 'Solicitá un nuevo enlace a logística.');
        }
    }

    document.addEventListener('DOMContentLoaded', init);
})();
