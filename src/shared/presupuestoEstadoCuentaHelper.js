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
        let subestado = 'AL_DIA';
        let tono = 'ok';
        let badgeTexto = 'Cuenta al día';
        let notaEstado = '';
        let filaFinal = null;
        let pieNota = '';
        let conclusion = null;
        const metricas = [];
        const etiquetaPresu = 'Este presupuesto' + (refPresu ? ' (' + refPresu + ')' : '') + ':';
        const diasEst = parseInt(ec.dias_ventana_estandar, 10) || 7;
        const finHabilitadaVisible = Boolean(!esModoSombra && !esExcluido && ec.tiene_financiacion_habilitada);
        const capasArr = Array.isArray(ec.capas_abiertas) ? ec.capas_abiertas : [];
        const cantCapas = capasArr.length;
        const labelCantComp = (adj) => {
            if (cantCapas <= 0) return adj === 'en plazo' ? 'En plazo habitual' : adj;
            return cantCapas === 1
                ? ('1 comprobante ' + adj)
                : (cantCapas + ' comprobantes ' + adj);
        };
        const montoPresuFmt = formatMontoAR(montoPresupuesto);
        const saldoActualFmt = formatMontoAR(saldoActual);
        const saldoProyFmt = formatMontoAR(saldoProyectado);

        // Helper para detectar la fecha tope más próxima en gracia / comodín
        const capasCortesia = finHabilitadaVisible
            ? capasArr.filter(c => c.ventana_codigo === 'ASISTENCIA_CORTESIA')
            : [];
        const capasGracia = finHabilitadaVisible
            ? capasArr.filter(c => c.ventana_codigo === 'GRACIA_NATURAL')
            : [];
        const fechaTopeCortesia = capasCortesia.map(c => c.fecha_vto_comodin_corta).filter(Boolean)[0] || '';
        const fechaTopeGracia = capasGracia.map(c => c.fecha_vto_gracia_corta).filter(Boolean)[0] || '';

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

        // Beneficio opcional por Pago Anticipado (SOLO fuera de corte cuando realmente califica)
        const benRaw = ec && ec.beneficio_pago_anticipado && typeof ec.beneficio_pago_anticipado === 'object'
            ? ec.beneficio_pago_anticipado
            : null;
        const enCorte = Boolean(liberacion && liberacion.mostrarEnCliente);
        const beneficioAnticipadoOpcional = (
            !esLiberadoAnticipado &&
            !motivoNoSuma &&
            sumaPresupuesto &&
            !enCorte &&
            benRaw &&
            benRaw.califica === true &&
            !benRaw.ya_tiene_descuento &&
            normalizarMonto2Dec(benRaw.ahorro_total) > 0.01
        ) ? {
            porcentaje: parseFloat(benRaw.porcentaje) || 0,
            badge: (parseFloat(benRaw.porcentaje) || 0) + '% OFF',
            totalNormalTexto: formatMontoAR(benRaw.total_normal || montoPresupuesto),
            totalConDescuentoTexto: formatMontoAR(benRaw.total_con_descuento),
            totalConDescuento: normalizarMonto2Dec(benRaw.total_con_descuento),
            ahorroTexto: formatMontoAR(benRaw.ahorro_total)
        } : null;

        // Datos de alerta preventiva (solo si NO está en corte, NO es liberado, NO es noSuma)
        const ev = ec && ec.evaluacion_credito && typeof ec.evaluacion_credito === 'object'
            ? ec.evaluacion_credito
            : null;
        const cupoVigenteEv = ev ? normalizarMonto2Dec(ev.cupo_vigente || 0) : 0;
        const diasCorteEv = ev ? (parseInt(ev.dias_corte_antiguedad, 10) || 30) : 30;
        const diasAlertaEv = ev ? (parseInt(ev.dias_alerta_antiguedad, 10) || 21) : 21;
        const maxDiasSigEv = ev ? (parseInt(ev.max_dias_significativo, 10) || 0) : 0;
        const esAlertaPreventiva = Boolean(
            !esLiberadoAnticipado &&
            !motivoNoSuma &&
            !enCorte &&
            saldoActual >= -0.005 &&
            ev &&
            ev.nivel_riesgo === 'ALERTA' &&
            cupoVigenteEv > 0
        );
        const cercaCupoAlerta = Boolean(esAlertaPreventiva && saldoProyectado >= cupoVigenteEv * 0.75);
        const cercaPlazoAlerta = Boolean(esAlertaPreventiva && maxDiasSigEv >= diasAlertaEv);
        const margenCupoAlerta = esAlertaPreventiva ? Math.max(0, normalizarMonto2Dec(cupoVigenteEv - saldoProyectado)) : 0;
        const pctUsoCupoAlerta = esAlertaPreventiva ? Math.round((Math.max(0, saldoProyectado) / cupoVigenteEv) * 100) : 0;

        if (esLiberadoAnticipado) {
            escenario = 'LIBERADO_ANTICIPADO';
            subestado = 'LIBERADO_ANTICIPADO';
            const montoPagadoAnt = formatMontoAR(cobroAnticipadoAplicado > 0 ? cobroAnticipadoAplicado : montoPresupuesto);
            notaEstado = 'Pago anticipado acreditado (' + montoPagadoAnt + '). Pedido liberado para entrega sin sumar a tu Cuenta Corriente.';
            badgeTexto = 'Pago anticipado acreditado';
            tono = mostrarFinanciacion ? 'financiacion' : 'ok';
            conclusion = {
                icono: '✓',
                titulo: 'Este pedido (' + montoPresuFmt + ') ya está saldado y liberado para entrega.',
                detalle: 'El pago anticipado (' + montoPagadoAnt + ') se acreditó aparte y no suma a tu Cuenta Corriente.',
                tono: 'ok'
            };
            metricas.push({
                etiqueta: 'Este pedido',
                valor: montoPresuFmt,
                subtitulo: 'Saldado por anticipado',
                tipo: 'ok',
                tono: 'ok'
            });
            if (saldoActual > 0.005) {
                if (mostrarFinanciacion) {
                    filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                    filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
                    metricas.push({
                        etiqueta: 'Pendiente aparte en Cta. Cte.',
                        valor: saldoActualFmt,
                        subtitulo: formatMontoAR(saldoCapital) + ' comp. + ' + formatMontoAR(financiacionConIva) + ' fin. c/IVA',
                        tipo: 'referencia',
                        tono: 'financiacion'
                    });
                } else {
                    metricas.push({
                        etiqueta: 'Pendiente aparte en Cta. Cte.',
                        valor: saldoActualFmt,
                        subtitulo: cantCapas > 0 ? labelCantComp('en cuenta') : ('Al ' + fechaCorta),
                        tipo: 'referencia',
                        tono: 'neutro'
                    });
                }
                filaFinal = { label: 'PENDIENTE EN CTA. CTE. AL ' + fechaCorta + ':', value: saldoActualFmt, sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
            } else if (saldoActual < -0.005) {
                metricas.push({
                    etiqueta: 'Saldo a tu favor en Cta. Cte.',
                    valor: saldoActualFmt + ' a favor',
                    subtitulo: 'Disponible para próximos pedidos',
                    tipo: 'referencia',
                    tono: 'ok'
                });
                filaFinal = { label: 'SALDO A FAVOR AL ' + fechaCorta + ':', value: saldoActualFmt + ' a favor', sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
            } else {
                metricas.push({
                    etiqueta: 'Pendiente aparte en Cta. Cte.',
                    valor: '$ 0,00',
                    subtitulo: 'Cuenta al día',
                    tipo: 'referencia',
                    tono: 'ok'
                });
                filaFinal = { label: 'PENDIENTE EN CTA. CTE. AL ' + fechaCorta + ':', value: '$ 0,00', sub: 'Este pedido ya quedó saldado por anticipado', cls: 'final-ok' };
            }
            pieNota = notaEstado;
        } else if (motivoNoSuma) {
            escenario = 'NO_SUMA';
            if (motivoNoSuma === 'YA_EN_CC') {
                subestado = 'YA_EN_CC';
                const detalleRef = compRef ? ' (' + compRef + ')' : '';
                notaEstado = 'Este comprobante' + detalleRef + ' ya se encuentra incluido en tu saldo actual al ' + fechaCorta + '. No se suma nuevamente.';
                conclusion = {
                    icono: '✓',
                    titulo: 'Este comprobante' + detalleRef + ' ya forma parte de tu saldo actual al ' + fechaCorta + '.',
                    detalle: 'Se muestra solo como referencia de tu Cuenta Corriente, sin duplicar el importe.',
                    tono: 'neutro'
                };
            } else if (motivoNoSuma === 'ORDEN_RETIRO') {
                subestado = 'NO_SUMA_OTRO';
                notaEstado = 'Orden de retiro / devolución: no suma al saldo de tu Cuenta Corriente.';
                conclusion = {
                    icono: '•',
                    titulo: 'Orden de retiro / devolución.',
                    detalle: 'Este documento no suma al saldo de tu Cuenta Corriente.',
                    tono: 'neutro'
                };
            } else {
                subestado = 'NO_SUMA_OTRO';
                notaEstado = 'Comprobante anulado: no suma al saldo de tu Cuenta Corriente.';
                conclusion = {
                    icono: '•',
                    titulo: 'Comprobante anulado.',
                    detalle: 'No suma al saldo de tu Cuenta Corriente.',
                    tono: 'neutro'
                };
            }

            if (saldoActual > 0.005) {
                if (mostrarFinanciacion) {
                    tono = 'financiacion';
                    badgeTexto = motivoNoSuma === 'YA_EN_CC' ? 'Ya incluido en tu cuenta' : 'Financiación vigente';
                    filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                    filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
                    metricas.push({
                        etiqueta: 'Pendiente de pago al ' + fechaCorta,
                        valor: saldoActualFmt,
                        subtitulo: formatMontoAR(saldoCapital) + ' comp. + ' + formatMontoAR(financiacionConIva) + ' fin. c/IVA',
                        tipo: 'principal',
                        tono: 'financiacion'
                    });
                    filaFinal = { label: 'PENDIENTE ACTUAL AL ' + fechaCorta + ':', value: saldoActualFmt, sub: '', cls: 'final-fin' };
                } else {
                    tono = 'neutro';
                    badgeTexto = motivoNoSuma === 'YA_EN_CC'
                        ? 'Ya incluido en tu cuenta'
                        : (motivoNoSuma === 'ORDEN_RETIRO' ? 'Orden de retiro' : 'Comprobante anulado');
                    metricas.push({
                        etiqueta: 'Pendiente de pago al ' + fechaCorta,
                        valor: saldoActualFmt,
                        subtitulo: cantCapas > 0 ? labelCantComp('en cuenta') : 'Sin sumar este documento',
                        tipo: 'principal',
                        tono: 'neutro'
                    });
                    filaFinal = { label: 'PENDIENTE ACTUAL AL ' + fechaCorta + ':', value: saldoActualFmt, sub: '', cls: 'final-neutro' };
                }
            } else if (saldoActual < -0.005) {
                tono = 'ok';
                badgeTexto = motivoNoSuma === 'YA_EN_CC' ? 'Ya incluido · Saldo a favor' : 'Saldo a tu favor';
                metricas.push({
                    etiqueta: 'Saldo a tu favor al ' + fechaCorta,
                    valor: saldoActualFmt + ' a favor',
                    subtitulo: 'Disponible para próximos pedidos',
                    tipo: 'principal',
                    tono: 'ok'
                });
                filaFinal = { label: 'SALDO A FAVOR AL ' + fechaCorta + ':', value: saldoActualFmt + ' a favor', sub: '', cls: 'final-ok' };
            } else {
                tono = 'ok';
                badgeTexto = motivoNoSuma === 'YA_EN_CC' ? 'Ya incluido · Cuenta al día' : 'Cuenta al día';
                metricas.push({
                    etiqueta: 'Pendiente de pago al ' + fechaCorta,
                    valor: '$ 0,00',
                    subtitulo: 'Cuenta al día',
                    tipo: 'principal',
                    tono: 'ok'
                });
                filaFinal = { label: 'PENDIENTE ACTUAL AL ' + fechaCorta + ':', value: '$ 0,00', sub: '', cls: 'final-ok' };
            }
            pieNota = notaEstado;
        } else if (enCorte) {
            // ESCENARIO 6: Corte por Doble Candado (o espera manual de liberación)
            escenario = (saldoActual > 0.005 && mostrarFinanciacion) ? 'DEUDOR_CON_FINANCIACION' : (saldoActual > 0.005 ? 'DEUDOR_SIN_FINANCIACION' : 'AL_DIA');
            subestado = 'CORTE';
            tono = mostrarFinanciacion ? 'financiacion' : 'corte';
            badgeTexto = liberacion.pendienteManual ? 'En espera de confirmación' : 'Requiere confirmación para entrega';

            let detalleCorte = 'Este pedido aguarda confirmación de pago para habilitar la entrega.';
            if (liberacion.motivoCorte === 'MONTO_Y_ANTIGUEDAD') {
                detalleCorte = 'Con este pedido se supera tu cupo operativo de ' + formatMontoAR(liberacion.cupoVigente)
                    + ' por ' + formatMontoAR(liberacion.excesoCupo)
                    + ' y registrás comprobantes con más de ' + liberacion.diasCorte + ' días (' + formatMontoAR(liberacion.montoVencido30d) + ').';
            } else if (liberacion.motivoCorte === 'ANTIGUEDAD') {
                detalleCorte = 'Registrás comprobantes con más de ' + liberacion.diasCorte + ' días por ' + formatMontoAR(liberacion.montoVencido30d)
                    + ' (cupo operativo: ' + formatMontoAR(liberacion.cupoVigente) + ').';
            } else if (liberacion.motivoCorte === 'MONTO') {
                detalleCorte = 'Con este pedido se supera tu cupo operativo de ' + formatMontoAR(liberacion.cupoVigente)
                    + ' por ' + formatMontoAR(liberacion.excesoCupo) + '.';
            }

            conclusion = {
                icono: '!',
                titulo: 'Para habilitar la entrega de este pedido (' + montoPresuFmt + '), elegí una de las opciones de abajo.',
                detalle: detalleCorte,
                tono: tono
            };

            const subSaldoHoyCorte = saldoActual <= 0.005
                ? 'Sin pendientes'
                : (mostrarFinanciacion
                    ? (formatMontoAR(saldoCapital) + ' comp. + ' + formatMontoAR(financiacionConIva) + ' fin. c/IVA')
                    : labelCantComp('en cuenta'));

            metricas.push({
                etiqueta: 'Pendiente de pago hoy',
                valor: saldoActualFmt,
                subtitulo: subSaldoHoyCorte,
                tipo: 'principal',
                tono: saldoActual <= 0.005 ? 'ok' : (mostrarFinanciacion ? 'financiacion' : 'neutro')
            });
            metricas.push({
                etiqueta: 'Este pedido',
                valor: montoPresuFmt,
                subtitulo: 'A confirmar entrega',
                tipo: 'principal',
                tono: 'neutro'
            });
            metricas.push({
                etiqueta: 'Pendiente total vs. cupo',
                valor: saldoProyFmt,
                subtitulo: 'Cupo operativo: ' + formatMontoAR(liberacion.cupoVigente),
                tipo: 'alerta',
                tono: tono
            });

            if (saldoActual > 0.005 && mostrarFinanciacion) {
                filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
                filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
                filasProyeccion.push({ label: 'Pendiente de pago hoy al ' + fechaCorta + ':', value: saldoActualFmt, cls: 'row-subtotal' });
            } else {
                filasProyeccion.push({ label: 'Pendiente de pago hoy al ' + fechaCorta + ':', value: saldoActualFmt, cls: '' });
            }
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: '+ ' + montoPresuFmt, cls: '' });
                filaFinal = { label: 'PENDIENTE TOTAL CON ESTE PEDIDO:', value: saldoProyFmt, sub: '', cls: mostrarFinanciacion ? 'final-fin' : 'final-neutro' };
            } else {
                filaFinal = { label: 'PENDIENTE DE PAGO AL ' + fechaCorta + ':', value: saldoActualFmt, sub: '', cls: mostrarFinanciacion ? 'final-fin' : 'final-neutro' };
            }
        } else if (saldoActual < -0.005) {
            // ESCENARIO 7: Saldo a favor disponible
            tono = 'ok';
            badgeTexto = 'Saldo a tu favor';
            filasProyeccion.push({ label: 'Saldo a tu favor al ' + fechaCorta + ':', value: '- ' + saldoActualFmt, cls: 'val-ok' });
            metricas.push({
                etiqueta: 'Saldo a tu favor hoy',
                valor: saldoActualFmt + ' a favor',
                subtitulo: 'Crédito disponible',
                tipo: 'principal',
                tono: 'ok'
            });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: montoPresuFmt, cls: '' });
                metricas.push({
                    etiqueta: 'Este pedido',
                    valor: montoPresuFmt,
                    subtitulo: saldoProyectado > 0.005 ? 'Descuenta tu saldo a favor' : 'Cubierto con tu saldo a favor',
                    tipo: 'principal',
                    tono: 'neutro'
                });
                if (saldoProyectado > 0.005) {
                    escenario = 'A_FAVOR_PARCIAL';
                    subestado = 'A_FAVOR_PARCIAL';
                    conclusion = {
                        icono: '✓',
                        titulo: 'Tu saldo a favor (' + saldoActualFmt + ') se descuenta de este pedido.',
                        detalle: 'El pendiente restante (' + saldoProyFmt + ') ingresa directo en tu Cuenta Corriente'
                            + (finHabilitadaVisible ? ' (plazo habitual de ' + diasEst + ' días desde la entrega, sin cargo).' : '.'),
                        tono: 'ok'
                    };
                    metricas.push({
                        etiqueta: 'Pendiente tras descontar crédito',
                        valor: saldoProyFmt,
                        subtitulo: 'Ingresa en Cta. Cte.',
                        tipo: 'referencia',
                        tono: 'neutro'
                    });
                    filaFinal = { label: 'PENDIENTE TRAS DESCONTAR CRÉDITO:', value: saldoProyFmt, sub: '', cls: 'final-neutro' };
                } else if (saldoProyectado < -0.005) {
                    escenario = 'A_FAVOR_REMANENTE';
                    subestado = 'A_FAVOR_CUBIERTO';
                    conclusion = {
                        icono: '✓',
                        titulo: 'Este pedido (' + montoPresuFmt + ') queda 100% cubierto con tu saldo a favor.',
                        detalle: 'No tenés que abonar nada hoy; te quedan ' + saldoProyFmt + ' a favor para próximos pedidos.',
                        tono: 'ok'
                    };
                    metricas.push({
                        etiqueta: 'Te queda a tu favor',
                        valor: saldoProyFmt + ' a favor',
                        subtitulo: 'A abonar hoy: $ 0,00',
                        tipo: 'referencia',
                        tono: 'ok'
                    });
                    filaFinal = { label: 'TE QUEDA A TU FAVOR TRAS ESTE PEDIDO:', value: saldoProyFmt + ' a favor', sub: 'A abonar hoy: $ 0,00', cls: 'final-ok' };
                } else {
                    escenario = 'A_FAVOR_EXACTO';
                    subestado = 'A_FAVOR_CUBIERTO';
                    conclusion = {
                        icono: '✓',
                        titulo: 'Este pedido (' + montoPresuFmt + ') queda 100% cubierto con tu saldo a favor.',
                        detalle: 'No tenés que abonar nada hoy; tu cuenta queda al día ($ 0,00).',
                        tono: 'ok'
                    };
                    metricas.push({
                        etiqueta: 'Pendiente tras descontar crédito',
                        valor: '$ 0,00',
                        subtitulo: 'Cubierto con tu saldo a favor',
                        tipo: 'referencia',
                        tono: 'ok'
                    });
                    filaFinal = { label: 'PENDIENTE TRAS ESTE PEDIDO:', value: '$ 0,00', sub: 'Cubierto con su saldo a favor', cls: 'final-ok' };
                }
                pieNota = 'El saldo a favor disponible al ' + fechaCorta + ' se descuenta del total de este presupuesto.';
            } else {
                escenario = 'A_FAVOR';
                subestado = 'A_FAVOR_CUBIERTO';
                conclusion = {
                    icono: '✓',
                    titulo: 'Tenés un saldo a tu favor de ' + saldoActualFmt + '.',
                    detalle: 'Disponible para descontar de tu próximo pedido.',
                    tono: 'ok'
                };
                filaFinal = { label: 'SALDO A TU FAVOR AL ' + fechaCorta + ':', value: saldoActualFmt + ' a favor', sub: '', cls: 'final-ok' };
            }
        } else if (saldoActual > 0.005 && mostrarFinanciacion) {
            // ESCENARIO 4: Financiación vigente dentro del cupo (< 30 días), o con Alerta preventiva
            escenario = 'DEUDOR_CON_FINANCIACION';
            subestado = esAlertaPreventiva ? 'ALERTA_CUPO' : 'FINANCIACION';
            tono = 'financiacion';
            badgeTexto = esAlertaPreventiva
                ? (cercaCupoAlerta ? 'Financiación · Cerca de tu cupo' : 'Financiación · Plazo próximo')
                : 'Financiación vigente';

            let detalleFin = 'Este nuevo pedido no genera financiación dentro de los ' + diasEst + ' días habituales desde su entrega. En comprobantes anteriores corre financiación diaria; podés hacer pagos parciales en cualquier momento.';
            if (esAlertaPreventiva && cercaCupoAlerta) {
                detalleFin += ' Te deja en el ' + pctUsoCupoAlerta + '% de tu cupo operativo de ' + formatMontoAR(cupoVigenteEv) + '.';
            }

            conclusion = {
                icono: '•',
                titulo: 'Este pedido (' + montoPresuFmt + ') ingresa en tu Cuenta Corriente.',
                detalle: detalleFin,
                tono: 'financiacion'
            };

            metricas.push({
                etiqueta: 'Pendiente de pago hoy',
                valor: saldoActualFmt,
                subtitulo: formatMontoAR(saldoCapital) + ' comp. + ' + formatMontoAR(financiacionConIva) + ' fin. c/IVA',
                tipo: 'principal',
                tono: 'financiacion'
            });
            if (sumaPresupuesto) {
                metricas.push({
                    etiqueta: 'Este pedido',
                    valor: montoPresuFmt,
                    subtitulo: 'Ingresa en Cta. Cte.',
                    tipo: 'principal',
                    tono: 'neutro'
                });
                metricas.push({
                    etiqueta: esAlertaPreventiva ? 'Pendiente total vs. cupo' : 'Pendiente total con este pedido',
                    valor: saldoProyFmt,
                    subtitulo: esAlertaPreventiva
                        ? (pctUsoCupoAlerta + '% del cupo de ' + formatMontoAR(cupoVigenteEv))
                        : 'Al sumarlo · dentro de tu cupo',
                    tipo: 'referencia',
                    tono: esAlertaPreventiva ? 'alerta' : 'neutro'
                });
            }

            filasProyeccion.push({ label: 'Comprobantes pendientes al ' + fechaCorta + ':', value: formatMontoAR(saldoCapital), cls: '' });
            filasProyeccion.push({ label: 'Financiación vigente (c/IVA):', value: '+ ' + formatMontoAR(financiacionConIva), cls: 'val-fin' });
            filasProyeccion.push({ label: 'Pendiente de pago hoy al ' + fechaCorta + ':', value: saldoActualFmt, cls: 'row-subtotal' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: '+ ' + montoPresuFmt, cls: '' });
                filaFinal = { label: 'PENDIENTE TOTAL CON ESTE PEDIDO:', value: saldoProyFmt, sub: '', cls: 'final-fin' };
                pieNota = 'Este nuevo pedido no genera financiación dentro de los plazos habituales desde su entrega. Podés realizar pagos parciales en cualquier momento.';
            } else {
                filaFinal = { label: 'PENDIENTE DE PAGO AL ' + fechaCorta + ':', value: saldoActualFmt, sub: '', cls: 'final-fin' };
            }
        } else if (saldoActual > 0.005) {
            // ESCENARIOS 2, 3 y 5 (con saldo pendiente en cuenta, sin financiación devengada)
            escenario = 'DEUDOR_SIN_FINANCIACION';
            const tieneCortesia = capasCortesia.length > 0;
            const tieneGracia = !tieneCortesia && capasGracia.length > 0;
            const fechaTope = tieneCortesia ? fechaTopeCortesia : (tieneGracia ? fechaTopeGracia : '');

            if (esAlertaPreventiva) {
                subestado = 'ALERTA_CUPO';
                tono = 'alerta';
                badgeTexto = cercaCupoAlerta ? 'Cerca de tu cupo' : 'Plazo próximo al límite';
                const motivoAlerta = cercaCupoAlerta
                    ? ('Con este pedido quedás en el ' + pctUsoCupoAlerta + '% de tu cupo operativo de ' + formatMontoAR(cupoVigenteEv)
                        + ' (margen disponible: ' + formatMontoAR(margenCupoAlerta) + ').')
                    : ('Tenés comprobantes próximos al plazo máximo de ' + diasCorteEv + ' días (cupo operativo: ' + formatMontoAR(cupoVigenteEv) + ').');
                conclusion = {
                    icono: '!',
                    titulo: 'Este pedido (' + montoPresuFmt + ') ingresa en tu Cuenta Corriente.',
                    detalle: motivoAlerta + ' Podés abonar a cuenta cuando te quede cómodo para mantener tus próximos pedidos ágiles.',
                    tono: 'alerta'
                };
                metricas.push({
                    etiqueta: 'Pendiente de pago hoy',
                    valor: saldoActualFmt,
                    subtitulo: finHabilitadaVisible ? labelCantComp('sin cargos hoy') : labelCantComp('en cuenta'),
                    tipo: 'principal',
                    tono: 'neutro'
                });
                if (sumaPresupuesto) {
                    metricas.push({
                        etiqueta: 'Este pedido',
                        valor: montoPresuFmt,
                        subtitulo: 'Ingresa en Cta. Cte.',
                        tipo: 'principal',
                        tono: 'neutro'
                    });
                    metricas.push({
                        etiqueta: 'Pendiente total vs. cupo',
                        valor: saldoProyFmt,
                        subtitulo: pctUsoCupoAlerta + '% del cupo de ' + formatMontoAR(cupoVigenteEv),
                        tipo: 'referencia',
                        tono: 'alerta'
                    });
                }
            } else if (tieneCortesia || tieneGracia) {
                subestado = 'CORTESIA';
                tono = 'cortesia';
                badgeTexto = tieneCortesia ? 'Comodín activo · Sin cargos' : 'Días de gracia · Sin cargos';
                const nombreEtapa = tieneCortesia ? 'comodín de cortesía' : 'días de gracia';
                conclusion = {
                    icono: '•',
                    titulo: 'Este pedido (' + montoPresuFmt + ') ingresa en tu Cuenta Corriente.',
                    detalle: 'No necesitás abonar nada hoy. Tenés comprobantes en ' + nombreEtapa
                        + (fechaTope ? ' sin cargo hasta el ' + fechaTope : ' sin cargo')
                        + '; regularizándolos antes evitás cargos de financiación.',
                    tono: 'cortesia'
                };
                metricas.push({
                    etiqueta: 'Pendiente de pago hoy',
                    valor: saldoActualFmt,
                    subtitulo: labelCantComp('sin cargos hoy'),
                    tipo: 'principal',
                    tono: 'neutro'
                });
                if (sumaPresupuesto) {
                    metricas.push({
                        etiqueta: 'Este pedido',
                        valor: montoPresuFmt,
                        subtitulo: 'Ingresa en Cta. Cte.',
                        tipo: 'principal',
                        tono: 'neutro'
                    });
                    metricas.push({
                        etiqueta: 'Pendiente total con este pedido',
                        valor: saldoProyFmt,
                        subtitulo: 'Al sumarlo · dentro de tu cupo',
                        tipo: 'referencia',
                        tono: 'neutro'
                    });
                }
            } else {
                // ESCENARIO 2: Pendientes en plazo con cupo habilitado (caso real #8234989)
                subestado = 'EN_REGLA';
                tono = 'en-plazo';
                badgeTexto = 'En plazo · Cupo habilitado';
                const fraseCompPend = cantCapas === 1
                    ? 'Tenés 1 comprobante pendiente'
                    : (cantCapas > 1 ? ('Tenés ' + cantCapas + ' comprobantes pendientes') : 'Tenés saldo pendiente');
                conclusion = {
                    icono: '✓',
                    titulo: 'Este pedido (' + montoPresuFmt + ') ingresa directo en tu Cuenta Corriente.',
                    detalle: finHabilitadaVisible
                        ? (fraseCompPend + ' dentro del plazo habitual y tu cupo está habilitado: no necesitás abonar nada hoy para recibirlo (plazo habitual de ' + diasEst + ' días desde la entrega, sin cargo).')
                        : (fraseCompPend + ' y tu cupo está habilitado: no necesitás abonar nada hoy para recibirlo.'),
                    tono: 'en-plazo'
                };
                metricas.push({
                    etiqueta: 'Pendiente de pago hoy',
                    valor: saldoActualFmt,
                    subtitulo: finHabilitadaVisible ? labelCantComp('en plazo') : labelCantComp('en cuenta'),
                    tipo: 'principal',
                    tono: 'neutro'
                });
                if (sumaPresupuesto) {
                    metricas.push({
                        etiqueta: 'Este pedido',
                        valor: montoPresuFmt,
                        subtitulo: 'Ingresa en Cta. Cte.',
                        tipo: 'principal',
                        tono: 'neutro'
                    });
                    metricas.push({
                        etiqueta: 'Pendiente total con este pedido',
                        valor: saldoProyFmt,
                        subtitulo: 'Al sumarlo · dentro de tu cupo',
                        tipo: 'referencia',
                        tono: 'neutro'
                    });
                }
            }

            // Filas clásicas limpias (sin "Financiación actual: $ 0,00")
            filasProyeccion.push({ label: 'Pendiente de pago hoy al ' + fechaCorta + ':', value: saldoActualFmt, cls: '' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: '+ ' + montoPresuFmt, cls: '' });
                filaFinal = { label: 'PENDIENTE TOTAL CON ESTE PEDIDO:', value: saldoProyFmt, sub: '', cls: 'final-neutro' };
                pieNota = 'La suma contempla los comprobantes pendientes registrados al ' + fechaCorta + ' más este presupuesto.';
            } else {
                filaFinal = { label: 'PENDIENTE DE PAGO AL ' + fechaCorta + ':', value: saldoActualFmt, sub: '', cls: 'final-neutro' };
            }
        } else {
            // ESCENARIOS 1 y 5 (con saldo $ 0,00)
            escenario = 'AL_DIA';
            if (esAlertaPreventiva && sumaPresupuesto) {
                subestado = 'ALERTA_CUPO';
                tono = 'alerta';
                badgeTexto = 'Cerca de tu cupo';
                conclusion = {
                    icono: '!',
                    titulo: 'Este pedido (' + montoPresuFmt + ') ingresa en tu Cuenta Corriente.',
                    detalle: 'No tenés comprobantes pendientes hoy; con este pedido quedás en el ' + pctUsoCupoAlerta
                        + '% de tu cupo operativo de ' + formatMontoAR(cupoVigenteEv)
                        + ' (margen disponible: ' + formatMontoAR(margenCupoAlerta) + ').',
                    tono: 'alerta'
                };
                metricas.push({
                    etiqueta: 'Pendiente de pago hoy',
                    valor: '$ 0,00',
                    subtitulo: 'Sin comprobantes pendientes',
                    tipo: 'principal',
                    tono: 'ok'
                });
                metricas.push({
                    etiqueta: 'Este pedido',
                    valor: montoPresuFmt,
                    subtitulo: pctUsoCupoAlerta + '% del cupo de ' + formatMontoAR(cupoVigenteEv),
                    tipo: 'referencia',
                    tono: 'alerta'
                });
            } else {
                subestado = 'AL_DIA';
                tono = 'ok';
                badgeTexto = 'Cuenta al día';
                conclusion = {
                    icono: '✓',
                    titulo: sumaPresupuesto
                        ? ('Este pedido (' + montoPresuFmt + ') ingresa directo en tu Cuenta Corriente.')
                        : 'Tu cuenta está al día ($ 0,00).',
                    detalle: finHabilitadaVisible
                        ? ('No tenés comprobantes pendientes: no necesitás abonar nada hoy (plazo habitual de ' + diasEst + ' días desde la entrega, sin cargo).')
                        : 'No tenés comprobantes pendientes: no necesitás abonar nada hoy.',
                    tono: 'ok'
                };
                metricas.push({
                    etiqueta: 'Pendiente de pago hoy',
                    valor: '$ 0,00',
                    subtitulo: 'Sin comprobantes pendientes',
                    tipo: 'principal',
                    tono: 'ok'
                });
                if (sumaPresupuesto) {
                    metricas.push({
                        etiqueta: 'Este pedido',
                        valor: montoPresuFmt,
                        subtitulo: 'Ingresa en Cta. Cte.',
                        tipo: 'principal',
                        tono: 'neutro'
                    });
                }
            }
            filasProyeccion.push({ label: 'Pendiente de pago hoy al ' + fechaCorta + ':', value: '$ 0,00', cls: 'val-ok' });
            if (sumaPresupuesto) {
                filasProyeccion.push({ label: etiquetaPresu, value: montoPresuFmt, cls: '' });
                filaFinal = { label: 'PENDIENTE TOTAL CON ESTE PEDIDO:', value: saldoProyFmt, sub: '', cls: 'final-ok' };
                pieNota = 'Cuenta sin comprobantes pendientes al ' + fechaCorta + '.';
            } else {
                filaFinal = { label: 'PENDIENTE DE PAGO AL ' + fechaCorta + ':', value: '$ 0,00', sub: '', cls: 'final-ok' };
            }
        }

        // Texto resumido de saldo actual para Email / WhatsApp
        let saldoActualTextoSimple = '$ 0,00';
        if (saldoActual > 0.005) saldoActualTextoSimple = saldoActualFmt;
        else if (saldoActual < -0.005) saldoActualTextoSimple = saldoActualFmt + ' a favor';

        return {
            tieneCuenta: true,
            escenario: escenario,
            subestado: subestado,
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
            esAlertaPreventiva: esAlertaPreventiva,
            cupoVigenteAlerta: esAlertaPreventiva ? cupoVigenteEv : 0,
            pctUsoCupoAlerta: esAlertaPreventiva ? pctUsoCupoAlerta : 0,
            notaEstado: notaEstado,
            conclusion: conclusion,
            metricas: metricas,
            beneficioAnticipadoOpcional: beneficioAnticipadoOpcional,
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

        const benOpcTag = proy.beneficioAnticipadoOpcional
            ? (' · Anticipado: ' + proy.beneficioAnticipadoOpcional.totalConDescuentoTexto + ' (' + proy.beneficioAnticipadoOpcional.badge + ')')
            : '';
        const finVisWa = Boolean(!proy.esModoSombra && !proy.esExcluido && ec.tiene_financiacion_habilitada);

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
                linea2 = 'Para confirmar entrega, transferí a LAMDA.SER.MARTIN: '
                    + formatMontoAR(lib.opciones[0].monto) + ' (anticipo parcial) o '
                    + formatMontoAR(lib.opciones[1].monto) + tagAnt + '.';
            } else if (lib.ordenEscenario === 'ANTICIPADO_PRIMERO') {
                const detMot = lib.motivoCorte === 'ANTIGUEDAD' || lib.motivoCorte === 'MONTO_Y_ANTIGUEDAD'
                    ? (' (comprobantes >' + lib.diasCorte + ' días · cupo ' + cupoFmt + ')')
                    : (' (cupo ' + cupoFmt + ')');
                linea1 = headBase + ' (' + montoFmt + '). Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual) + detMot + '.';
                linea2 = 'Para confirmar entrega, transferí a LAMDA.SER.MARTIN: '
                    + formatMontoAR(lib.opciones[0].monto) + tagAnt + ' o '
                    + formatMontoAR(lib.opciones[1].monto) + ' (regularizar cuenta).';
            } else {
                linea1 = headBase + ' (' + montoFmt + '). Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual)
                    + ' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado) + ' (cupo ' + cupoFmt + ').';
                linea2 = 'Para confirmar entrega, transferí a LAMDA.SER.MARTIN: desde '
                    + formatMontoAR(lib.opciones[0].monto) + ' (a cuenta) o '
                    + formatMontoAR(lib.opciones[1].monto) + tagAnt + '.';
            }
        } else if (proy.motivoNoSuma === 'YA_EN_CC') {
            linea1 = montoFmt
                ? (headBase + ' (' + montoFmt + ', incluido en cuenta).')
                : (headBase + ' (incluido en cuenta).');
            if (proy.mostrarFinanciacion) {
                linea2 = 'Pendiente al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                    + ' (Comp. ' + formatMontoAR(proy.saldoCapital)
                    + ' + Fin. ' + formatMontoAR(proy.financiacionConIva) + ').';
            } else if (proy.saldoActual > 0.005) {
                linea2 = 'Pendiente al ' + f + ': ' + formatMontoAR(proy.saldoActual) + '.';
            } else if (proy.saldoActual < -0.005) {
                linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual) + ' a favor al ' + f + '.';
            } else {
                linea2 = 'Cuenta al día al ' + f + ' ($ 0,00 pendiente).';
            }
        } else if (proy.motivoNoSuma === 'ORDEN_RETIRO' || proy.motivoNoSuma === 'ANULADO') {
            linea1 = headBase + '.';
            if (proy.mostrarFinanciacion) {
                linea2 = 'Pendiente al ' + f + ': ' + formatMontoAR(proy.saldoActual)
                    + ' (Comp. ' + formatMontoAR(proy.saldoCapital)
                    + ' + Fin. ' + formatMontoAR(proy.financiacionConIva) + ').';
            } else if (proy.saldoActual < -0.005) {
                linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual) + ' a favor al ' + f + '.';
            } else if (Math.abs(proy.saldoActual) <= 0.005) {
                linea2 = 'Cuenta al día al ' + f + ' ($ 0,00 pendiente).';
            } else {
                linea2 = 'Pendiente al ' + f + ': ' + formatMontoAR(proy.saldoActual) + '.';
            }
        } else {
            switch (proy.subestado) {
                case 'AL_DIA':
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · ingresa en Cta. Cte.).') : (headBase + '.');
                    linea2 = 'Cuenta al día al ' + f + ' ($ 0,00 pendiente)' + benOpcTag + '.';
                    break;
                case 'EN_REGLA':
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · ingresa en Cta. Cte.).') : (headBase + '.');
                    linea2 = benOpcTag
                        ? ('Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual)
                            + (proy.sumaPresupuesto ? (' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado)) : '')
                            + benOpcTag + '.')
                        : ('Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual) + (finVisWa ? ' en plazo' : '')
                            + (proy.sumaPresupuesto ? (' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado)) : '')
                            + '.');
                    break;
                case 'CORTESIA': {
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · ingresa en Cta. Cte.).') : (headBase + '.');
                    const capasAll = Array.isArray(ec.capas_abiertas) ? ec.capas_abiertas : [];
                    const fTope = capasAll.map(c => c.fecha_vto_comodin_corta || c.fecha_vto_gracia_corta).filter(Boolean)[0] || '';
                    const notaPlazo = fTope ? (' (sin cargo hasta ' + fTope + ')') : ' (sin cargo hoy)';
                    linea2 = 'Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual) + notaPlazo
                        + (proy.sumaPresupuesto ? (' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado)) : '')
                        + benOpcTag + '.';
                    break;
                }
                case 'ALERTA_CUPO':
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · ingresa en Cta. Cte.).') : (headBase + '.');
                    if (proy.saldoActual <= 0.005) {
                        linea2 = 'Cuenta al día al ' + f + ' ($ 0,00 pendiente) · Cupo operativo: ' + formatMontoAR(proy.cupoVigenteAlerta) + benOpcTag + '.';
                    } else {
                        linea2 = 'Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual)
                            + (proy.sumaPresupuesto ? (' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado)) : '')
                            + ' (cupo ' + formatMontoAR(proy.cupoVigenteAlerta) + ')' + benOpcTag + '.';
                    }
                    break;
                case 'FINANCIACION':
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · ingresa en Cta. Cte.).') : (headBase + '.');
                    linea2 = 'Pendiente hoy (' + f + '): ' + formatMontoAR(proy.saldoActual)
                        + ' (Comp. ' + formatMontoAR(proy.saldoCapital)
                        + ' + Fin. ' + formatMontoAR(proy.financiacionConIva) + ')'
                        + (proy.sumaPresupuesto ? (' · Total con este pedido: ' + formatMontoAR(proy.saldoProyectado)) : '')
                        + benOpcTag + '.';
                    break;
                case 'A_FAVOR_PARCIAL':
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · descuenta saldo a favor).') : (headBase + '.');
                    linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual)
                        + ' a favor al ' + f + ' · Pendiente tras descuento: ' + formatMontoAR(proy.saldoProyectado) + '.';
                    break;
                case 'A_FAVOR_CUBIERTO':
                    if (proy.escenario === 'A_FAVOR_REMANENTE') {
                        linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · cubierto con saldo a favor).') : (headBase + '.');
                        linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual)
                            + ' a favor al ' + f + ' · Te quedan ' + formatMontoAR(proy.saldoProyectado) + ' a favor.';
                    } else if (proy.escenario === 'A_FAVOR_EXACTO') {
                        linea1 = montoFmt ? (headBase + ' (' + montoFmt + ' · cubierto con saldo a favor).') : (headBase + '.');
                        linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual)
                            + ' a favor al ' + f + ' · Pendiente resultante: $ 0,00.';
                    } else {
                        linea1 = headBase + '.';
                        linea2 = 'Tenés ' + formatMontoAR(proy.saldoActual) + ' a favor al ' + f + '.';
                    }
                    break;
                default:
                    linea1 = montoFmt ? (headBase + ' (' + montoFmt + ').') : (headBase + '.');
                    linea2 = 'Pendiente al ' + f + ': ' + proy.saldoActualTextoSimple + '.';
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

        // Primera fila: veredicto claro de qué ocurre con este pedido
        let condicionTxt = '';
        if (proy.esLiberadoAnticipado) {
            condicionTxt = 'Pago anticipado acreditado — Liberado para entrega';
        } else if (proy.motivoNoSuma === 'YA_EN_CC') {
            condicionTxt = 'Ya incluido en su saldo actual' + (proy.comprobanteCcRef ? ' (' + proy.comprobanteCcRef + ')' : '');
        } else if (proy.motivoNoSuma === 'ORDEN_RETIRO') {
            condicionTxt = 'Orden de retiro (no suma al saldo)';
        } else if (proy.motivoNoSuma === 'ANULADO') {
            condicionTxt = 'Anulado (no suma al saldo)';
        } else if (proy.subestado === 'CORTE') {
            condicionTxt = 'Requiere confirmación para habilitar la entrega';
        } else if (proy.subestado === 'A_FAVOR_CUBIERTO') {
            condicionTxt = 'Cubierto 100% con tu saldo a favor (no requiere pago)';
        } else if (proy.subestado === 'A_FAVOR_PARCIAL') {
            condicionTxt = 'Descuenta tu saldo a favor; el pendiente restante ingresa en Cuenta Corriente';
        } else if (proy.subestado === 'EN_REGLA') {
            condicionTxt = 'Ingresa directo en Cuenta Corriente (comprobantes previos en plazo, sin pago requerido hoy)';
        } else if (proy.subestado === 'AL_DIA') {
            condicionTxt = 'Ingresa directo en Cuenta Corriente (cuenta al día, sin pendientes)';
        } else if (proy.subestado === 'CORTESIA') {
            condicionTxt = 'Ingresa en Cuenta Corriente (' + proy.badgeTexto + ')';
        } else if (proy.subestado === 'ALERTA_CUPO') {
            condicionTxt = 'Ingresa en Cuenta Corriente (cerca de tu cupo operativo)';
        } else if (proy.subestado === 'FINANCIACION') {
            condicionTxt = 'Ingresa en Cuenta Corriente (sin cargo dentro del plazo habitual)';
        }
        if (condicionTxt) {
            filas.push({ label: 'Condición de este pedido', value: condicionTxt });
        }

        if (proy.mostrarFinanciacion) {
            filas.push({ label: 'Comprobantes pendientes al ' + f, value: formatMontoAR(proy.saldoCapital) });
            filas.push({ label: 'Financiación vigente (c/IVA)', value: '+ ' + formatMontoAR(proy.financiacionConIva) });
            filas.push({ label: 'Pendiente de pago hoy al ' + f, value: formatMontoAR(proy.saldoActual) });
        } else if (proy.saldoActual < -0.005) {
            filas.push({ label: 'Saldo a tu favor hoy al ' + f, value: formatMontoAR(proy.saldoActual) + ' a favor' });
        } else if (Math.abs(proy.saldoActual) <= 0.005) {
            filas.push({ label: 'Pendiente de pago hoy al ' + f, value: '$ 0,00 (Cuenta al día)' });
        } else {
            filas.push({ label: 'Pendiente de pago hoy al ' + f, value: formatMontoAR(proy.saldoActual) });
        }

        if (!proy.esLiberadoAnticipado && !proy.motivoNoSuma && proy.sumaPresupuesto) {
            const esAlDiaSimple = Math.abs(proy.saldoActual) <= 0.005 && !proy.esAlertaPreventiva && proy.subestado !== 'CORTE';
            filas.push({ label: 'Importe de este presupuesto', value: formatMontoAR(proy.montoPresupuesto) });
            if (proy.escenario === 'A_FAVOR_PARCIAL') {
                filas.push({ label: 'Pendiente tras descontar saldo a favor', value: formatMontoAR(proy.saldoProyectado) });
            } else if (proy.escenario === 'A_FAVOR_REMANENTE') {
                filas.push({ label: 'Saldo remanente a tu favor', value: formatMontoAR(proy.saldoProyectado) + ' a favor (A abonar hoy: $ 0,00)' });
            } else if (proy.escenario === 'A_FAVOR_EXACTO') {
                filas.push({ label: 'Pendiente resultante', value: '$ 0,00 (Cubierto con saldo a favor)' });
            } else if (!esAlDiaSimple) {
                filas.push({ label: 'Pendiente total con este pedido', value: formatMontoAR(proy.saldoProyectado) });
            }
        }

        if (proy.subestado === 'ALERTA_CUPO' && proy.cupoVigenteAlerta > 0) {
            filas.push({
                label: 'Cupo operativo en Cta. Cte.',
                value: formatMontoAR(proy.cupoVigenteAlerta) + ' (uso proyectado: ' + proy.pctUsoCupoAlerta + '%)'
            });
        }

        if (proy.beneficioAnticipadoOpcional) {
            const bo = proy.beneficioAnticipadoOpcional;
            filas.push({
                label: 'Opción con Pago Anticipado (' + bo.badge + ')',
                value: bo.totalConDescuentoTexto + ' (antes ' + bo.totalNormalTexto + ', ahorrás ' + bo.ahorroTexto + ')'
            });
        }

        if (proy.liberacion && proy.liberacion.mostrarEnCliente && !proy.motivoNoSuma && !proy.esLiberadoAnticipado) {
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
            subestado: proy.subestado,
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
