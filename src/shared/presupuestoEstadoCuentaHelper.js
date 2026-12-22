/**
 * Helper Isomórfico (Node.js + Navegador) — Fuente Única de Verdad (SSOT)
 * para Estado de Cuenta y Proyección en Presupuestos + Mensajes WhatsApp minimalistas.
 *
 * Principios rectores:
 *  - Cero jerga interna hacia el cliente (Sombra, Salvavidas, Trimestral, CAE, [Mov: ...]).
 *  - Cero lenguaje punitivo (deuda, atraso, mora, interés, punitorio).
 *  - Economía extrema en textos de WhatsApp: toda palabra prescindible se omite.
 *  - Blindaje contra desfase UTC->ART en fechas YYYY-MM-DD puras.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PresupuestoEstadoCuentaHelper = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
    'use strict';

    /**
     * Normaliza un importe numérico a 2 decimales evitando residuos flotantes (-0 o -$ 0,00).
     */
    function normalizarMonto2Dec(val) {
        const num = Number(val);
        if (!Number.isFinite(num)) return 0;
        const rounded = parseFloat(num.toFixed(2));
        return Math.abs(rounded) < 0.005 ? 0 : rounded;
    }

    /**
     * Formatea un importe absoluto en ARS (ej: "$ 1.234,56").
     */
    function formatMontoAR(val) {
        const num = Math.abs(normalizarMonto2Dec(val));
        const parts = num.toFixed(2).split('.');
        const formattedInt = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        return '$ ' + formattedInt + ',' + parts[1];
    }

    /**
     * Formatea una fecha a DD/MM/YYYY en huso Argentina, blindando strings YYYY-MM-DD contra desfase UTC->ART.
     */
    function formatFechaAR(val) {
        if (!val) return '-';
        if (typeof val === 'string') {
            const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (m) return m[3] + '/' + m[2] + '/' + m[1];
            const mIso = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?Z?$/i);
            if (mIso) return mIso[3] + '/' + mIso[2] + '/' + mIso[1];
        }
        const dt = val instanceof Date ? val : new Date(val);
        if (isNaN(dt.getTime())) return '-';
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'America/Argentina/Buenos_Aires',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
        }).formatToParts(dt);
        const dd = (parts.find(p => p.type === 'day')?.value || '').padStart(2, '0');
        const mm = (parts.find(p => p.type === 'month')?.value || '').padStart(2, '0');
        const yyyy = parts.find(p => p.type === 'year')?.value || '';
        return dd && mm && yyyy ? (dd + '/' + mm + '/' + yyyy) : '-';
    }

    /**
     * Formatea una fecha a DD/MM en huso Argentina, blindando strings YYYY-MM-DD contra desfase UTC->ART.
     */
    function formatFechaCortaAR(val) {
        if (!val) return '';
        if (typeof val === 'string') {
            const m = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (m) return m[3] + '/' + m[2];
            const mIso = val.trim().match(/^(\d{4})-(\d{2})-(\d{2})T00:00:00(?:\.0+)?Z?$/i);
            if (mIso) return mIso[3] + '/' + mIso[2];
        }
        const dt = val instanceof Date ? val : new Date(val);
        if (isNaN(dt.getTime())) return '';
        const parts = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'America/Argentina/Buenos_Aires',
            day: '2-digit',
            month: '2-digit'
        }).formatToParts(dt);
        const dd = (parts.find(p => p.type === 'day')?.value || '').padStart(2, '0');
        const mm = (parts.find(p => p.type === 'month')?.value || '').padStart(2, '0');
        return dd && mm ? (dd + '/' + mm) : '';
    }

    /**
     * Resuelve el tipo corto legible del documento para textos y etiquetas.
     */
    function resolverTipoDocumentoCorto(opts) {
        const o = opts || {};
        if (o.esOrdenRetiro) return 'Orden de Retiro';
        if (o.esPedido) return 'Pedido';
        return 'Presupuesto';
    }

    /**
     * Calcula la proyección determinista de cuenta corriente + presupuesto actual.
     *
     * @param {Object} estadoCuenta - Objeto saneado provisto por estadoCuentaPresupuestoService
     * @param {number} totalPresupuesto - Total final con IVA y descuentos aplicados
     * @returns {Object} Estructura lista para UI, PDF, WhatsApp y Email
     */
    function calcularProyeccionEstadoCuenta(estadoCuenta, totalPresupuesto) {
        const ec = estadoCuenta && typeof estadoCuenta === 'object' ? estadoCuenta : {};
        const tieneCuenta = Boolean(ec.tiene_cuenta);
        const fechaCorta = ec.fecha_corte_corta_ar || formatFechaCortaAR(ec.fecha_corte_evaluada || new Date());
        const fechaLarga = ec.fecha_corte_ar || formatFechaAR(ec.fecha_corte_evaluada || new Date());

        if (!tieneCuenta) {
            return {
                tieneCuenta: false,
                escenario: 'SIN_CUENTA',
                tono: 'neutro',
                badgeTexto: 'Sin cuenta corriente',
                fechaCorteCortaAR: fechaCorta,
                fechaCorteAR: fechaLarga,
                saldoCapital: 0,
                financiacionConIva: 0,
                mostrarFinanciacion: false,
                saldoActual: 0,
                montoPresupuesto: normalizarMonto2Dec(totalPresupuesto),
                saldoProyectado: 0,
                sumaPresupuesto: false,
                yaImpactado: false,
                motivoNoSuma: 'SIN_CUENTA',
                comprobanteCcRef: null,
                notaEstado: '',
                filasProyeccion: [],
                filaFinal: null,
                pieNota: ''
            };
        }

        const modoSwitch = String(ec.modo_switch || 'ACTIVO').toUpperCase();
        const esModoSombra = Boolean(ec.es_modo_sombra || modoSwitch === 'SOMBRA');
        const esExcluido = modoSwitch === 'EXCLUIDO';

        const saldoCapital = normalizarMonto2Dec(ec.saldo_capital);
        const finRaw = normalizarMonto2Dec(ec.financiacion_con_iva);
        const mostrarFinanciacion = Boolean(
            ec.mostrar_financiacion &&
            !esModoSombra &&
            !esExcluido &&
            finRaw > 0.005
        );
        const financiacionConIva = mostrarFinanciacion ? finRaw : 0;

        // El saldo consolidado debe coincidir al centavo con capital + financiación cuando aplica
        const saldoConsRaw = (ec.saldo_consolidado !== undefined && ec.saldo_consolidado !== null)
            ? normalizarMonto2Dec(ec.saldo_consolidado)
            : normalizarMonto2Dec(saldoCapital + financiacionConIva);
        const saldoActual = mostrarFinanciacion
            ? normalizarMonto2Dec(saldoCapital + financiacionConIva)
            : (saldoConsRaw === saldoCapital ? saldoConsRaw : saldoCapital);

        const montoPresupuesto = normalizarMonto2Dec(totalPresupuesto);
        const yaImpactado = Boolean(ec.ya_impactado_en_cc);
        const motivoNoSuma = ec.no_suma_proyeccion_motivo || (yaImpactado ? 'YA_EN_CC' : null);
        const sumaPresupuesto = !motivoNoSuma && montoPresupuesto > 0.005;
        const saldoProyectado = sumaPresupuesto
            ? normalizarMonto2Dec(saldoActual + montoPresupuesto)
            : saldoActual;

        const numeroPresu = ec.presupuesto_id ? String(ec.presupuesto_id) : '';
        const refPresu = numeroPresu ? ('Nº ' + numeroPresu) : '';
        const compRef = ec.comprobante_cc_ref ? String(ec.comprobante_cc_ref).trim() : '';

        const mostrarCapas = Boolean(
            saldoActual > 0.005 &&
            Array.isArray(ec.capas_abiertas) &&
            ec.capas_abiertas.length > 0
        );

        const mostrarComodines = Boolean(
            !esModoSombra &&
            !esExcluido &&
            ec.comodines &&
            ec.comodines.mostrar === true &&
            saldoActual > 0.005
        );

        const filasProyeccion = [];
        let escenario = 'AL_DIA';
        let tono = 'ok';
        let badgeTexto = 'Cuenta al día';
        let notaEstado = '';
        let filaFinal = null;
        let pieNota = '';
        let etiquetaPresu = 'Este presupuesto' + (refPresu ? ' (' + refPresu + ')' : '') + ':';

        if (motivoNoSuma) {
            escenario = 'NO_SUMA';
            if (motivoNoSuma === 'YA_EN_CC') {
                const detalleRef = compRef ? ' (' + compRef + ')' : '';
                notaEstado = 'Este comprobante' + detalleRef + ' ya se encuentra incluido en su saldo actual al ' + fechaCorta + '.';
            } else if (motivoNoSuma === 'ORDEN_RETIRO') {
                notaEstado = 'Orden de retiro/devolución: no suma al saldo proyectado.';
            } else if (motivoNoSuma === 'ANULADO') {
                notaEstado = 'Comprobante anulado: no suma al saldo proyectado.';
            }

            if (saldoActual > 0.005) {
                if (mostrarFinanciacion) {
                    tono = 'financiacion';
                    badgeTexto = 'Financiación vigente';
                    filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                    filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
                    filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: '', cls: 'final-fin' };
                } else {
                    tono = 'neutro';
                    badgeTexto = 'Saldo en cuenta corriente';
                    filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: '', cls: 'final-neutro' };
                }
            } else if (saldoActual < -0.005) {
                tono = 'ok';
                badgeTexto = 'Saldo a favor';
                filaFinal = { label: 'SALDO A FAVOR AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual) + ' a favor', sub: '', cls: 'final-ok' };
            } else {
                tono = 'ok';
                badgeTexto = 'Cuenta al día';
                filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: '$ 0,00', sub: '', cls: 'final-ok' };
            }
            pieNota = notaEstado;
        } else if (saldoActual > 0.005 && mostrarFinanciacion) {
            escenario = 'DEUDOR_CON_FINANCIACION';
            tono = 'financiacion';
            badgeTexto = 'Financiación vigente';
            filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
            filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
            filasProyeccion.push({ label: 'Saldo actual al ' + fechaCorta + ':', value: formatMontoAR(saldoActual), cls: 'row-subtotal' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: '+ ' + formatMontoAR(montoPresupuesto), cls: '' });
                filaFinal = { label: 'SALDO PROYECTADO CON ESTE PEDIDO:', value: formatMontoAR(saldoProyectado), sub: '', cls: 'final-fin' };
                pieNota = 'Este nuevo pedido no genera financiación dentro de los plazos habituales desde su entrega. Podés realizar pagos parciales en cualquier momento.';
            } else {
                filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: '', cls: 'final-fin' };
            }
        } else if (saldoActual > 0.005) {
            escenario = 'DEUDOR_SIN_FINANCIACION';
            tono = 'neutro';
            badgeTexto = 'Saldo en cuenta corriente';
            if (!esModoSombra && !esExcluido && ec.tiene_financiacion_habilitada) {
                filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                filasProyeccion.push({ label: 'Financiación actual:', value: '$ 0,00', cls: 'val-ok' });
            }
            filasProyeccion.push({ label: 'Saldo actual al ' + fechaCorta + ':', value: formatMontoAR(saldoActual), cls: (!esModoSombra && !esExcluido && ec.tiene_financiacion_habilitada) ? 'row-subtotal' : '' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: '+ ' + formatMontoAR(montoPresupuesto), cls: '' });
                filaFinal = { label: 'SALDO PROYECTADO CON ESTE PEDIDO:', value: formatMontoAR(saldoProyectado), sub: '', cls: 'final-neutro' };
                pieNota = 'La proyección contempla los comprobantes registrados en cuenta corriente al ' + fechaCorta + ' más este presupuesto.';
            } else {
                filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: '', cls: 'final-neutro' };
            }
        } else if (saldoActual < -0.005) {
            tono = 'ok';
            badgeTexto = 'Saldo a favor disponible';
            filasProyeccion.push({ label: 'Saldo actual a favor al ' + fechaCorta + ':', value: '- ' + formatMontoAR(saldoActual), cls: 'val-ok' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: formatMontoAR(montoPresupuesto), cls: '' });
                if (saldoProyectado > 0.005) {
                    escenario = 'A_FAVOR_PARCIAL';
                    filaFinal = { label: 'NETO A ABONAR TRAS DESCONTAR CRÉDITO:', value: formatMontoAR(saldoProyectado), sub: '', cls: 'final-neutro' };
                } else if (saldoProyectado < -0.005) {
                    escenario = 'A_FAVOR_REMANENTE';
                    filaFinal = { label: 'SALDO REMANENTE A FAVOR TRAS ESTE PEDIDO:', value: formatMontoAR(saldoProyectado) + ' a favor', sub: 'A abonar: $ 0,00', cls: 'final-ok' };
                } else {
                    escenario = 'A_FAVOR_EXACTO';
                    filaFinal = { label: 'SALDO PROYECTADO TRAS ESTE PEDIDO:', value: '$ 0,00', sub: 'Cubierto con su saldo a favor', cls: 'final-ok' };
                }
                pieNota = 'El saldo a favor disponible al ' + fechaCorta + ' se descuenta del total de este presupuesto.';
            } else {
                escenario = 'A_FAVOR';
                filaFinal = { label: 'SALDO A FAVOR AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual) + ' a favor', sub: '', cls: 'final-ok' };
            }
        } else {
            escenario = 'AL_DIA';
            tono = 'ok';
            badgeTexto = 'Cuenta al día';
            filasProyeccion.push({ label: 'Saldo actual al ' + fechaCorta + ':', value: '$ 0,00', cls: 'val-ok' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: formatMontoAR(montoPresupuesto), cls: '' });
                filaFinal = { label: 'SALDO PROYECTADO CON ESTE PEDIDO:', value: formatMontoAR(saldoProyectado), sub: '', cls: 'final-ok' };
                pieNota = 'Cuenta sin comprobantes pendientes al ' + fechaCorta + '.';
            } else {
                filaFinal = { label: 'SALDO ACTUAL AL ' + fechaCorta + ':', value: '$ 0,00', sub: '', cls: 'final-ok' };
            }
        }

        // Texto resumido de saldo actual para Email / WhatsApp
        let saldoActualTextoSimple = '$ 0,00';
        if (saldoActual > 0.005) saldoActualTextoSimple = formatMontoAR(saldoActual);
        else if (saldoActual < -0.005) saldoActualTextoSimple = formatMontoAR(saldoActual) + ' a favor';

        return {
            tieneCuenta: true,
            escenario: escenario,
            tono: tono,
            badgeTexto: badgeTexto,
            fechaCorteCortaAR: fechaCorta,
            fechaCorteAR: fechaLarga,
            saldoCapital: saldoCapital,
            financiacionConIva: financiacionConIva,
            mostrarFinanciacion: mostrarFinanciacion,
            saldoActual: saldoActual,
            saldoActualTextoSimple: saldoActualTextoSimple,
            montoPresupuesto: montoPresupuesto,
            saldoProyectado: saldoProyectado,
            sumaPresupuesto: sumaPresupuesto,
            yaImpactado: yaImpactado,
            motivoNoSuma: motivoNoSuma,
            comprobanteCcRef: compRef || null,
            mostrarCapas: mostrarCapas,
            mostrarComodines: mostrarComodines,
            esModoSombra: esModoSombra,
            esExcluido: esExcluido,
            notaEstado: notaEstado,
            filasProyeccion: filasProyeccion,
            filaFinal: filaFinal,
            pieNota: pieNota
        };
    }

    /**
     * Construye el mensaje WhatsApp de Presupuesto bajo principio de ECONOMÍA EXTREMA:
     * - Cero relleno ("Adjuntamos", "Te adjunto", "con el detalle de su", etc.).
     * - Cero emojis, cero URLs, cero asteriscos, <= 3 líneas.
     * - Cero términos punitivos o internos.
     */
    function construirMensajeWhatsappPresupuesto(opts) {
        const o = opts || {};
        const tipo = resolverTipoDocumentoCorto(o);
        const nro = String(o.numero || '').trim();
        const incluirEC = Boolean(o.incluirEstadoCuenta);
        const ec = o.estadoCuenta && typeof o.estadoCuenta === 'object' ? o.estadoCuenta : null;

        if (!incluirEC || !ec || !ec.tiene_cuenta) {
            return nro
                ? (tipo + ' Nº ' + nro + '.\nMuchas gracias.')
                : (tipo + '.\nMuchas gracias.');
        }

        const proy = calcularProyeccionEstadoCuenta(ec, o.totalPresupuesto);
        const f = proy.fechaCorteCortaAR;
        const montoFmt = proy.montoPresupuesto > 0.005 ? formatMontoAR(proy.montoPresupuesto) : '';
        const headBase = nro ? (tipo + ' Nº ' + nro) : tipo;

        let linea1 = '';
        let linea2 = '';

        if (proy.motivoNoSuma === 'YA_EN_CC') {
            linea1 = montoFmt
                ? (headBase + ' (' + montoFmt + ', incluido en cuenta).')
                : (headBase + ' (incluido en cuenta).');
            if (proy.mostrarFinanciacion) {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                    + ' (Comprobantes ' + formatMontoAR(proy.saldoCapital)
                    + ' + Financiación ' + formatMontoAR(proy.financiacionConIva) + ').';
            } else if (proy.saldoActual > 0.005) {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual) + '.';
            } else if (proy.saldoActual < -0.005) {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual) + ' a favor.';
            } else {
                linea2 = 'Saldo al ' + f + ': $ 0,00 (al día).';
            }
        } else if (proy.motivoNoSuma === 'ORDEN_RETIRO' || proy.motivoNoSuma === 'ANULADO') {
            linea1 = headBase + '.';
            if (proy.mostrarFinanciacion) {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                    + ' (Comprobantes ' + formatMontoAR(proy.saldoCapital)
                    + ' + Financiación ' + formatMontoAR(proy.financiacionConIva) + ').';
            } else if (proy.saldoActual < -0.005) {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual) + ' a favor.';
            } else if (Math.abs(proy.saldoActual) <= 0.005) {
                linea2 = 'Saldo al ' + f + ': $ 0,00 (al día).';
            } else {
                linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual) + '.';
            }
        } else {
            linea1 = montoFmt ? (headBase + ' (' + montoFmt + ').') : (headBase + '.');
            switch (proy.escenario) {
                case 'DEUDOR_CON_FINANCIACION':
                    linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                        + ' (Comprobantes ' + formatMontoAR(proy.saldoCapital)
                        + ' + Financiación ' + formatMontoAR(proy.financiacionConIva) + ')'
                        + (proy.sumaPresupuesto ? (' · Proyectado: ' + formatMontoAR(proy.saldoProyectado)) : '') + '.';
                    break;
                case 'DEUDOR_SIN_FINANCIACION':
                    linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                        + (proy.sumaPresupuesto ? (' · Proyectado: ' + formatMontoAR(proy.saldoProyectado)) : '') + '.';
                    break;
                case 'AL_DIA':
                    linea2 = 'Saldo al ' + f + ': $ 0,00 (al día)'
                        + (proy.sumaPresupuesto ? (' · Proyectado: ' + formatMontoAR(proy.saldoProyectado)) : '') + '.';
                    break;
                case 'A_FAVOR_PARCIAL':
                    linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                        + ' a favor · A abonar: ' + formatMontoAR(proy.saldoProyectado) + '.';
                    break;
                case 'A_FAVOR_REMANENTE':
                    linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                        + ' a favor · Remanente a favor: ' + formatMontoAR(proy.saldoProyectado) + '.';
                    break;
                case 'A_FAVOR_EXACTO':
                    linea2 = 'Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                        + ' a favor · Proyectado: $ 0,00.';
                    break;
                default:
                    linea2 = 'Saldo al ' + f + ': ' + proy.saldoActualTextoSimple + '.';
            }
        }

        return linea1 + '\n' + linea2 + '\nMuchas gracias.';
    }

    /**
     * Construye filas limpias de resumen de saldo/proyección para insertar en datosDetalle del Email.
     */
    function construirDetalleEmailEstadoCuenta(estadoCuenta, totalPresupuesto) {
        const proy = calcularProyeccionEstadoCuenta(estadoCuenta, totalPresupuesto);
        if (!proy.tieneCuenta) return null;

        const filas = [];
        const f = proy.fechaCorteCortaAR;

        if (proy.mostrarFinanciacion) {
            filas.push({ label: 'Comprobantes pendientes al ' + f, value: formatMontoAR(proy.saldoCapital) });
            filas.push({ label: 'Financiación vigente (c/IVA)', value: '+ ' + formatMontoAR(proy.financiacionConIva) });
            filas.push({ label: 'Saldo actual al ' + f, value: formatMontoAR(proy.saldoActual) });
        } else if (proy.saldoActual < -0.005) {
            filas.push({ label: 'Saldo actual a favor al ' + f, value: formatMontoAR(proy.saldoActual) + ' a favor' });
        } else if (Math.abs(proy.saldoActual) <= 0.005) {
            filas.push({ label: 'Saldo actual al ' + f, value: '$ 0,00 (Al día)' });
        } else {
            filas.push({ label: 'Saldo actual al ' + f, value: formatMontoAR(proy.saldoActual) });
        }

        if (proy.motivoNoSuma === 'YA_EN_CC') {
            filas.push({
                label: 'Situación de este comprobante',
                value: 'Ya incluido en su saldo actual' + (proy.comprobanteCcRef ? ' (' + proy.comprobanteCcRef + ')' : '')
            });
        } else if (proy.motivoNoSuma === 'ORDEN_RETIRO') {
            filas.push({ label: 'Situación de este comprobante', value: 'Orden de retiro (no suma al saldo)' });
        } else if (proy.motivoNoSuma === 'ANULADO') {
            filas.push({ label: 'Situación de este comprobante', value: 'Anulado (no suma al saldo)' });
        } else if (proy.sumaPresupuesto) {
            filas.push({ label: 'Importe de este presupuesto', value: formatMontoAR(proy.montoPresupuesto) });
            if (proy.escenario === 'A_FAVOR_PARCIAL') {
                filas.push({ label: 'Neto a abonar tras descontar crédito', value: formatMontoAR(proy.saldoProyectado) });
            } else if (proy.escenario === 'A_FAVOR_REMANENTE') {
                filas.push({ label: 'Saldo remanente a favor', value: formatMontoAR(proy.saldoProyectado) + ' a favor (A abonar: $ 0,00)' });
            } else if (proy.escenario === 'A_FAVOR_EXACTO') {
                filas.push({ label: 'Saldo proyectado', value: '$ 0,00 (Cubierto con saldo a favor)' });
            } else {
                filas.push({ label: 'Saldo proyectado con este pedido', value: formatMontoAR(proy.saldoProyectado) });
            }
        }

        return {
            escenario: proy.escenario,
            fechaCorteCortaAR: f,
            filas: filas
        };
    }

    return {
        normalizarMonto2Dec: normalizarMonto2Dec,
        formatMontoAR: formatMontoAR,
        formatFechaAR: formatFechaAR,
        formatFechaCortaAR: formatFechaCortaAR,
        resolverTipoDocumentoCorto: resolverTipoDocumentoCorto,
        calcularProyeccionEstadoCuenta: calcularProyeccionEstadoCuenta,
        construirMensajeWhatsappPresupuesto: construirMensajeWhatsappPresupuesto,
        construirDetalleEmailEstadoCuenta: construirDetalleEmailEstadoCuenta
    };
}));
