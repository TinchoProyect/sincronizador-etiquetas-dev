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
     * Formatea un importe absoluto entero en ARS sin decimales (ej: "$ 300.000").
     */
    function formatMontoEnteroAR(val) {
        const num = Math.round(Math.abs(normalizarMonto2Dec(val)));
        const formattedInt = String(num).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
        return '$ ' + formattedInt;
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
        const estadoLiberacion = ec.estado_liberacion_credito || null;
        const esLiberadoAnticipado = estadoLiberacion === 'LIBERADO_ANTICIPADO' || String(ec.modalidad_cobro || '').toUpperCase() === 'PAGO_ANTICIPADO';
        const cobroAnticipadoAplicado = normalizarMonto2Dec(ec.cobro_anticipado_aplicado || 0);
        const sumaPresupuesto = !motivoNoSuma && !esLiberadoAnticipado && montoPresupuesto > 0.005;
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

        if (esLiberadoAnticipado) {
            escenario = 'LIBERADO_ANTICIPADO';
            notaEstado = 'Pago anticipado acreditado (' + formatMontoAR(cobroAnticipadoAplicado > 0 ? cobroAnticipadoAplicado : montoPresupuesto) + '). Pedido liberado para entrega sin sumar a cuenta corriente.';
            if (saldoActual > 0.005) {
                if (mostrarFinanciacion) {
                    tono = 'financiacion';
                    badgeTexto = 'Pedido liberado · Pago anticipado';
                    filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                    filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
                    filaFinal = { label: 'SALDO EN CTA. CTE. AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
                } else {
                    tono = 'ok';
                    badgeTexto = 'Pedido liberado · Pago anticipado';
                    filaFinal = { label: 'SALDO EN CTA. CTE. AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual), sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
                }
            } else if (saldoActual < -0.005) {
                tono = 'ok';
                badgeTexto = 'Pedido liberado · Pago anticipado';
                filaFinal = { label: 'SALDO A FAVOR AL ' + fechaCorta + ':', value: formatMontoAR(saldoActual) + ' a favor', sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
            } else {
                tono = 'ok';
                badgeTexto = 'Pedido liberado · Pago anticipado';
                filaFinal = { label: 'SALDO EN CTA. CTE. AL ' + fechaCorta + ':', value: '$ 0,00', sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
            }
            pieNota = notaEstado;
        } else if (motivoNoSuma) {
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

        // Bloque de Doble Candado Adaptativo: Fundamentals del cupo + 2 opciones ordenadas por menor desembolso
        const liberacion = construirBloqueLiberacionCredito(ec, {
            saldoActual,
            montoPresupuesto,
            saldoProyectado,
            sumaPresupuesto,
            motivoNoSuma,
            esLiberadoAnticipado,
            esModoSombra,
            esExcluido,
            cobroAnticipadoAplicado
        });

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
            pieNota: pieNota,
            estadoLiberacion: estadoLiberacion,
            esLiberadoAnticipado: esLiberadoAnticipado,
            cobroAnticipadoAplicado: cobroAnticipadoAplicado,
            liberacion: liberacion
        };
    }

    /**
     * Construye los fundamentals del cupo y las 2 alternativas comerciales de liberación
     * priorizando SIEMPRE la opción de menor desembolso inmediato.
     * Lenguaje 100% orientado al cliente ("liberar el pedido", "habilitar la entrega"; cero "armado").
     */
    function construirBloqueLiberacionCredito(ec, ctx) {
        const ev = ec && ec.evaluacion_credito;
        if (!ev || typeof ev !== 'object') return null;
        if (ctx.motivoNoSuma) return null;

        const estadoLib = ec.estado_liberacion_credito || null;
        if (ctx.esLiberadoAnticipado) {
            return {
                mostrar: false,
                mostrarEnCliente: false,
                esLiberadoAnticipado: true,
                cupoVigente: normalizarMonto2Dec(ev.cupo_vigente || 250000),
                cupoOrigen: ev.cupo_origen || 'PISO_ESTANDAR'
            };
        }

        const cupoVigente = normalizarMonto2Dec(ev.cupo_vigente || 250000);
        const cupoOrigen = String(ev.cupo_origen || 'PISO_ESTANDAR');
        const diasCorte = parseInt(ev.dias_corte_antiguedad, 10) || 30;
        const montoVenc30 = normalizarMonto2Dec(ev.monto_vencido_30d || 0);
        const excedeAntiguedad = Boolean(ev.cant_capas_venc30 > 0 || montoVenc30 > 0.005);
        const saldoProy = normalizarMonto2Dec(ctx.saldoProyectado);
        const excesoCupo = saldoProy > cupoVigente + 0.005
            ? normalizarMonto2Dec(saldoProy - cupoVigente)
            : 0;
        const excedeMonto = excesoCupo > 0.005;
        const minEncuadreCc = normalizarMonto2Dec(Math.max(excesoCupo, montoVenc30));
        const exento = Boolean(ev.exento_corte_credito) || estadoLib === 'EXCEPCION_DIRECCION';
        const pendienteManual = estadoLib === 'PENDIENTE_LIBERACION';

        let motivoCorte = null;
        if (excedeMonto && excedeAntiguedad) motivoCorte = 'MONTO_Y_ANTIGUEDAD';
        else if (excedeAntiguedad) motivoCorte = 'ANTIGUEDAD';
        else if (excedeMonto) motivoCorte = 'MONTO';

        const enCorte = !exento && (excedeMonto || excedeAntiguedad);
        const requiereLiberacion = pendienteManual || enCorte;

        if (!requiereLiberacion) {
            return {
                mostrar: false,
                mostrarEnCliente: false,
                requiereLiberacion: false,
                exento: exento,
                nivelRiesgo: exento ? 'EXENTO' : (ev.nivel_riesgo || 'NORMAL'),
                cupoVigente: cupoVigente,
                cupoOrigen: cupoOrigen,
                motivoCorte: null,
                excesoCupo: 0,
                montoVencido30d: 0,
                minimoEncuadreCc: 0,
                saldoProyectado: saldoProy,
                opciones: []
            };
        }

        let origenLabel = 'cupo base estándar';
        if (cupoOrigen === 'AUTOMATICO') {
            origenLabel = '1,5× promedio mensual de compras';
        } else if (cupoOrigen === 'MANUAL') {
            origenLabel = 'acordado para su cuenta';
        }

        let detalleMotivo = '';
        if (motivoCorte === 'MONTO_Y_ANTIGUEDAD') {
            detalleMotivo = 'Excedente proyectado: ' + formatMontoAR(excesoCupo) + ' · Comprobantes > ' + diasCorte + ' días: ' + formatMontoAR(montoVenc30) + '.';
        } else if (motivoCorte === 'ANTIGUEDAD') {
            detalleMotivo = 'Comprobantes con más de ' + diasCorte + ' días: ' + formatMontoAR(montoVenc30) + '.';
        } else if (motivoCorte === 'MONTO') {
            detalleMotivo = 'Excedente proyectado: ' + formatMontoAR(excesoCupo) + '.';
        }

        const fundamentalsTexto = 'Cupo operativo en Cta. Cte.: ' + formatMontoAR(cupoVigente)
            + ' (' + origenLabel + ' · plazo máx. ' + diasCorte + ' días)'
            + (detalleMotivo ? ' · ' + detalleMotivo : '.');

        const montoPedido = normalizarMonto2Dec(ctx.montoPresupuesto);
        const saldoActual = normalizarMonto2Dec(ctx.saldoActual);
        const cobAntAplicado = normalizarMonto2Dec(ctx.cobroAnticipadoAplicado || 0);
        const ben = ec && ec.beneficio_pago_anticipado && typeof ec.beneficio_pago_anticipado === 'object'
            ? ec.beneficio_pago_anticipado
            : null;
        const calificaBenAnt = Boolean(
            ben && ben.califica && !ben.ya_tiene_descuento && normalizarMonto2Dec(ben.ahorro_total) > 0.01
        );
        const pctBenAnt = calificaBenAnt ? (parseFloat(ben.porcentaje) || 0) : 0;
        const montoPedidoEfectivoAnt = calificaBenAnt ? normalizarMonto2Dec(ben.total_con_descuento) : montoPedido;
        const faltanteAnticipado = Math.max(0, normalizarMonto2Dec(montoPedidoEfectivoAnt - cobAntAplicado));
        const sinFinTexto = (!ctx.esModoSombra && !ctx.esExcluido) ? ' ni generar financiación' : '';

        // Determinar si el cliente ve precios con IVA incluido o discriminado
        const fmtImp = String(ec.formato_impresion || '').toUpperCase();
        const condIva = String(ec.condicion_iva || '').toUpperCase();
        const esIvaIncluido = fmtImp === 'IVA_INCLUIDO'
            || (fmtImp !== 'IVA_DISCRIMINADO' && !condIva.includes('RESPONSABLE INSCRIPTO'));

        function construirDetallePagoAnticipado(esPrimerOpcion) {
            const prefijoParcial = cobAntAplicado > 0.005
                ? ('Resta cubrir ' + formatMontoAR(faltanteAnticipado) + ' (acreditado ' + formatMontoAR(cobAntAplicado) + '). ')
                : '';
            if (calificaBenAnt) {
                return prefijoParcial
                    + 'Ahorrás ' + formatMontoAR(ben.ahorro_total)
                    + ' · Sale saldado sin sumar a Cuenta Corriente' + sinFinTexto
                    + '; el saldo anterior sigue su curso habitual.';
            }
            let notaUmbral = '';
            if (ben && ben.tiene_politica && !ben.ya_tiene_descuento && !ben.es_excluido && Number(ben.umbral_neto) > 0 && Number(ben.porcentaje_potencial) > 0) {
                const pctPot = parseFloat(ben.porcentaje_potencial) || 0;
                const aplSobre = String(ben.aplica_sobre || 'NETO').toUpperCase();
                if (ben.mostrar_faltante_exacto && Number(ben.faltante_neto) > 0.01) {
                    if (aplSobre === 'BRUTO') {
                        notaUmbral = ' · Con ' + formatMontoAR(ben.faltante_neto) + ' más accedés al ' + pctPot + '% OFF.';
                    } else if (esIvaIncluido) {
                        notaUmbral = ' · Con ~' + formatMontoAR(ben.faltante_final_aprox) + ' más accedés al ' + pctPot + '% OFF.';
                    } else {
                        notaUmbral = ' · Sumando ' + formatMontoAR(ben.faltante_neto) + ' netos accedés al ' + pctPot + '% OFF.';
                    }
                } else if (aplSobre === 'BRUTO') {
                    notaUmbral = ' · Desde ' + formatMontoEnteroAR(ben.umbral_neto) + ' finales incluye ' + pctPot + '% OFF.';
                } else if (esIvaIncluido) {
                    notaUmbral = ' · Superando ' + formatMontoEnteroAR(ben.umbral_neto) + ' netos (+IVA) incluye ' + pctPot + '% OFF.';
                } else {
                    notaUmbral = ' · Desde ' + formatMontoEnteroAR(ben.umbral_neto) + ' netos incluye ' + pctPot + '% OFF.';
                }
            }
            const baseTxt = esPrimerOpcion
                ? ('Sale saldado sin sumar a Cuenta Corriente' + sinFinTexto + '; el saldo anterior sigue su curso habitual')
                : ('Queda saldado sin sumar a Cuenta Corriente' + sinFinTexto + '; el saldo anterior continúa su curso habitual');
            return prefijoParcial + baseTxt + (notaUmbral || '.');
        }

        const badgeBenAnt = calificaBenAnt ? (pctBenAnt + '% OFF') : null;
        const tachadoBenAnt = (calificaBenAnt && cobAntAplicado <= 0.005) ? formatMontoAR(ben.total_normal) : null;

        const opciones = [];
        let ordenEscenario = 'CC_PRIMERO';

        if (saldoActual <= 0.005 && excedeMonto && montoPedido > 0.005) {
            // Cliente sin saldo pendiente cuyo pedido único supera el cupo
            ordenEscenario = 'ANTICIPO_PARCIAL_PRIMERO';
            const remanenteCc = normalizarMonto2Dec(Math.max(0, montoPedido - excesoCupo));
            opciones.push({
                orden: 1,
                tipo: 'ANTICIPO_PARCIAL',
                titulo: 'Anticipo parcial del pedido',
                monto: excesoCupo,
                montoTexto: formatMontoAR(excesoCupo),
                detalle: 'El saldo restante (' + formatMontoAR(remanenteCc) + ') queda en Cuenta Corriente dentro del cupo.',
                destacada: true
            });
            opciones.push({
                orden: 2,
                tipo: 'PAGO_ANTICIPADO',
                titulo: 'Pago Anticipado total',
                monto: faltanteAnticipado,
                montoTexto: formatMontoAR(faltanteAnticipado),
                montoNormal: montoPedido,
                montoTachadoTexto: tachadoBenAnt,
                badge: badgeBenAnt,
                ahorroTotal: calificaBenAnt ? normalizarMonto2Dec(ben.ahorro_total) : 0,
                porcentajeDescuento: pctBenAnt,
                detalle: calificaBenAnt
                    ? ('Ahorrás ' + formatMontoAR(ben.ahorro_total) + ' · El pedido queda cancelado antes de la entrega' + sinFinTexto + '.')
                    : ('El pedido queda cancelado en su totalidad antes de la entrega' + sinFinTexto + '.'),
                destacada: false
            });
        } else if (minEncuadreCc > 0.005 && minEncuadreCc >= montoPedidoEfectivoAnt - 0.005) {
            // Corte por antigüedad o exceso grande: Pago Anticipado exige MENOS efectivo hoy
            ordenEscenario = 'ANTICIPADO_PRIMERO';
            opciones.push({
                orden: 1,
                tipo: 'PAGO_ANTICIPADO',
                titulo: 'Pago Anticipado de este pedido',
                monto: faltanteAnticipado,
                montoTexto: formatMontoAR(faltanteAnticipado),
                montoNormal: montoPedido,
                montoTachadoTexto: tachadoBenAnt,
                badge: badgeBenAnt,
                ahorroTotal: calificaBenAnt ? normalizarMonto2Dec(ben.ahorro_total) : 0,
                porcentajeDescuento: pctBenAnt,
                detalle: construirDetallePagoAnticipado(true),
                destacada: true
            });
            const etiquetaCc = 'Regularizar Cuenta Corriente';
            const refCc = (excedeAntiguedad && saldoActual > minEncuadreCc + 0.005)
                ? (' (comprobantes > ' + diasCorte + ' días)')
                : '';
            opciones.push({
                orden: 2,
                tipo: 'ENCUADRE_CC',
                titulo: etiquetaCc,
                monto: minEncuadreCc,
                montoTexto: 'Desde ' + formatMontoAR(minEncuadreCc),
                detalle: 'Rehabilita la Cuenta Corriente para este pedido' + refCc + '.',
                destacada: false
            });
        } else {
            // Corte por cupo (o antigüedad chica) donde Encuadrar Cta. Cte. requiere menos desembolso hoy
            ordenEscenario = 'CC_PRIMERO';
            const montoOptCc = minEncuadreCc > 0.005 ? minEncuadreCc : montoPedido;
            const extraSaldoAnt = (saldoActual > montoOptCc + 0.005)
                ? (' (o ' + formatMontoAR(saldoActual) + ' para cancelar el saldo anterior)')
                : '';
            opciones.push({
                orden: 1,
                tipo: 'ENCUADRE_CC',
                titulo: 'Encuadrar Cuenta Corriente',
                monto: montoOptCc,
                montoTexto: 'Desde ' + formatMontoAR(montoOptCc),
                detalle: 'Reduce su saldo en cuenta' + extraSaldoAnt + ' y este pedido ingresa normalmente en Cuenta Corriente.',
                destacada: true
            });
            opciones.push({
                orden: 2,
                tipo: 'PAGO_ANTICIPADO',
                titulo: 'Pago Anticipado de este pedido',
                monto: faltanteAnticipado,
                montoTexto: formatMontoAR(faltanteAnticipado),
                montoNormal: montoPedido,
                montoTachadoTexto: tachadoBenAnt,
                badge: badgeBenAnt,
                ahorroTotal: calificaBenAnt ? normalizarMonto2Dec(ben.ahorro_total) : 0,
                porcentajeDescuento: pctBenAnt,
                detalle: construirDetallePagoAnticipado(false),
                destacada: false
            });
        }

        return {
            mostrar: true,
            mostrarEnCliente: true,
            requiereLiberacion: true,
            esLiberadoAnticipado: false,
            pendienteManual: pendienteManual,
            exento: false,
            nivelRiesgo: 'CORTE',
            ordenEscenario: ordenEscenario,
            motivoCorte: motivoCorte,
            cupoVigente: cupoVigente,
            cupoOrigen: cupoOrigen,
            origenLabel: origenLabel,
            diasCorte: diasCorte,
            excesoCupo: excesoCupo,
            montoVencido30d: montoVenc30,
            minimoEncuadreCc: minEncuadreCc,
            saldoProyectado: saldoProy,
            cobroAnticipadoAplicado: cobAntAplicado,
            faltanteAnticipado: faltanteAnticipado,
            calificaBeneficioAnticipado: calificaBenAnt,
            porcentajeBeneficioAnticipado: pctBenAnt,
            ahorroBeneficioAnticipado: calificaBenAnt ? normalizarMonto2Dec(ben.ahorro_total) : 0,
            fundamentalsTexto: fundamentalsTexto,
            opciones: opciones,
            pieTexto: 'Banco Galicia · Alias: LAMDA.SER.MARTIN. La entrega se habilita al acreditarse cualquiera de las dos opciones.'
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

        if (proy.esLiberadoAnticipado) {
            linea1 = montoFmt
                ? (headBase + ' (' + montoFmt + ' · Pago anticipado acreditado).')
                : (headBase + ' (Pago anticipado acreditado).');
            linea2 = 'Pedido liberado para entrega.';
        } else if (proy.liberacion && proy.liberacion.mostrarEnCliente && !proy.motivoNoSuma) {
            const lib = proy.liberacion;
            const cupoFmt = formatMontoAR(lib.cupoVigente);
            const tagAnt = lib.calificaBeneficioAnticipado
                ? (' (pago anticipado con ' + lib.porcentajeBeneficioAnticipado + '% OFF)')
                : ' (pago anticipado)';
            if (lib.ordenEscenario === 'ANTICIPO_PARCIAL_PRIMERO') {
                linea1 = headBase + ' (' + montoFmt + ' · cupo ' + cupoFmt + ').';
                linea2 = 'Para liberar: transferí '
                    + formatMontoAR(lib.opciones[0].monto) + ' (anticipo parcial) o '
                    + formatMontoAR(lib.opciones[1].monto) + tagAnt + '.';
            } else if (lib.ordenEscenario === 'ANTICIPADO_PRIMERO') {
                const detMot = lib.motivoCorte === 'ANTIGUEDAD' || lib.motivoCorte === 'MONTO_Y_ANTIGUEDAD'
                    ? (' (comprobantes >' + lib.diasCorte + 'd · cupo ' + cupoFmt + ')')
                    : (' (cupo ' + cupoFmt + ')');
                linea1 = headBase + ' (' + montoFmt + '). Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual) + detMot + '.';
                linea2 = 'Para liberar: transferí '
                    + formatMontoAR(lib.opciones[0].monto) + tagAnt + ' o '
                    + formatMontoAR(lib.opciones[1].monto) + ' (Cta. Cte.).';
            } else {
                linea1 = headBase + ' (' + montoFmt + '). Saldo al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                    + ' · Proyectado: ' + formatMontoAR(proy.saldoProyectado) + ' (cupo ' + cupoFmt + ').';
                linea2 = 'Para liberar: transferí '
                    + formatMontoAR(lib.opciones[0].monto) + ' (Cta. Cte.) o '
                    + formatMontoAR(lib.opciones[1].monto) + tagAnt + '.';
            }
        } else if (proy.motivoNoSuma === 'YA_EN_CC') {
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

        if (proy.esLiberadoAnticipado) {
            // Se informa debajo en 'Situación de este pedido'
        } else if (proy.motivoNoSuma === 'YA_EN_CC') {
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

        if (proy.esLiberadoAnticipado) {
            filas.push({ label: 'Situación de este pedido', value: 'Pago anticipado acreditado — Liberado para entrega' });
        } else if (proy.liberacion && proy.liberacion.mostrarEnCliente && !proy.motivoNoSuma) {
            const lib = proy.liberacion;
            filas.push({ label: 'Cupo operativo en Cta. Cte.', value: formatMontoAR(lib.cupoVigente) + ' (' + lib.origenLabel + ' · máx. ' + lib.diasCorte + ' días)' });
            for (const op of lib.opciones) {
                const valTxt = op.badge
                    ? (op.montoTexto + ' (' + op.badge + (op.montoTachadoTexto ? ', antes ' + op.montoTachadoTexto : '') + (op.ahorroTotal > 0 ? ', ahorrás ' + formatMontoAR(op.ahorroTotal) : '') + ')')
                    : op.montoTexto;
                filas.push({ label: 'Opción ' + op.orden + ' — ' + op.titulo, value: valTxt });
            }
        }

        return {
            escenario: proy.escenario,
            fechaCorteCortaAR: f,
            filas: filas
        };
    }

    /**
     * Construye los datos estructurados para el Anexo Ejecutivo opcional "Fundamentos del Cupo" (Hoja 2 A4).
     * Transparente, verificable y sin jerga interna ni notas privadas de Dirección.
     */
    function construirDatosAnexoFundamentosCupo(estadoCuenta, proyeccionOpt) {
        const ec = estadoCuenta && typeof estadoCuenta === 'object' ? estadoCuenta : null;
        if (!ec || !ec.tiene_cuenta || !ec.evaluacion_credito) {
            return { disponible: false };
        }
        const proy = proyeccionOpt || calcularProyeccionEstadoCuenta(ec, ec.total_presupuesto_calculado);
        const ev = ec.evaluacion_credito;
        const cupoVigente = normalizarMonto2Dec(ev.cupo_vigente || 250000);
        const cupoPiso = normalizarMonto2Dec(ev.cupo_piso_estandar || 250000);
        const origen = String(ev.cupo_origen || 'PISO_ESTANDAR').toUpperCase();
        const multiplicador = Number(ev.multiplicador_volumen || 1.5);
        const multTxt = String(multiplicador).replace('.', ',') + '×';
        const diasCorte = parseInt(ev.dias_corte_antiguedad, 10) || 30;
        const umbralSig = normalizarMonto2Dec(ev.umbral_capa_significativa || 15000);
        const deb180 = normalizarMonto2Dec(ev.deb_180d || 0);
        const mesesHist = Number(ev.meses_historial || 1);
        const mesesTxt = String(parseFloat(mesesHist.toFixed(1))).replace('.', ',');
        const promMensual = normalizarMonto2Dec(ev.volumen_mensual_180d || 0);
        const cupoSinRedondeo = normalizarMonto2Dec(promMensual * multiplicador);
        const desglose = Array.isArray(ev.desglose_mensual_180d) ? ev.desglose_mensual_180d : [];

        let origenLabel = 'Cupo base estándar';
        let origenResumen = 'Estándar de apertura';
        if (origen === 'AUTOMATICO') {
            origenLabel = 'Calculado s/ historial de compras';
            origenResumen = multTxt + ' promedio mensual (180 días)';
        } else if (origen === 'MANUAL') {
            origenLabel = 'Cupo acordado';
            origenResumen = 'Acordado para su cuenta';
        }

        const periodoTexto = (ev.ventana_180d_desde && ev.ventana_180d_hasta)
            ? (ev.ventana_180d_desde + ' al ' + ev.ventana_180d_hasta)
            : 'Últimos 180 días';

        const saldoBase = normalizarMonto2Dec(proy.saldoActual);
        const montoPedido = normalizarMonto2Dec(proy.montoPresupuesto);
        const saldoProy = normalizarMonto2Dec(proy.saldoProyectado);
        const pctUso = cupoVigente > 0 ? Math.min(200, Math.round((saldoProy / cupoVigente) * 1000) / 10) : 0;
        const pctBarra = Math.max(0, Math.min(100, Math.round((Math.max(0, saldoProy) / (cupoVigente || 1)) * 100)));
        const exceso = saldoProy > cupoVigente + 0.005 ? normalizarMonto2Dec(saldoProy - cupoVigente) : 0;
        const disponibleCupo = saldoProy < cupoVigente ? normalizarMonto2Dec(cupoVigente - saldoProy) : 0;

        const maxDias = parseInt(ev.max_dias_significativo, 10) || 0;
        const montoVenc30 = normalizarMonto2Dec(ev.monto_vencido_30d || 0);

        return {
            disponible: true,
            presupuestoId: ec.presupuesto_id || null,
            fechaCorteAR: proy.fechaCorteAR || formatFechaAR(ec.fecha_corte_evaluada),
            clienteNombre: ec.cliente_nombre || ec.codigo_bunker_cliente || '',
            clienteCodigo: ec.cliente_codigo || ec.codigo_bunker_cliente || '',
            clienteCuit: ec.cliente_cuit || '',
            origen: origen,
            origenLabel: origenLabel,
            origenResumen: origenResumen,
            cupoVigente: cupoVigente,
            cupoVigenteFmt: formatMontoAR(cupoVigente),
            reglas: [
                { titulo: multTxt + ' promedio', sub: 'Últimos 180 días (redondeado a $ 50.000)' },
                { titulo: formatMontoEnteroAR(cupoPiso) + ' piso', sub: 'Cupo estándar inicial' },
                { titulo: diasCorte + ' días máx.', sub: 'Sobre comprobantes ≥ ' + formatMontoEnteroAR(umbralSig) }
            ],
            calculo: {
                periodoTexto: periodoTexto,
                cantComprobantes: parseInt(ev.cnt_compras_180d, 10) || 0,
                totalDebitos180d: deb180,
                totalDebitos180dFmt: formatMontoAR(deb180),
                mesesConsiderados: mesesHist,
                mesesConsideradosTxt: mesesTxt,
                promedioMensual: promMensual,
                promedioMensualFmt: formatMontoAR(promMensual),
                multiplicadorTxt: multTxt,
                cupoSinRedondeo: cupoSinRedondeo,
                cupoSinRedondeoFmt: formatMontoAR(cupoSinRedondeo),
                cupoRedondeadoFmt: formatMontoAR(cupoVigente),
                desgloseMensual: desglose.map(m => ({
                    mesLabel: m.mes_label || m.mes_ym,
                    cantComprobantes: m.cant_comprobantes || 0,
                    totalMes: normalizarMonto2Dec(m.total_mes || 0),
                    totalMesFmt: formatMontoAR(m.total_mes || 0)
                })),
                formulaTexto: origen === 'AUTOMATICO'
                    ? (formatMontoAR(deb180) + ' ÷ ' + mesesTxt + (mesesHist === 1 ? ' mes' : ' meses')
                        + ' = ' + formatMontoAR(promMensual) + '/mes × ' + String(multiplicador).replace('.', ',')
                        + ' = ' + formatMontoAR(cupoSinRedondeo)
                        + ' → ' + formatMontoAR(cupoVigente))
                    : null,
                explicacionPiso: 'Las cuentas nuevas o con menos de 2 comprobantes en los últimos 180 días (o cuyo promedio proyectado es menor al piso) operan con el cupo base estándar de ' + formatMontoAR(cupoPiso) + '. El cupo se actualiza automáticamente a medida que crece el historial de compras.',
                explicacionManual: 'Su cuenta opera con un cupo operativo especial de ' + formatMontoAR(cupoVigente) + ' acordado comercialmente, sujeto al plazo máximo general de ' + diasCorte + ' días.'
            },
            estadoHoy: {
                saldoActual: saldoBase,
                saldoActualFmt: formatMontoAR(saldoBase),
                montoPedido: montoPedido,
                montoPedidoFmt: formatMontoAR(montoPedido),
                sumaPresupuesto: Boolean(proy.sumaPresupuesto),
                saldoProyectado: saldoProy,
                saldoProyectadoFmt: formatMontoAR(saldoProy),
                porcentajeUso: pctUso,
                porcentajeBarra: pctBarra,
                enCorte: Boolean(proy.liberacion && proy.liberacion.mostrarEnCliente),
                excesoFmt: exceso > 0 ? formatMontoAR(exceso) : null,
                disponibleFmt: disponibleCupo > 0 ? formatMontoAR(disponibleCupo) : null,
                maxDiasSignificativo: maxDias,
                diasCorte: diasCorte,
                montoVencido30dFmt: montoVenc30 > 0 ? formatMontoAR(montoVenc30) : null,
                opciones: (proy.liberacion && proy.liberacion.mostrarEnCliente && Array.isArray(proy.liberacion.opciones))
                    ? proy.liberacion.opciones
                    : []
            },
            notaPie: 'Solo se computan comprobantes de compras en cuenta corriente (excluye ajustes administrativos, redondeos, devoluciones y movimientos internos).'
        };
    }

    return {
        normalizarMonto2Dec: normalizarMonto2Dec,
        formatMontoAR: formatMontoAR,
        formatMontoEnteroAR: formatMontoEnteroAR,
        formatFechaAR: formatFechaAR,
        formatFechaCortaAR: formatFechaCortaAR,
        resolverTipoDocumentoCorto: resolverTipoDocumentoCorto,
        calcularProyeccionEstadoCuenta: calcularProyeccionEstadoCuenta,
        construirMensajeWhatsappPresupuesto: construirMensajeWhatsappPresupuesto,
        construirDetalleEmailEstadoCuenta: construirDetalleEmailEstadoCuenta,
        construirDatosAnexoFundamentosCupo: construirDatosAnexoFundamentosCupo
    };
}));
