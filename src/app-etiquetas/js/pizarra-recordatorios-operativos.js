/**
 * Módulo Frontend: Recordatorios y Notas Operativas (Resguardos Cíclicos Críticos + Puntuales)
 * Sistema LAMDA — Pizarra Principal & Menú Principal
 *
 * Características:
 * - Cero ruido en la Pizarra fuera de ventana; destaque visual claro cuando se activa.
 * - Doble nivel de resguardo ante urgencias: Minimizar ahora (franja 1 línea por hoy) + Posponer en BD.
 * - Chip persistente en `.pizarra-top-actions` cuando hay avisos pospuestos.
 * - Inmune al botón "Limpiar realizados".
 * - Gestor modal completo con buscador acumulativo universal (Política Universal LAMDA).
 * - Vista previa segura en Pizarra sin modificar datos reales.
 */
(function () {
  'use strict';

  const MINIMIZED_KEY = 'lamda_rec_op_minimized_map';
  const CATEGORIA_META = {
    INFRAESTRUCTURA: { label: 'Infraestructura', icon: '📡', badgeBg: '#ffedd5', badgeColor: '#9a3412', headerLabel: 'RESGUARDO DE INFRAESTRUCTURA CRÍTICA' },
    FISCAL_ADMIN: { label: 'Fiscal / Admin', icon: '🧾', badgeBg: '#e0e7ff', badgeColor: '#3730a3', headerLabel: 'RECORDATORIO FISCAL / ADMINISTRATIVO' },
    DEPOSITO_EQUIPO: { label: 'Depósito / Equipo', icon: '🛠️', badgeBg: '#e0f2fe', badgeColor: '#075985', headerLabel: 'MANTENIMIENTO DE DEPÓSITO / EQUIPO' },
    OPERATIVO: { label: 'Nota Operativa', icon: '📌', badgeBg: '#f3e8ff', badgeColor: '#6b21a8', headerLabel: 'RECORDATORIO OPERATIVO' }
  };

  const PRIORIDAD_META = {
    CRITICA: { label: 'Crítica', bg: '#fee2e2', color: '#991b1b', border: '#fca5a5' },
    ALTA: { label: 'Alta', bg: '#fef3c7', color: '#92400e', border: '#fcd34d' },
    NORMAL: { label: 'Normal', bg: '#f1f5f9', color: '#334155', border: '#cbd5e1' }
  };

  const ACCION_LOG_LABEL = {
    CREADO: 'Alta inicial',
    EDITADO: 'Configuración editada',
    CONFIRMADO: 'Cumplimiento confirmado',
    POSPUESTO: 'Aviso pospuesto',
    PAUSADO: 'Pausado',
    REACTIVADO: 'Reactivado',
    COMPLETADO_MANUAL: 'Cerrado manualmente'
  };

  const state = {
    estilosInyectados: false,
    pizarraData: {
      hoy_art: null,
      visibles_ahora: [],
      pospuestos_en_radar: [],
      resumen: { total_activos_agenda: 0, total_en_ventana: 0, visibles_ahora_count: 0, pospuestos_count: 0, urgentes_count: 0, proximo: null }
    },
    modalAbierto: false,
    tabActiva: 'ACTIVOS', // ACTIVOS | CICLICOS | PUNTUALES | PAUSADOS | HISTORIAL
    busqueda: '',
    listaCompleta: [],
    historialReciente: [],
    hoyArt: null,
    editandoItem: null, // null | object (en formulario)
    mostrandoFormulario: false,
    snoozeMenuOpenId: null,
    popoverPospuestosOpen: false
  };

  function esc(val) {
    return String(val === undefined || val === null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normTexto(txt) {
    return String(txt || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function formatearFechaAr(ymd) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd))) return ymd || '—';
    const [y, m, d] = String(ymd).split('-');
    return `${d}/${m}/${y}`;
  }

  function formatearDateTimeAr(iso) {
    if (!iso) return '—';
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return String(iso);
    return dt.toLocaleString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }) + ' hs';
  }

  function formatearVuelveCorto(iso) {
    if (!iso) return '';
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return '';
    const fmt = (d) => d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
    const hoyStr = state.hoyArt || fmt(new Date());
    const manana = new Date(Date.now() + 86400000);
    const mananaStr = fmt(manana);
    const fechaStr = fmt(dt);
    const hora = dt.toLocaleTimeString('es-AR', {
      timeZone: 'America/Argentina/Buenos_Aires',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    if (fechaStr === hoyStr) return `hoy ${hora}`;
    if (fechaStr === mananaStr) return `mañana ${hora}`;
    const [, m, d] = fechaStr.split('-');
    return `${d}/${m} ${hora}`;
  }

  function sumarDiasYmd(ymd, dias) {
    if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd))) return null;
    const [y, m, d] = String(ymd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + Number(dias || 0)));
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
  }

  function hoyArtLocalFallback() {
    if (state.pizarraData && state.pizarraData.hoy_art) return state.pizarraData.hoy_art;
    if (state.hoyArt) return state.hoyArt;
    return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
  }

  function getMinimizedMap() {
    try {
      const raw = localStorage.getItem(MINIMIZED_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveMinimizedMap(map) {
    try {
      localStorage.setItem(MINIMIZED_KEY, JSON.stringify(map || {}));
    } catch (_) {}
  }

  function estaMinimizadoHoy(id) {
    const map = getMinimizedMap();
    const hoy = hoyArtLocalFallback();
    return String(map[String(id)] || '') === String(hoy);
  }

  function setMinimizadoHoy(id, min) {
    const map = getMinimizedMap();
    const key = String(id);
    if (min) {
      map[key] = hoyArtLocalFallback();
    } else {
      delete map[key];
    }
    saveMinimizedMap(map);
  }

  function getCatMeta(cat) {
    return CATEGORIA_META[String(cat || 'OPERATIVO').toUpperCase()] || CATEGORIA_META.OPERATIVO;
  }

  function getPrioMeta(prio) {
    return PRIORIDAD_META[String(prio || 'ALTA').toUpperCase()] || PRIORIDAD_META.ALTA;
  }

  function etiquetaBotonConfirmar(item) {
    const t = normTexto(item?.titulo || '');
    if (t.includes('recarga')) return '✅ Recarga hecha';
    return '✅ Marcar cumplido';
  }

  function crearItemSimulado(modo) {
    const hoy = hoyArtLocalFallback();
    const esUrg = modo === 'URGENTE';
    const base = {
      id: '__preview__',
      __isPreview: true,
      codigo: 'PREVIEW_CHIP_CLARO',
      titulo: 'Recarga chip prepago Claro — Respuestas automáticas Nodos',
      recurso_detalle: 'Línea Claro Prepago +54 9 221 536-1147 (Meta WABA / Nodos y Clientes)',
      instrucciones: 'Realizar una recarga mínima prepago Claro desde Mi Claro, Mercado Pago o Home Banking para mantener activa la línea automática y evitar suspensión o baja por inactividad.',
      categoria: 'INFRAESTRUCTURA',
      prioridad: 'CRITICA',
      tipo_recurrencia: 'CICLICO',
      intervalo_dias: 120,
      umbral_urgente_dias: 150,
      limite_operador_dias: 180,
      ultima_ejecucion_fecha: esUrg ? sumarDiasYmd(hoy, -154) : sumarDiasYmd(hoy, -122),
      proxima_alerta_fecha: esUrg ? sumarDiasYmd(hoy, -34) : sumarDiasYmd(hoy, -2),
      urgente_desde_fecha: esUrg ? sumarDiasYmd(hoy, -4) : sumarDiasYmd(hoy, 28),
      limite_referencia_fecha: esUrg ? sumarDiasYmd(hoy, 26) : sumarDiasYmd(hoy, 58),
      etiqueta_ciclo_actual: esUrg ? null : 'Primera recarga paga pendiente (ventana inicial 30 días)',
      estado: 'ACTIVO',
      dias_desde_ultima: esUrg ? 154 : 122,
      dias_desde_activacion: esUrg ? 34 : 2,
      dias_faltantes: esUrg ? -34 : -2,
      dias_para_limite: esUrg ? 26 : 58,
      es_urgente: esUrg,
      nivel: esUrg ? 'URGENTE' : 'PREVENTIVO',
      puede_posponer_largo: !esUrg,
      pospuesto_hasta: modo === 'POSPUESTO' ? new Date(Date.now() + 4 * 3600000).toISOString() : null
    };
    return base;
  }

  function inyectarEstilos() {
    if (state.estilosInyectados || document.getElementById('lamda-pizarra-rec-op-css')) {
      state.estilosInyectados = true;
      return;
    }
    const style = document.createElement('style');
    style.id = 'lamda-pizarra-rec-op-css';
    style.textContent = `
      /* Botón en cabecera .pizarra-top-actions */
      .btn-recordatorios-pizarra-pill {
        background: #f8fafc;
        color: #475569;
        border: 1px solid #cbd5e1;
        border-radius: 7px;
        padding: 4px 9px;
        font-size: 0.75rem;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 5px;
        line-height: 1.2;
        transition: all 0.15s ease;
        position: relative;
      }
      .btn-recordatorios-pizarra-pill:hover {
        background: #f1f5f9;
        border-color: #94a3b8;
        color: #0f172a;
      }
      .btn-recordatorios-pizarra-pill.has-pospuesto {
        background: #fffbeb;
        color: #92400e;
        border: 1px solid #f59e0b;
        border-radius: 999px;
        font-weight: 800;
        box-shadow: 0 2px 6px rgba(245, 158, 11, 0.18);
      }
      .btn-recordatorios-pizarra-pill.has-activo {
        background: #fff7ed;
        color: #9a3412;
        border: 1px solid #fb923c;
        font-weight: 800;
      }
      .btn-recordatorios-pizarra-pill.has-urgente {
        background: #fef2f2;
        color: #991b1b;
        border: 1px solid #ef4444;
        font-weight: 800;
      }
      .rec-op-top-badge {
        background: #ea580c;
        color: #fff;
        font-size: 0.68rem;
        font-weight: 800;
        padding: 1px 6px;
        border-radius: 999px;
      }
      .rec-op-top-badge.urgente { background: #dc2626; }

      /* Ítem directo en Menú Principal (Sidebar) */
      .tree-item.tree-direct-highlight {
        margin-bottom: 6px;
        border-bottom: 1px solid #e2e8f0;
        padding-bottom: 6px;
      }
      .tree-direct-link {
        text-decoration: none;
        background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
        border: 1px solid #fcd34d;
        border-left: 4px solid #d97706;
        border-radius: 10px;
        color: #78350f !important;
        font-weight: 700;
        display: flex !important;
        align-items: center;
        gap: 8px;
        padding: 10px 12px !important;
        transition: transform 0.12s ease, box-shadow 0.12s ease;
      }
      .tree-direct-link:hover {
        box-shadow: 0 3px 10px rgba(217, 119, 6, 0.18);
        transform: translateY(-1px);
      }
      .sidebar-rec-badge {
        background: #dc2626;
        color: #fff;
        font-size: 0.72rem;
        font-weight: 800;
        border-radius: 999px;
        padding: 1px 7px;
      }

      /* Tarjeta destacada en Pizarra Principal */
      .rec-op-card {
        border-radius: 12px;
        padding: 12px 14px;
        margin-bottom: 10px;
        box-sizing: border-box;
        position: relative;
        transition: all 0.18s ease;
        text-align: left;
      }
      .rec-op-card.nivel-preventivo {
        background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
        border: 1.5px solid #f59e0b;
        border-left: 6px solid #d97706;
        box-shadow: 0 4px 14px rgba(217, 119, 6, 0.15);
      }
      .rec-op-card.nivel-preventivo.cat-operativo {
        background: linear-gradient(135deg, #faf5ff 0%, #f3e8ff 100%);
        border: 1.5px solid #c084fc;
        border-left: 6px solid #7e22ce;
        box-shadow: 0 4px 12px rgba(126, 34, 206, 0.1);
      }
      .rec-op-card.nivel-urgente {
        background: linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%);
        border: 1.5px solid #ef4444;
        border-left: 6px solid #dc2626;
        box-shadow: 0 5px 16px rgba(220, 38, 38, 0.18);
      }
      .rec-op-preview-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        background: #1e293b;
        color: #f8fafc;
        border-radius: 7px;
        padding: 4px 10px;
        margin-bottom: 8px;
        font-size: 0.74rem;
        font-weight: 700;
      }
      .rec-op-preview-close {
        background: rgba(255,255,255,0.16);
        color: #fff;
        border: 1px solid rgba(255,255,255,0.3);
        border-radius: 5px;
        padding: 2px 8px;
        font-size: 0.72rem;
        font-weight: 700;
        cursor: pointer;
      }
      .rec-op-preview-close:hover { background: rgba(255,255,255,0.28); }
      .rec-op-card-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 6px;
      }
      .rec-op-eyebrow {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 0.74rem;
        font-weight: 900;
        letter-spacing: 0.45px;
        text-transform: uppercase;
        color: #9a3412;
      }
      .nivel-urgente .rec-op-eyebrow { color: #991b1b; }
      .cat-operativo.nivel-preventivo .rec-op-eyebrow { color: #6b21a8; }
      .rec-op-pulse {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #d97706;
        box-shadow: 0 0 0 0 rgba(217, 119, 6, 0.6);
        animation: recOpPulseAmber 2s infinite;
        flex-shrink: 0;
      }
      .rec-op-pulse.urgente {
        background: #dc2626;
        box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.7);
        animation: recOpPulseRed 1.4s infinite;
      }
      @keyframes recOpPulseAmber {
        0% { box-shadow: 0 0 0 0 rgba(217, 119, 6, 0.6); }
        70% { box-shadow: 0 0 0 7px rgba(217, 119, 6, 0); }
        100% { box-shadow: 0 0 0 0 rgba(217, 119, 6, 0); }
      }
      @keyframes recOpPulseRed {
        0% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0.7); }
        70% { box-shadow: 0 0 0 8px rgba(220, 38, 38, 0); }
        100% { box-shadow: 0 0 0 0 rgba(220, 38, 38, 0); }
      }
      .rec-op-pill-urgente {
        background: #dc2626;
        color: #fff;
        font-size: 0.72rem;
        font-weight: 800;
        padding: 2px 9px;
        border-radius: 999px;
      }
      .rec-op-pill-ciclo-esp {
        background: #7c2d12;
        color: #fff7ed;
        font-size: 0.71rem;
        font-weight: 800;
        padding: 2px 9px;
        border-radius: 999px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .rec-op-titulo {
        font-size: 1.02rem;
        font-weight: 800;
        color: #0f172a;
        margin: 0 0 3px 0;
        line-height: 1.3;
      }
      .rec-op-recurso {
        font-size: 0.86rem;
        font-weight: 700;
        color: #78350f;
        margin-bottom: 4px;
      }
      .nivel-urgente .rec-op-recurso { color: #991b1b; }
      .cat-operativo.nivel-preventivo .rec-op-recurso { color: #581c87; }
      .rec-op-tiempo {
        font-size: 0.85rem;
        color: #1e293b;
        margin-bottom: 5px;
        line-height: 1.4;
      }
      .rec-op-instrucciones {
        font-size: 0.8rem;
        color: #334155;
        background: rgba(255, 255, 255, 0.72);
        border: 1px solid rgba(15, 23, 42, 0.1);
        border-radius: 8px;
        padding: 6px 10px;
        margin-top: 4px;
      }
      .rec-op-actions {
        display: flex;
        align-items: center;
        gap: 7px;
        flex-wrap: wrap;
        margin-top: 10px;
      }
      .rec-op-btn-ok {
        background: #15803d;
        color: #fff;
        border: none;
        border-radius: 8px;
        padding: 6px 13px;
        font-size: 0.82rem;
        font-weight: 800;
        cursor: pointer;
        box-shadow: 0 2px 5px rgba(21, 128, 61, 0.25);
      }
      .rec-op-btn-ok:hover { background: #166534; }
      .rec-op-btn-sec {
        background: #ffffff;
        color: #334155;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        padding: 6px 11px;
        font-size: 0.8rem;
        font-weight: 700;
        cursor: pointer;
      }
      .rec-op-btn-sec:hover { background: #f8fafc; border-color: #94a3b8; }
      .rec-op-snooze-wrap { position: relative; display: inline-block; }
      .rec-op-snooze-menu {
        position: absolute;
        left: 0;
        top: calc(100% + 5px);
        background: #fff;
        border: 1px solid #cbd5e1;
        border-radius: 10px;
        box-shadow: 0 10px 24px rgba(15, 23, 42, 0.18);
        padding: 5px;
        z-index: 40;
        min-width: 195px;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .rec-op-snooze-opt {
        background: transparent;
        border: none;
        text-align: left;
        padding: 6px 10px;
        border-radius: 6px;
        font-size: 0.8rem;
        font-weight: 700;
        color: #1e293b;
        cursor: pointer;
      }
      .rec-op-snooze-opt:hover:not(:disabled) { background: #fff7ed; color: #9a3412; }
      .rec-op-snooze-opt:disabled {
        color: #94a3b8;
        cursor: not-allowed;
        font-weight: 600;
      }

      /* Franja compacta minimizada (1 sola línea) */
      .rec-op-minimized {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 9px;
        margin-bottom: 8px;
        min-height: 36px;
        box-sizing: border-box;
        font-size: 0.82rem;
      }
      .rec-op-minimized.nivel-preventivo {
        background: #fef3c7;
        border: 1px solid #f59e0b;
        border-left: 5px solid #d97706;
        color: #78350f;
      }
      .rec-op-minimized.nivel-urgente {
        background: #fee2e2;
        border: 1px solid #ef4444;
        border-left: 5px solid #dc2626;
        color: #991b1b;
      }
      .rec-op-min-left {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .rec-op-min-actions {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-shrink: 0;
      }
      .rec-op-min-btn {
        background: #fff;
        color: #334155;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 2px 8px;
        font-size: 0.74rem;
        font-weight: 700;
        cursor: pointer;
        white-space: nowrap;
      }
      .rec-op-min-btn.ok {
        background: #15803d;
        color: #fff;
        border-color: #15803d;
      }

      /* Modal Gestor de Recordatorios (z-index 1040, debajo de Swal2) */
      #modal-recordatorios-operativos {
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.55);
        z-index: 1040;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        box-sizing: border-box;
      }
      #modal-recordatorios-operativos.active {
        display: flex;
      }
      .rec-modal-dialog {
        background: #ffffff;
        border-radius: 16px;
        width: 100%;
        max-width: 920px;
        max-height: 92dvh;
        display: flex;
        flex-direction: column;
        box-shadow: 0 24px 60px rgba(15, 23, 42, 0.35);
        overflow: hidden;
      }
      .rec-modal-header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        padding: 16px 20px;
        background: linear-gradient(135deg, #fffbeb 0%, #ffffff 100%);
        border-bottom: 1.5px solid #fde68a;
      }
      .rec-modal-title {
        margin: 0;
        font-size: 1.2rem;
        font-weight: 800;
        color: #0f172a;
      }
      .rec-modal-subtitle {
        margin: 2px 0 0 0;
        font-size: 0.82rem;
        color: #64748b;
      }
      .rec-modal-body {
        padding: 14px 20px 18px 20px;
        overflow-y: auto;
        flex: 1;
        text-align: left;
      }
      .rec-modal-toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        flex-wrap: wrap;
        margin-bottom: 10px;
      }
      .rec-modal-tabs {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        margin-bottom: 10px;
      }
      .rec-modal-tab {
        background: #f1f5f9;
        color: #334155;
        border: 1px solid #cbd5e1;
        border-radius: 999px;
        padding: 5px 12px;
        font-size: 0.78rem;
        font-weight: 700;
        cursor: pointer;
      }
      .rec-modal-tab.active {
        background: #0f172a;
        color: #fff;
        border-color: #0f172a;
      }
      .rec-preview-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        background: #f8fafc;
        border: 1px dashed #cbd5e1;
        border-radius: 10px;
        padding: 7px 10px;
        margin-bottom: 12px;
        font-size: 0.76rem;
        color: #475569;
      }
      .rec-preview-chip {
        background: #fff;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 3px 9px;
        font-size: 0.74rem;
        font-weight: 700;
        color: #334155;
        cursor: pointer;
      }
      .rec-preview-chip:hover { background: #eff6ff; border-color: #60a5fa; color: #1d4ed8; }
      .rec-item-card {
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 12px 14px;
        margin-bottom: 10px;
        background: #fff;
      }
      .rec-item-card.en-ventana-preventivo { border-left: 5px solid #d97706; background: #fffbeb; border-color: #fcd34d; }
      .rec-item-card.en-ventana-urgente { border-left: 5px solid #dc2626; background: #fef2f2; border-color: #fca5a5; }
      .rec-item-card.pausado { opacity: 0.72; background: #f8fafc; }
      .rec-item-card.completado { background: #f0fdf4; border-color: #bbf7d0; }
      .rec-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 0.7rem;
        font-weight: 800;
        padding: 2px 7px;
        border-radius: 999px;
      }
      .rec-form-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
      }
      .rec-form-group { margin-bottom: 10px; }
      .rec-form-group label {
        display: block;
        font-size: 0.79rem;
        font-weight: 700;
        color: #334155;
        margin-bottom: 4px;
      }
      .rec-form-group input,
      .rec-form-group select,
      .rec-form-group textarea {
        width: 100%;
        padding: 7px 10px;
        border-radius: 7px;
        border: 1px solid #cbd5e1;
        font-size: 0.86rem;
        box-sizing: border-box;
        font-family: inherit;
      }
      .rec-form-type-toggle {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
        margin-bottom: 12px;
      }
      .rec-type-option {
        border: 1.5px solid #cbd5e1;
        border-radius: 10px;
        padding: 9px 11px;
        cursor: pointer;
        background: #fff;
        font-size: 0.82rem;
        text-align: left;
      }
      .rec-type-option.selected {
        border-color: #d97706;
        background: #fffbeb;
        color: #78350f;
      }
      @media (max-width: 640px) {
        .rec-form-grid, .rec-form-type-toggle { grid-template-columns: 1fr; }
        .rec-op-minimized { flex-wrap: wrap; }
      }
    `;
    document.head.appendChild(style);
    state.estilosInyectados = true;
  }

  function actualizarBadgesYBotonCabecera() {
    const preview = window.__pizarraRecOpPreview || null;
    const visiblesReales = Array.isArray(state.pizarraData?.visibles_ahora) ? state.pizarraData.visibles_ahora : [];
    const pospuestosReales = Array.isArray(state.pizarraData?.pospuestos_en_radar) ? state.pizarraData.pospuestos_en_radar : [];
    const proximo = state.pizarraData?.resumen?.proximo || null;

    const previewEsPospuesto = preview && preview.modo === 'POSPUESTO';
    const previewEsVisible = preview && (preview.modo === 'PREVENTIVO' || preview.modo === 'URGENTE');

    const totalVisibles = visiblesReales.length + (previewEsVisible ? 1 : 0);
    const totalUrgentes = visiblesReales.filter((x) => x.es_urgente).length + (preview && preview.modo === 'URGENTE' ? 1 : 0);
    const totalPospuestos = pospuestosReales.length + (previewEsPospuesto ? 1 : 0);

    // 1. Botón de cabecera en .pizarra-top-actions
    const btn = document.getElementById('btn-pizarra-recordatorios-op');
    const iconEl = document.getElementById('icon-pizarra-recordatorios-op');
    const lblEl = document.getElementById('lbl-pizarra-recordatorios-op');
    if (btn && iconEl && lblEl) {
      btn.classList.remove('has-pospuesto', 'has-activo', 'has-urgente');
      const oldBadge = btn.querySelector('.rec-op-top-badge');
      if (oldBadge) oldBadge.remove();

      if (totalPospuestos > 0 && totalVisibles === 0) {
        const ref = previewEsPospuesto ? crearItemSimulado('POSPUESTO') : pospuestosReales[0];
        const vuelveTxt = formatearVuelveCorto(ref.pospuesto_hasta);
        btn.classList.add('has-pospuesto');
        iconEl.textContent = '📡';
        lblEl.textContent = `${totalPospuestos} pospuesto${totalPospuestos > 1 ? 's' : ''}${vuelveTxt ? ` · vuelve ${vuelveTxt}` : ''}`;
        btn.title = `${previewEsPospuesto ? '[Vista previa] ' : ''}Clic para reactivar ahora o gestionar recordatorios pospuestos.`;
      } else if (totalVisibles > 0) {
        btn.classList.add(totalUrgentes > 0 ? 'has-urgente' : 'has-activo');
        iconEl.textContent = totalUrgentes > 0 ? '⚠️' : '📌';
        lblEl.textContent = totalPospuestos > 0 ? `Recordatorios (+${totalPospuestos} posp.)` : 'Recordatorios';
        const b = document.createElement('span');
        b.className = `rec-op-top-badge${totalUrgentes > 0 ? ' urgente' : ''}`;
        b.textContent = String(totalVisibles);
        btn.appendChild(b);
        btn.title = `${totalVisibles} recordatorio(s) activo(s) en la Pizarra${totalUrgentes > 0 ? ` (${totalUrgentes} urgente/s)` : ''}. Clic para gestionar.`;
      } else {
        iconEl.textContent = '📌';
        lblEl.textContent = 'Recordatorios';
        if (proximo) {
          btn.title = `Recordatorios y Notas Operativas — Próximo: ${proximo.titulo} el ${formatearFechaAr(proximo.proxima_alerta_fecha)} (en ${proximo.dias_faltantes} días).`;
        } else {
          btn.title = 'Recordatorios y Notas Operativas — Sin avisos pendientes.';
        }
      }
    }

    // 2. Badge en Menú Principal (Sidebar)
    const sbBadge = document.getElementById('sidebar-recordatorios-badge');
    if (sbBadge) {
      const totalEnVentana = visiblesReales.length + pospuestosReales.length;
      if (totalEnVentana > 0) {
        sbBadge.textContent = String(totalEnVentana);
        sbBadge.style.display = 'inline-block';
      } else {
        sbBadge.style.display = 'none';
      }
    }

    // 3. Resumen expuesto para dropdown del sistema (#pizarra-ia-global-widget)
    window.__pizarraRecOpResumen = {
      ...(state.pizarraData?.resumen || {}),
      visibles_ahora_count: visiblesReales.length,
      pospuestos_count: pospuestosReales.length,
      proximo
    };
  }

  function renderSlotPizarraEnVivo() {
    const slot = document.getElementById('pizarra-slot-recordatorios-op');
    if (slot) {
      slot.innerHTML = window.construirHtmlRecordatoriosOperativosPizarra(state.pizarraData);
    }
    actualizarBadgesYBotonCabecera();
  }

  window.consultarRecordatoriosOperativosPizarra = async function () {
    inyectarEstilos();
    try {
      const res = await fetch('/api/pizarra/recordatorios-operativos');
      if (!res.ok) return state.pizarraData;
      const data = await res.json();
      if (data && data.success) {
        state.pizarraData = data;
        state.hoyArt = data.hoy_art || state.hoyArt;
        actualizarBadgesYBotonCabecera();
      }
      return state.pizarraData;
    } catch (err) {
      console.warn('Error consultando recordatorios operativos:', err.message);
      return state.pizarraData;
    }
  };

  function textoTemporalItem(item) {
    if (item.tipo_recurrencia === 'CICLICO') {
      const partes = [];
      if (item.dias_desde_ultima !== null && item.dias_desde_ultima !== undefined && item.ultima_ejecucion_fecha) {
        const d = Number(item.dias_desde_ultima);
        partes.push(`Pasaron <strong>${d} ${d === 1 ? 'día' : 'días'}</strong> desde el ${esc(formatearFechaAr(item.ultima_ejecucion_fecha))}`);
      } else {
        partes.push(`Aviso programado para el <strong>${esc(formatearFechaAr(item.proxima_alerta_fecha))}</strong>`);
      }
      if (item.limite_referencia_fecha) {
        const dLim = Number(item.dias_para_limite);
        if (dLim > 0) {
          partes.push(`Límite estimado (${esc(formatearFechaAr(item.limite_referencia_fecha))}): <strong>quedan ${dLim} ${dLim === 1 ? 'día' : 'días'}</strong>`);
        } else if (dLim === 0) {
          partes.push(`<strong style="color:#991b1b;">Límite estimado: HOY (${esc(formatearFechaAr(item.limite_referencia_fecha))})</strong>`);
        } else {
          partes.push(`<strong style="color:#991b1b;">Límite (${esc(formatearFechaAr(item.limite_referencia_fecha))}) superado hace ${Math.abs(dLim)} días</strong>`);
        }
      }
      return partes.join(' · ');
    }
    const dAct = Number(item.dias_desde_activacion || 0);
    if (dAct === 0) {
      return `Agendado para <strong>HOY (${esc(formatearFechaAr(item.proxima_alerta_fecha))})</strong>`;
    }
    if (dAct > 0) {
      return `Agendado para el <strong>${esc(formatearFechaAr(item.proxima_alerta_fecha))}</strong> (vencido hace ${dAct} ${dAct === 1 ? 'día' : 'días'})`;
    }
    return `Agendado para el <strong>${esc(formatearFechaAr(item.proxima_alerta_fecha))}</strong>`;
  }

  function textoResumenMinimizado(item) {
    if (item.tipo_recurrencia === 'CICLICO' && item.dias_desde_ultima !== null && item.dias_desde_ultima !== undefined) {
      return `${Number(item.dias_desde_ultima)} días sin recarga/cumplir`;
    }
    const dAct = Number(item.dias_desde_activacion || 0);
    if (dAct === 0) return 'Vence hoy';
    if (dAct > 0) return `Vencido hace ${dAct} d`;
    return formatearFechaAr(item.proxima_alerta_fecha);
  }

  window.construirHtmlRecordatoriosOperativosPizarra = function (datos) {
    inyectarEstilos();
    const d = datos || state.pizarraData || {};
    const reales = Array.isArray(d.visibles_ahora) ? d.visibles_ahora : [];
    const preview = window.__pizarraRecOpPreview || null;
    const items = [...reales];
    if (preview && (preview.modo === 'PREVENTIVO' || preview.modo === 'URGENTE')) {
      items.unshift(crearItemSimulado(preview.modo));
    }

    if (items.length === 0) return '';

    return items.map((item) => {
      const esPreview = Boolean(item.__isPreview);
      const idArg = esPreview ? `'__preview__'` : Number(item.id);
      const esUrg = Boolean(item.es_urgente || item.nivel === 'URGENTE');
      const nivelCls = esUrg ? 'nivel-urgente' : 'nivel-preventivo';
      const catMeta = getCatMeta(item.categoria);
      const catCls = item.categoria === 'OPERATIVO' ? 'cat-operativo' : '';
      const minimizado = estaMinimizadoHoy(item.id);
      const btnConfirmTxt = etiquetaBotonConfirmar(item);

      if (minimizado) {
        return `
          <div class="rec-op-minimized ${nivelCls}">
            <div class="rec-op-min-left">
              <span class="rec-op-pulse ${esUrg ? 'urgente' : ''}"></span>
              <span>${esPreview ? '🧪 ' : ''}${catMeta.icon}</span>
              <strong>${esc(item.titulo)}</strong>
              <span style="opacity:0.85;">— ${esc(textoResumenMinimizado(item))}</span>
              ${item.etiqueta_ciclo_actual ? `<span style="font-size:0.72rem;font-weight:800;">(${esc(item.etiqueta_ciclo_actual)})</span>` : ''}
            </div>
            <div class="rec-op-min-actions">
              <button type="button" class="rec-op-min-btn" onclick="window.toggleMinimizarRecordatorioHoy(${idArg}, false)">▾ Expandir</button>
              <button type="button" class="rec-op-min-btn ok" onclick="window.confirmarRecordatorioOperativo(${idArg}, ${esPreview})">${esc(btnConfirmTxt)}</button>
              ${esPreview ? `<button type="button" class="rec-op-min-btn" onclick="window.salirVistaPreviaRecordatorios()" title="Cerrar vista previa">✕</button>` : ''}
            </div>
          </div>
        `;
      }

      const badgeUrgente = esUrg
        ? (item.limite_referencia_fecha && Number(item.dias_para_limite) >= 0
            ? `<span class="rec-op-pill-urgente">⚠️ URGENTE — RIESGO EN ${Number(item.dias_para_limite)} ${Number(item.dias_para_limite) === 1 ? 'DÍA' : 'DÍAS'}</span>`
            : `<span class="rec-op-pill-urgente">⚠️ URGENTE — ACCIÓN REQUERIDA</span>`)
        : '';

      const menuAbierto = state.snoozeMenuOpenId !== null && String(state.snoozeMenuOpenId) === String(item.id);
      const bloqueoLargo = esUrg;

      return `
        <div class="rec-op-card ${nivelCls} ${catCls}" data-rec-op-id="${esc(item.id)}">
          ${esPreview ? `
            <div class="rec-op-preview-banner">
              <span>🧪 VISTA PREVIA DE PRUEBA (${esUrg ? 'Nivel Urgente' : 'Nivel Preventivo'}) — No modifica datos reales en la base.</span>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button type="button" class="rec-op-preview-close" onclick="window.activarVistaPreviaRecordatorio('${esUrg ? 'PREVENTIVO' : 'URGENTE'}')">Ver ${esUrg ? 'Preventivo' : 'Urgente'}</button>
                <button type="button" class="rec-op-preview-close" onclick="window.activarVistaPreviaRecordatorio('POSPUESTO')">Ver Pospuesto</button>
                <button type="button" class="rec-op-preview-close" onclick="window.salirVistaPreviaRecordatorios()">✕ Cerrar vista previa</button>
              </div>
            </div>
          ` : ''}
          <div class="rec-op-card-top">
            <span class="rec-op-eyebrow">
              <span class="rec-op-pulse ${esUrg ? 'urgente' : ''}"></span>
              ${catMeta.icon} ${esc(catMeta.headerLabel)}
            </span>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${item.etiqueta_ciclo_actual ? `<span class="rec-op-pill-ciclo-esp">⚡ ${esc(item.etiqueta_ciclo_actual)}</span>` : ''}
              ${badgeUrgente}
            </div>
          </div>
          <div class="rec-op-titulo">${esc(item.titulo)}</div>
          ${item.recurso_detalle ? `<div class="rec-op-recurso">${esc(item.recurso_detalle)}</div>` : ''}
          <div class="rec-op-tiempo">${textoTemporalItem(item)}</div>
          ${item.instrucciones ? `<div class="rec-op-instrucciones">${esc(item.instrucciones)}</div>` : ''}
          <div class="rec-op-actions">
            <button type="button" class="rec-op-btn-ok" onclick="window.confirmarRecordatorioOperativo(${idArg}, ${esPreview})">${esc(btnConfirmTxt)}</button>
            <div class="rec-op-snooze-wrap">
              <button type="button" class="rec-op-btn-sec" onclick="window.toggleMenuPosponerRecOp(event, ${idArg})">⏳ Posponer ▾</button>
              ${menuAbierto ? `
                <div class="rec-op-snooze-menu" onclick="event.stopPropagation()">
                  <button type="button" class="rec-op-snooze-opt" onclick="window.posponerRecordatorioOperativo(${idArg}, '4h', ${esPreview})">🕒 +4 horas</button>
                  <button type="button" class="rec-op-snooze-opt" onclick="window.posponerRecordatorioOperativo(${idArg}, 'manana_09', ${esPreview})">🌅 Mañana 09:00</button>
                  <button type="button" class="rec-op-snooze-opt" ${bloqueoLargo ? 'disabled title="En estado URGENTE no se permite posponer más de 24 horas."' : ''} onclick="window.posponerRecordatorioOperativo(${idArg}, '3d', ${esPreview})">📅 +3 días (09:00)${bloqueoLargo ? ' 🔒' : ''}</button>
                  <button type="button" class="rec-op-snooze-opt" ${bloqueoLargo ? 'disabled title="En estado URGENTE no se permite posponer más de 24 horas."' : ''} onclick="window.posponerRecordatorioOperativo(${idArg}, '7d', ${esPreview})">📆 +7 días (09:00)${bloqueoLargo ? ' 🔒' : ''}</button>
                </div>
              ` : ''}
            </div>
            <button type="button" class="rec-op-btn-sec" onclick="window.toggleMinimizarRecordatorioHoy(${idArg}, true)" title="Reduce a una franja compacta de 1 línea por hoy">▾ Minimizar ahora</button>
            ${!esPreview ? `<button type="button" class="rec-op-btn-sec" onclick="window.abrirModalRecordatoriosOperativos({ editarId: ${Number(item.id)} })" title="Editar o ver historial">⚙️</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
  };

  window.toggleMinimizarRecordatorioHoy = function (id, min) {
    setMinimizadoHoy(id, min);
    renderSlotPizarraEnVivo();
  };

  window.toggleMenuPosponerRecOp = function (evt, id) {
    if (evt) evt.stopPropagation();
    state.snoozeMenuOpenId = String(state.snoozeMenuOpenId) === String(id) ? null : String(id);
    renderSlotPizarraEnVivo();
  };

  document.addEventListener('click', () => {
    if (state.snoozeMenuOpenId !== null) {
      state.snoozeMenuOpenId = null;
      renderSlotPizarraEnVivo();
    }
  });

  window.activarVistaPreviaRecordatorio = function (modo) {
    window.__pizarraRecOpPreview = { modo };
    setMinimizadoHoy('__preview__', false);
    state.snoozeMenuOpenId = null;
    if (state.modalAbierto) {
      cerrarModalRecordatoriosOperativos();
    }
    renderSlotPizarraEnVivo();
    const slot = document.getElementById('pizarra-slot-recordatorios-op');
    if (modo === 'POSPUESTO') {
      const btn = document.getElementById('btn-pizarra-recordatorios-op');
      if (btn && btn.scrollIntoView) btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: 'info',
          title: '🧪 Vista previa Pospuesto',
          text: 'Mirá el chip ámbar persistente arriba a la derecha en la Pizarra.',
          showConfirmButton: false,
          timer: 3500
        });
      }
    } else if (slot && slot.scrollIntoView) {
      slot.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  window.salirVistaPreviaRecordatorios = function () {
    window.__pizarraRecOpPreview = null;
    setMinimizadoHoy('__preview__', false);
    state.snoozeMenuOpenId = null;
    renderSlotPizarraEnVivo();
  };

  window.onClickBotonRecordatoriosPizarra = async function () {
    const preview = window.__pizarraRecOpPreview || null;
    const pospuestos = Array.isArray(state.pizarraData?.pospuestos_en_radar) ? state.pizarraData.pospuestos_en_radar : [];
    const visibles = Array.isArray(state.pizarraData?.visibles_ahora) ? state.pizarraData.visibles_ahora : [];

    if ((preview && preview.modo === 'POSPUESTO') || (pospuestos.length > 0 && visibles.length === 0)) {
      if (typeof Swal !== 'undefined') {
        const ref = (preview && preview.modo === 'POSPUESTO') ? crearItemSimulado('POSPUESTO') : pospuestos[0];
        const r = await Swal.fire({
          title: preview && preview.modo === 'POSPUESTO' ? '🧪 Resguardo pospuesto (Vista previa)' : '📡 Recordatorio pospuesto',
          html: `
            <div style="text-align:left;font-size:0.9rem;line-height:1.45;">
              <div style="font-weight:800;color:#0f172a;margin-bottom:4px;">${esc(ref.titulo)}</div>
              ${ref.recurso_detalle ? `<div style="color:#78350f;font-size:0.84rem;margin-bottom:6px;">${esc(ref.recurso_detalle)}</div>` : ''}
              <div style="color:#475569;">Vuelve a aparecer automáticamente el <strong>${esc(formatearDateTimeAr(ref.pospuesto_hasta))}</strong>.</div>
            </div>
          `,
          showCancelButton: true,
          showDenyButton: true,
          confirmButtonText: '🔔 Mostrar ahora en Pizarra',
          denyButtonText: '⚙️ Abrir Gestor',
          cancelButtonText: preview && preview.modo === 'POSPUESTO' ? 'Cerrar vista previa' : 'Dejar pospuesto',
          confirmButtonColor: '#d97706',
          denyButtonColor: '#0f172a'
        });
        if (r.isConfirmed) {
          if (preview && preview.modo === 'POSPUESTO') {
            window.activarVistaPreviaRecordatorio('PREVENTIVO');
          } else {
            await window.reactivarAvisoRecordatorio(ref.id);
          }
        } else if (r.isDenied) {
          window.abrirModalRecordatoriosOperativos();
        } else if (r.dismiss === Swal.DismissReason.cancel && preview && preview.modo === 'POSPUESTO') {
          window.salirVistaPreviaRecordatorios();
        }
        return;
      }
    }

    window.abrirModalRecordatoriosOperativos();
  };

  function encontrarItemPorId(id) {
    if (String(id) === '__preview__') {
      const p = window.__pizarraRecOpPreview;
      return crearItemSimulado(p?.modo === 'URGENTE' ? 'URGENTE' : 'PREVENTIVO');
    }
    const numId = Number(id);
    const fuentes = [
      ...(state.pizarraData?.visibles_ahora || []),
      ...(state.pizarraData?.pospuestos_en_radar || []),
      ...(state.listaCompleta || [])
    ];
    return fuentes.find((x) => Number(x.id) === numId) || null;
  }

  window.confirmarRecordatorioOperativo = async function (id, esPreview = false) {
    const item = esPreview ? crearItemSimulado(window.__pizarraRecOpPreview?.modo === 'URGENTE' ? 'URGENTE' : 'PREVENTIVO') : encontrarItemPorId(id);
    if (!item) return;

    const hoy = hoyArtLocalFallback();
    const esCiclico = item.tipo_recurrencia === 'CICLICO';

    const buildPreviaTexto = (fechaBase) => {
      if (!esCiclico) {
        return 'Al confirmar, este recordatorio puntual se marcará como <strong>Completado</strong>, quedará en el historial y dejará de mostrarse en la Pizarra.';
      }
      const p1 = sumarDiasYmd(fechaBase, item.intervalo_dias || 1);
      const pUrg = item.umbral_urgente_dias ? sumarDiasYmd(fechaBase, item.umbral_urgente_dias) : null;
      const pLim = item.limite_operador_dias ? sumarDiasYmd(fechaBase, item.limite_operador_dias) : null;
      const extras = [];
      if (pUrg) extras.push(`escalamiento urgente el <strong>${formatearFechaAr(pUrg)}</strong> (+${item.umbral_urgente_dias} d)`);
      if (pLim) extras.push(`límite estimado el <strong>${formatearFechaAr(pLim)}</strong> (+${item.limite_operador_dias} d)`);
      const cierreCicloEsp = item.etiqueta_ciclo_actual
        ? `<div style="margin-top:5px;color:#0f766e;font-weight:700;">✅ Se cerrará "${esc(item.etiqueta_ciclo_actual)}" y pasará al ciclo regular.</div>`
        : '';
      return `Próximo aviso preventivo el <strong>${formatearFechaAr(p1)}</strong> (+${item.intervalo_dias} días)${extras.length ? ` · ${extras.join(' · ')}` : ''}.${cierreCicloEsp}`;
    };

    const resSwal = await Swal.fire({
      title: esPreview ? '🧪 Simular confirmación' : (etiquetaBotonConfirmar(item).replace(/^✅\s*/, 'Confirmar: ')),
      html: `
        <div style="text-align:left;font-size:0.88rem;">
          <div style="font-weight:800;color:#0f172a;margin-bottom:2px;">${esc(item.titulo)}</div>
          ${item.recurso_detalle ? `<div style="color:#64748b;font-size:0.82rem;margin-bottom:10px;">${esc(item.recurso_detalle)}</div>` : ''}
          <label style="display:block;font-weight:700;font-size:0.8rem;color:#334155;margin-bottom:4px;">Fecha efectiva de realización:</label>
          <input id="rec-op-conf-fecha" type="date" value="${esc(hoy)}" style="width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:0.9rem;box-sizing:border-box;margin-bottom:10px;">
          <label style="display:block;font-weight:700;font-size:0.8rem;color:#334155;margin-bottom:4px;">Nota / comprobante (opcional):</label>
          <input id="rec-op-conf-nota" type="text" placeholder="Ej: Recarga mínima vía Mercado Pago" style="width:100%;padding:8px 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:0.88rem;box-sizing:border-box;margin-bottom:10px;">
          <div id="rec-op-conf-previa" style="background:#f0fdf4;border:1px solid #86efac;border-radius:8px;padding:9px 11px;font-size:0.82rem;color:#14532d;line-height:1.45;">
            ${buildPreviaTexto(hoy)}
          </div>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: esPreview ? 'Simular OK' : '✅ Confirmar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#15803d',
      didOpen: () => {
        const inpFecha = document.getElementById('rec-op-conf-fecha');
        const boxPrevia = document.getElementById('rec-op-conf-previa');
        if (inpFecha && boxPrevia) {
          inpFecha.addEventListener('change', () => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(inpFecha.value)) {
              boxPrevia.innerHTML = buildPreviaTexto(inpFecha.value);
            }
          });
        }
      },
      preConfirm: () => {
        const fecha = document.getElementById('rec-op-conf-fecha')?.value || hoy;
        const nota = document.getElementById('rec-op-conf-nota')?.value || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
          Swal.showValidationMessage('Ingresá una fecha válida.');
          return false;
        }
        return { fecha_efectiva: fecha, nota };
      }
    });

    if (!resSwal.isConfirmed || !resSwal.value) return;

    if (esPreview) {
      window.salirVistaPreviaRecordatorios();
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: `Simulación OK — se reprogramaría cada ${item.intervalo_dias} días (sin cambios reales)`,
        showConfirmButton: false,
        timer: 3500
      });
      return;
    }

    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(item.id)}/confirmar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(resSwal.value)
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) {
        throw new Error(json.error || 'No se pudo confirmar.');
      }

      setMinimizadoHoy(item.id, false);
      state.snoozeMenuOpenId = null;

      await window.consultarRecordatoriosOperativosPizarra();
      renderSlotPizarraEnVivo();
      if (state.modalAbierto) await cargarDatosModal();

      const msgOk = json.tipo_recurrencia === 'CICLICO'
        ? `Próximo aviso programado para el ${formatearFechaAr(json.proxima_alerta_fecha)}`
        : 'Recordatorio puntual cerrado en el historial.';

      Swal.fire({
        icon: 'success',
        title: '✅ Cumplimiento registrado',
        text: msgOk,
        timer: 3000,
        showConfirmButton: false
      });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  window.posponerRecordatorioOperativo = async function (id, modo, esPreview = false) {
    state.snoozeMenuOpenId = null;
    if (esPreview) {
      window.activarVistaPreviaRecordatorio('POSPUESTO');
      return;
    }
    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(id)}/posponer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modo })
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) {
        throw new Error(json.error || 'No se pudo posponer el recordatorio.');
      }
      await window.consultarRecordatoriosOperativosPizarra();
      renderSlotPizarraEnVivo();
      if (state.modalAbierto) await cargarDatosModal();
      if (typeof Swal !== 'undefined') {
        Swal.fire({
          toast: true,
          position: 'top-end',
          icon: 'info',
          title: `Pospuesto hasta ${formatearVuelveCorto(json.pospuesto_hasta)}`,
          showConfirmButton: false,
          timer: 2600
        });
      }
    } catch (err) {
      Swal.fire('Atención', err.message, 'warning');
    }
  };

  window.reactivarAvisoRecordatorio = async function (id) {
    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(id)}/reactivar-aviso`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo reactivar.');
      setMinimizadoHoy(id, false);
      await window.consultarRecordatoriosOperativosPizarra();
      renderSlotPizarraEnVivo();
      if (state.modalAbierto) await cargarDatosModal();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  // =========================================================================
  // MODAL DE GESTIÓN COMPLETA (ALTA / EDICIÓN / PAUSA / HISTORIAL / PREVIEW)
  // =========================================================================

  function asegurarModalEnDom() {
    if (document.getElementById('modal-recordatorios-operativos')) return;
    const overlay = document.createElement('div');
    overlay.id = 'modal-recordatorios-operativos';
    overlay.innerHTML = `
      <div class="rec-modal-dialog" onclick="event.stopPropagation()">
        <div class="rec-modal-header">
          <div>
            <h2 class="rec-modal-title">📌 Recordatorios y Notas Operativas</h2>
            <p class="rec-modal-subtitle">Resguardos cíclicos críticos (infraestructura, vencimientos) y notas operativas puntuales en la Pizarra.</p>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
            <button type="button" id="rec-btn-nuevo" class="rec-op-btn-ok" onclick="window.abrirFormularioRecordatorio(null)">➕ Nuevo Recordatorio</button>
            <button type="button" class="modal-close" style="font-size:1.5rem;line-height:1;background:none;border:none;cursor:pointer;color:#475569;" onclick="window.cerrarModalRecordatoriosOperativos()">&times;</button>
          </div>
        </div>
        <div id="rec-modal-body" class="rec-modal-body"></div>
      </div>
    `;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) window.cerrarModalRecordatoriosOperativos();
    });
    document.body.appendChild(overlay);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.modalAbierto) {
      // No cerrar si SweetAlert2 está abierto por encima
      if (document.querySelector('.swal2-container')) return;
      window.cerrarModalRecordatoriosOperativos();
    }
  });

  function cerrarModalRecordatoriosOperativos() {
    const el = document.getElementById('modal-recordatorios-operativos');
    if (el) el.classList.remove('active');
    state.modalAbierto = false;
    state.mostrandoFormulario = false;
    state.editandoItem = null;
  }
  window.cerrarModalRecordatoriosOperativos = cerrarModalRecordatoriosOperativos;

  window.abrirModalRecordatoriosOperativos = async function (opciones = {}) {
    inyectarEstilos();
    asegurarModalEnDom();
    const el = document.getElementById('modal-recordatorios-operativos');
    if (el) el.classList.add('active');
    state.modalAbierto = true;
    state.mostrandoFormulario = false;
    state.editandoItem = null;
    if (opciones.tab) state.tabActiva = opciones.tab;

    const body = document.getElementById('rec-modal-body');
    if (body) {
      body.innerHTML = `<div style="padding:30px;text-align:center;color:#64748b;">⏳ Cargando agenda de recordatorios...</div>`;
    }

    await cargarDatosModal();

    if (opciones.editarId) {
      const target = state.listaCompleta.find((x) => Number(x.id) === Number(opciones.editarId));
      if (target) {
        window.abrirFormularioRecordatorio(target.id);
      }
    } else if (opciones.nuevo) {
      window.abrirFormularioRecordatorio(null);
    }
  };

  async function cargarDatosModal() {
    try {
      const r = await fetch('/api/sistema/recordatorios-operativos');
      const json = await r.json();
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo cargar la agenda.');
      state.listaCompleta = Array.isArray(json.data) ? json.data : [];
      state.historialReciente = Array.isArray(json.historial_reciente) ? json.historial_reciente : [];
      state.hoyArt = json.hoy_art || hoyArtLocalFallback();
      renderModalBody();
    } catch (err) {
      const body = document.getElementById('rec-modal-body');
      if (body) {
        body.innerHTML = `<div style="padding:20px;color:#b91c1c;background:#fef2f2;border-radius:10px;">Error: ${esc(err.message)}</div>`;
      }
    }
  }

  function cumpleBusqueda(item, query) {
    const terminos = normTexto(query).split(/\s+/).filter(Boolean);
    if (terminos.length === 0) return true;
    const bolsa = normTexto([
      item.codigo,
      item.titulo,
      item.recurso_detalle,
      item.instrucciones,
      item.categoria,
      getCatMeta(item.categoria).label,
      item.prioridad,
      item.tipo_recurrencia,
      item.etiqueta_ciclo_actual
    ].filter(Boolean).join(' '));
    return terminos.every((t) => bolsa.includes(t));
  }

  window.setTabRecordatoriosModal = function (tab) {
    state.tabActiva = tab;
    state.mostrandoFormulario = false;
    state.editandoItem = null;
    renderModalBody();
  };

  window.onBuscarRecordatoriosModal = function (val) {
    state.busqueda = String(val || '');
    const listWrap = document.getElementById('rec-modal-list-wrap');
    if (listWrap) {
      listWrap.innerHTML = renderListaItemsModal();
    }
  };

  function renderListaItemsModal() {
    if (state.tabActiva === 'HISTORIAL') {
      const completados = state.listaCompleta.filter((x) => x.estado === 'COMPLETADO' && cumpleBusqueda(x, state.busqueda));
      const hist = state.historialReciente.filter((h) => {
        if (!state.busqueda) return true;
        return normTexto(`${h.recordatorio_titulo} ${h.accion} ${h.nota} ${h.usuario_nombre}`).includes(normTexto(state.busqueda));
      });
      let html = '';
      if (completados.length > 0) {
        html += `<div style="font-size:0.78rem;font-weight:800;color:#15803d;text-transform:uppercase;margin:4px 0 6px;">Recordatorios Puntuales Completados (${completados.length})</div>`;
        html += completados.map((item) => `
          <div class="rec-item-card completado">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap;">
              <div>
                <div style="font-weight:800;color:#0f172a;">✅ ${esc(item.titulo)}</div>
                ${item.recurso_detalle ? `<div style="font-size:0.8rem;color:#475569;">${esc(item.recurso_detalle)}</div>` : ''}
                <div style="font-size:0.78rem;color:#166534;margin-top:3px;">Cumplido el ${esc(formatearFechaAr(item.ultima_ejecucion_fecha || item.proxima_alerta_fecha))}</div>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button type="button" class="rec-preview-chip" onclick="window.cambiarEstadoRecordatorio(${item.id}, 'ACTIVO')">↺ Reactivar</button>
                <button type="button" class="rec-preview-chip" onclick="window.verHistorialRecordatorio(${item.id})">📜 Log</button>
                <button type="button" class="rec-preview-chip" style="color:#b91c1c;border-color:#fca5a5;" onclick="window.eliminarRecordatorio(${item.id})">🗑️</button>
              </div>
            </div>
          </div>
        `).join('');
      }
      html += `<div style="font-size:0.78rem;font-weight:800;color:#475569;text-transform:uppercase;margin:12px 0 6px;">Últimos Eventos Registrados (${hist.length})</div>`;
      if (hist.length === 0) {
        html += `<div style="color:#64748b;font-size:0.84rem;padding:12px;text-align:center;">Sin movimientos registrados todavía.</div>`;
      } else {
        html += hist.map((h) => `
          <div style="border-bottom:1px solid #f1f5f9;padding:7px 4px;font-size:0.8rem;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div>
              <strong>${esc(h.recordatorio_titulo)}</strong>
              <span style="background:#f1f5f9;color:#334155;padding:1px 6px;border-radius:999px;font-size:0.7rem;font-weight:700;margin-left:5px;">${esc(ACCION_LOG_LABEL[h.accion] || h.accion)}</span>
              ${h.nota ? `<div style="color:#475569;margin-top:2px;">${esc(h.nota)}</div>` : ''}
            </div>
            <div style="color:#64748b;font-size:0.74rem;white-space:nowrap;">${esc(formatearDateTimeAr(h.created_at))}</div>
          </div>
        `).join('');
      }
      return html;
    }

    const filtrados = state.listaCompleta.filter((x) => {
      if (state.tabActiva === 'ACTIVOS' && x.estado !== 'ACTIVO') return false;
      if (state.tabActiva === 'CICLICOS' && (x.tipo_recurrencia !== 'CICLICO' || x.estado === 'COMPLETADO')) return false;
      if (state.tabActiva === 'PUNTUALES' && (x.tipo_recurrencia !== 'PUNTUAL' || x.estado === 'COMPLETADO')) return false;
      if (state.tabActiva === 'PAUSADOS' && x.estado !== 'PAUSADO') return false;
      return cumpleBusqueda(x, state.busqueda);
    });

    if (filtrados.length === 0) {
      return `<div style="padding:26px;text-align:center;color:#64748b;font-size:0.88rem;border:1px dashed #cbd5e1;border-radius:12px;">
        No hay recordatorios en esta vista. Podés crear uno nuevo con <strong>➕ Nuevo Recordatorio</strong>.
      </div>`;
    }

    return filtrados.map((item) => {
      const catMeta = getCatMeta(item.categoria);
      const prioMeta = getPrioMeta(item.prioridad);
      const enVentana = Boolean(item.en_ventana);
      const cardCls = item.estado === 'PAUSADO'
        ? 'pausado'
        : (enVentana ? (item.es_urgente ? 'en-ventana-urgente' : 'en-ventana-preventivo') : '');

      const cicloTxt = item.tipo_recurrencia === 'CICLICO'
        ? `🔁 Cada ${item.intervalo_dias} d${item.umbral_urgente_dias ? ` · Urg. ${item.umbral_urgente_dias} d` : ''}${item.limite_operador_dias ? ` · Lím. ${item.limite_operador_dias} d` : ''}`
        : '📅 Puntual (única vez)';

      let estadoFechaHtml = '';
      if (item.estado === 'PAUSADO') {
        estadoFechaHtml = `<span style="color:#64748b;font-weight:700;">⏸️ Pausado</span> · Próximo guardado: ${esc(formatearFechaAr(item.proxima_alerta_fecha))}`;
      } else if (item.esta_pospuesto) {
        estadoFechaHtml = `<span style="color:#b45309;font-weight:700;">⏳ Pospuesto hasta ${esc(formatearDateTimeAr(item.pospuesto_hasta))}</span>`;
      } else if (enVentana) {
        estadoFechaHtml = `<span style="color:${item.es_urgente ? '#b91c1c' : '#b45309'};font-weight:800;">${item.es_urgente ? '⚠️ URGENTE ACTIVO' : '🔔 ACTIVO EN PIZARRA'}</span>`;
      } else {
        const dFalt = Number(item.dias_faltantes);
        estadoFechaHtml = `Próximo aviso: <strong>${esc(formatearFechaAr(item.proxima_alerta_fecha))}</strong> <span style="color:#0369a1;font-weight:700;">(en ${dFalt} ${dFalt === 1 ? 'día' : 'días'})</span>`;
      }

      return `
        <div class="rec-item-card ${cardCls}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">
            <div style="flex:1;min-width:240px;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:5px;">
                <span class="rec-chip" style="background:${catMeta.badgeBg};color:${catMeta.badgeColor};">${catMeta.icon} ${esc(catMeta.label)}</span>
                <span class="rec-chip" style="background:${prioMeta.bg};color:${prioMeta.color};border:1px solid ${prioMeta.border};">${esc(prioMeta.label)}</span>
                <span class="rec-chip" style="background:#f1f5f9;color:#334155;">${esc(cicloTxt)}</span>
                ${item.etiqueta_ciclo_actual ? `<span class="rec-chip" style="background:#7c2d12;color:#fff7ed;">⚡ ${esc(item.etiqueta_ciclo_actual)}</span>` : ''}
              </div>
              <div style="font-size:0.98rem;font-weight:800;color:#0f172a;">${esc(item.titulo)}</div>
              ${item.recurso_detalle ? `<div style="font-size:0.82rem;font-weight:600;color:#475569;margin-top:2px;">${esc(item.recurso_detalle)}</div>` : ''}
              <div style="font-size:0.8rem;color:#334155;margin-top:5px;">
                ${estadoFechaHtml}
                ${item.ultima_ejecucion_fecha ? ` · Última ref.: ${esc(formatearFechaAr(item.ultima_ejecucion_fecha))}` : ''}
                ${item.limite_referencia_fecha ? ` · Límite ref.: ${esc(formatearFechaAr(item.limite_referencia_fecha))}` : ''}
              </div>
              ${item.instrucciones ? `<div style="font-size:0.78rem;color:#64748b;margin-top:4px;">${esc(item.instrucciones)}</div>` : ''}
            </div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
              ${item.estado === 'ACTIVO' ? `<button type="button" class="rec-op-min-btn ok" style="padding:5px 9px;" onclick="window.confirmarRecordatorioOperativo(${item.id}, false)">${esc(etiquetaBotonConfirmar(item))}</button>` : ''}
              ${item.esta_pospuesto ? `<button type="button" class="rec-preview-chip" onclick="window.reactivarAvisoRecordatorio(${item.id})">🔔 Mostrar hoy</button>` : ''}
              <button type="button" class="rec-preview-chip" onclick="window.abrirFormularioRecordatorio(${item.id})">✏️ Editar</button>
              <button type="button" class="rec-preview-chip" onclick="window.cambiarEstadoRecordatorio(${item.id}, '${item.estado === 'PAUSADO' ? 'ACTIVO' : 'PAUSADO'}')">${item.estado === 'PAUSADO' ? '▶️ Reanudar' : '⏸️ Pausar'}</button>
              <button type="button" class="rec-preview-chip" onclick="window.verHistorialRecordatorio(${item.id})">📜 Historial</button>
              <button type="button" class="rec-preview-chip" style="color:#b91c1c;border-color:#fca5a5;" onclick="window.eliminarRecordatorio(${item.id})" title="Eliminar">🗑️</button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderFormularioHtml() {
    const it = state.editandoItem || {};
    const esEdicion = Boolean(it.id);
    const hoy = state.hoyArt || hoyArtLocalFallback();
    const tipo = it.tipo_recurrencia || 'PUNTUAL';
    const tieneOverrideInicial = Boolean(esEdicion && tipo === 'CICLICO' && it.etiqueta_ciclo_actual);

    return `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #e2e8f0;">
        <h3 style="margin:0;font-size:1.02rem;color:#0f172a;">${esEdicion ? `✏️ Editar: ${esc(it.titulo)}` : '➕ Nuevo Recordatorio / Nota Operativa'}</h3>
        <button type="button" class="rec-preview-chip" onclick="window.cancelarFormularioRecordatorio()">← Volver al listado</button>
      </div>
      <form id="rec-op-form" onsubmit="event.preventDefault(); window.guardarFormularioRecordatorio();">
        <div class="rec-form-type-toggle">
          <button type="button" class="rec-type-option ${tipo === 'CICLICO' ? 'selected' : ''}" id="rec-opt-ciclico" onclick="window.cambiarTipoFormRecordatorio('CICLICO')">
            <div style="font-weight:800;">🔁 Cíclico (recurrente)</div>
            <div style="font-size:0.75rem;color:#64748b;">Al confirmar se reprograma solo cada X días (ej. chip Claro, certificados, mantenimiento).</div>
          </button>
          <button type="button" class="rec-type-option ${tipo === 'PUNTUAL' ? 'selected' : ''}" id="rec-opt-puntual" onclick="window.cambiarTipoFormRecordatorio('PUNTUAL')">
            <div style="font-weight:800;">📅 Puntual (única vez)</div>
            <div style="font-size:0.75rem;color:#64748b;">Avisa en la fecha elegida y, al marcarse cumplido, se cierra en el historial.</div>
          </button>
        </div>
        <input type="hidden" id="rec-f-tipo" value="${esc(tipo)}">

        <div class="rec-form-group">
          <label for="rec-f-titulo">Título / Qué hay que hacer *</label>
          <input id="rec-f-titulo" type="text" required maxlength="160" value="${esc(it.titulo || '')}" placeholder="Ej: Renovar certificado ARCA / Recargar chip Claro / Comprar cinta zebra">
        </div>

        <div class="rec-form-grid">
          <div class="rec-form-group">
            <label for="rec-f-recurso">Recurso / Línea / Referencia</label>
            <input id="rec-f-recurso" type="text" maxlength="220" value="${esc(it.recurso_detalle || '')}" placeholder="Ej: +54 9 221 536-1147 o dominio lamdaser.com">
          </div>
          <div class="rec-form-grid" style="gap:8px;">
            <div class="rec-form-group">
              <label for="rec-f-categoria">Categoría</label>
              <select id="rec-f-categoria">
                <option value="OPERATIVO" ${it.categoria === 'OPERATIVO' || !it.categoria ? 'selected' : ''}>📌 Nota Operativa</option>
                <option value="INFRAESTRUCTURA" ${it.categoria === 'INFRAESTRUCTURA' ? 'selected' : ''}>📡 Infraestructura</option>
                <option value="FISCAL_ADMIN" ${it.categoria === 'FISCAL_ADMIN' ? 'selected' : ''}>🧾 Fiscal / Admin</option>
                <option value="DEPOSITO_EQUIPO" ${it.categoria === 'DEPOSITO_EQUIPO' ? 'selected' : ''}>🛠️ Depósito / Equipo</option>
              </select>
            </div>
            <div class="rec-form-group">
              <label for="rec-f-prioridad">Prioridad</label>
              <select id="rec-f-prioridad">
                <option value="CRITICA" ${it.prioridad === 'CRITICA' ? 'selected' : ''}>🔴 Crítica</option>
                <option value="ALTA" ${it.prioridad === 'ALTA' || !it.prioridad ? 'selected' : ''}>🟠 Alta</option>
                <option value="NORMAL" ${it.prioridad === 'NORMAL' ? 'selected' : ''}>⚪ Normal</option>
              </select>
            </div>
          </div>
        </div>

        <div id="rec-bloque-ciclico" style="display:${tipo === 'CICLICO' ? 'block' : 'none'};background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:12px;margin-bottom:10px;">
          <div class="rec-form-grid">
            <div class="rec-form-group">
              <label for="rec-f-ultima">Fecha base / Última realización *</label>
              <input id="rec-f-ultima" type="date" value="${esc(it.ultima_ejecucion_fecha || hoy)}" oninput="window.actualizarPreviaFormRecOp()">
            </div>
            <div class="rec-form-group">
              <label for="rec-f-intervalo">Avisar cada (días) *</label>
              <input id="rec-f-intervalo" type="number" min="1" max="3650" value="${esc(it.intervalo_dias || 120)}" oninput="window.actualizarPreviaFormRecOp()">
            </div>
            <div class="rec-form-group">
              <label for="rec-f-umbral-urg">Escalar a Urgente a los (días, opc.)</label>
              <input id="rec-f-umbral-urg" type="number" min="1" max="3650" value="${esc(it.umbral_urgente_dias || '')}" placeholder="Ej: 150" oninput="window.actualizarPreviaFormRecOp()">
            </div>
            <div class="rec-form-group">
              <label for="rec-f-limite-dias">Límite de referencia a los (días, opc.)</label>
              <input id="rec-f-limite-dias" type="number" min="1" max="3650" value="${esc(it.limite_operador_dias || '')}" placeholder="Ej: 180" oninput="window.actualizarPreviaFormRecOp()">
            </div>
          </div>
          <label style="display:flex;align-items:center;gap:7px;font-size:0.79rem;font-weight:700;color:#92400e;margin:4px 0 8px;cursor:pointer;">
            <input type="checkbox" id="rec-f-override-check" ${tieneOverrideInicial ? 'checked' : ''} onchange="window.toggleOverrideInicialRecOp()">
            Definir una fecha especial para el primer aviso (ej. ventana inicial corta antes del ciclo regular)
          </label>
          <div id="rec-f-override-box" style="display:${tieneOverrideInicial ? 'block' : 'none'};background:#fff;border:1px solid #fcd34d;border-radius:8px;padding:10px;">
            <div class="rec-form-grid">
              <div class="rec-form-group">
                <label for="rec-f-prox-override">Primer aviso en Pizarra</label>
                <input id="rec-f-prox-override" type="date" value="${esc(it.proxima_alerta_fecha || '')}">
              </div>
              <div class="rec-form-group">
                <label for="rec-f-urg-override">Urgente desde (opc.)</label>
                <input id="rec-f-urg-override" type="date" value="${esc(it.urgente_desde_fecha || '')}">
              </div>
              <div class="rec-form-group">
                <label for="rec-f-lim-override">Límite de referencia (opc.)</label>
                <input id="rec-f-lim-override" type="date" value="${esc(it.limite_referencia_fecha || '')}">
              </div>
              <div class="rec-form-group">
                <label for="rec-f-etiqueta-ciclo">Etiqueta ciclo especial (se borra al confirmar)</label>
                <input id="rec-f-etiqueta-ciclo" type="text" maxlength="160" value="${esc(it.etiqueta_ciclo_actual || '')}" placeholder="Ej: Primera recarga paga pendiente">
              </div>
            </div>
          </div>
          <div id="rec-f-previa-ciclo" style="font-size:0.78rem;color:#78350f;margin-top:6px;"></div>
        </div>

        <div id="rec-bloque-puntual" style="display:${tipo === 'PUNTUAL' ? 'block' : 'none'};background:#faf5ff;border:1px solid #e9d5ff;border-radius:10px;padding:12px;margin-bottom:10px;">
          <div class="rec-form-grid">
            <div class="rec-form-group">
              <label for="rec-f-fecha-puntual">Fecha en que debe aparecer en Pizarra *</label>
              <input id="rec-f-fecha-puntual" type="date" value="${esc(it.proxima_alerta_fecha || hoy)}">
            </div>
            <div class="rec-form-group">
              <label for="rec-f-urg-puntual">Escalar a Urgente desde (opc.)</label>
              <input id="rec-f-urg-puntual" type="date" value="${esc(it.urgente_desde_fecha || '')}">
            </div>
          </div>
        </div>

        <div class="rec-form-group">
          <label for="rec-f-instrucciones">Instrucciones / Notas</label>
          <textarea id="rec-f-instrucciones" rows="2" maxlength="2000" placeholder="Detalle práctico de cómo resolverlo o dónde encontrar la información...">${esc(it.instrucciones || '')}</textarea>
        </div>

        <div style="display:flex;justify-content:flex-end;gap:8px;padding-top:10px;border-top:1px solid #e2e8f0;">
          <button type="button" class="rec-op-btn-sec" onclick="window.cancelarFormularioRecordatorio()">Cancelar</button>
          <button type="submit" class="rec-op-btn-ok">💾 ${esEdicion ? 'Guardar cambios' : 'Crear Recordatorio'}</button>
        </div>
      </form>
    `;
  }

  function renderModalBody() {
    const body = document.getElementById('rec-modal-body');
    const btnNuevo = document.getElementById('rec-btn-nuevo');
    if (!body) return;
    if (btnNuevo) btnNuevo.style.display = state.mostrandoFormulario ? 'none' : 'inline-flex';

    if (state.mostrandoFormulario) {
      body.innerHTML = renderFormularioHtml();
      window.actualizarPreviaFormRecOp();
      return;
    }

    const previewActivo = Boolean(window.__pizarraRecOpPreview);
    const tabs = [
      { id: 'ACTIVOS', label: `Activos (${state.listaCompleta.filter((x) => x.estado === 'ACTIVO').length})` },
      { id: 'CICLICOS', label: `🔁 Cíclicos (${state.listaCompleta.filter((x) => x.tipo_recurrencia === 'CICLICO' && x.estado !== 'COMPLETADO').length})` },
      { id: 'PUNTUALES', label: `📅 Puntuales (${state.listaCompleta.filter((x) => x.tipo_recurrencia === 'PUNTUAL' && x.estado !== 'COMPLETADO').length})` },
      { id: 'PAUSADOS', label: `⏸️ Pausados (${state.listaCompleta.filter((x) => x.estado === 'PAUSADO').length})` },
      { id: 'HISTORIAL', label: '📜 Historial / Completados' }
    ];

    body.innerHTML = `
      <div class="rec-preview-bar">
        <span style="font-weight:800;">🧪 Vista previa en Pizarra (sin afectar datos):</span>
        <button type="button" class="rec-preview-chip" onclick="window.activarVistaPreviaRecordatorio('PREVENTIVO')">Probar Preventivo</button>
        <button type="button" class="rec-preview-chip" onclick="window.activarVistaPreviaRecordatorio('URGENTE')">Probar Urgente</button>
        <button type="button" class="rec-preview-chip" onclick="window.activarVistaPreviaRecordatorio('POSPUESTO')">Probar Pospuesto</button>
        ${previewActivo ? `<button type="button" class="rec-preview-chip" style="background:#1e293b;color:#fff;border-color:#1e293b;" onclick="window.salirVistaPreviaRecordatorios(); window.setTabRecordatoriosModal('${esc(state.tabActiva)}');">✕ Salir de vista previa</button>` : ''}
      </div>

      <div class="rec-modal-toolbar">
        <input type="text" id="rec-modal-search" value="${esc(state.busqueda)}" oninput="window.onBuscarRecordatoriosModal(this.value)" placeholder="🔍 Buscar por título, línea, recurso, categoría o nota..." style="flex:1;min-width:220px;padding:7px 11px;border-radius:8px;border:1px solid #cbd5e1;font-size:0.86rem;" autocomplete="off">
      </div>

      <div class="rec-modal-tabs">
        ${tabs.map((t) => `<button type="button" class="rec-modal-tab ${state.tabActiva === t.id ? 'active' : ''}" onclick="window.setTabRecordatoriosModal('${t.id}')">${t.label}</button>`).join('')}
      </div>

      <div id="rec-modal-list-wrap">${renderListaItemsModal()}</div>
    `;
  }

  window.abrirFormularioRecordatorio = function (id = null) {
    if (id) {
      state.editandoItem = state.listaCompleta.find((x) => Number(x.id) === Number(id)) || null;
    } else {
      state.editandoItem = null;
    }
    state.mostrandoFormulario = true;
    renderModalBody();
  };

  window.cancelarFormularioRecordatorio = function () {
    state.mostrandoFormulario = false;
    state.editandoItem = null;
    renderModalBody();
  };

  window.cambiarTipoFormRecordatorio = function (nuevoTipo) {
    const inp = document.getElementById('rec-f-tipo');
    const bCic = document.getElementById('rec-bloque-ciclico');
    const bPun = document.getElementById('rec-bloque-puntual');
    const optC = document.getElementById('rec-opt-ciclico');
    const optP = document.getElementById('rec-opt-puntual');
    if (inp) inp.value = nuevoTipo;
    if (bCic) bCic.style.display = nuevoTipo === 'CICLICO' ? 'block' : 'none';
    if (bPun) bPun.style.display = nuevoTipo === 'PUNTUAL' ? 'block' : 'none';
    if (optC) optC.classList.toggle('selected', nuevoTipo === 'CICLICO');
    if (optP) optP.classList.toggle('selected', nuevoTipo === 'PUNTUAL');
    window.actualizarPreviaFormRecOp();
  };

  window.toggleOverrideInicialRecOp = function () {
    const chk = document.getElementById('rec-f-override-check');
    const box = document.getElementById('rec-f-override-box');
    if (box) box.style.display = chk && chk.checked ? 'block' : 'none';
    window.actualizarPreviaFormRecOp();
  };

  window.actualizarPreviaFormRecOp = function () {
    const box = document.getElementById('rec-f-previa-ciclo');
    if (!box) return;
    const tipo = document.getElementById('rec-f-tipo')?.value || 'PUNTUAL';
    if (tipo !== 'CICLICO') { box.innerHTML = ''; return; }
    const ultima = document.getElementById('rec-f-ultima')?.value;
    const intervalo = parseInt(document.getElementById('rec-f-intervalo')?.value || '0', 10);
    const urgD = parseInt(document.getElementById('rec-f-umbral-urg')?.value || '0', 10);
    const limD = parseInt(document.getElementById('rec-f-limite-dias')?.value || '0', 10);
    const overrideChk = Boolean(document.getElementById('rec-f-override-check')?.checked);
    if (!ultima || !intervalo || intervalo < 1) { box.innerHTML = ''; return; }
    const partes = [`Ciclo regular: aviso el <strong>${formatearFechaAr(sumarDiasYmd(ultima, intervalo))}</strong>`];
    if (urgD > 0) partes.push(`urgente el <strong>${formatearFechaAr(sumarDiasYmd(ultima, urgD))}</strong>`);
    if (limD > 0) partes.push(`límite el <strong>${formatearFechaAr(sumarDiasYmd(ultima, limD))}</strong>`);
    box.innerHTML = `${overrideChk ? '⚡ Con fecha especial activa para el primer aviso. Al confirmar pasará al ' : ''}${partes.join(' · ')}.`;
  };

  window.guardarFormularioRecordatorio = async function () {
    const tipo = document.getElementById('rec-f-tipo')?.value || 'PUNTUAL';
    const titulo = document.getElementById('rec-f-titulo')?.value?.trim() || '';
    if (!titulo) {
      Swal.fire('Falta título', 'Indicá qué hay que recordar.', 'warning');
      return;
    }

    const payload = {
      titulo,
      recurso_detalle: document.getElementById('rec-f-recurso')?.value?.trim() || null,
      categoria: document.getElementById('rec-f-categoria')?.value || 'OPERATIVO',
      prioridad: document.getElementById('rec-f-prioridad')?.value || 'ALTA',
      tipo_recurrencia: tipo,
      instrucciones: document.getElementById('rec-f-instrucciones')?.value?.trim() || null
    };

    if (tipo === 'CICLICO') {
      payload.ultima_ejecucion_fecha = document.getElementById('rec-f-ultima')?.value || null;
      payload.intervalo_dias = document.getElementById('rec-f-intervalo')?.value || null;
      payload.umbral_urgente_dias = document.getElementById('rec-f-umbral-urg')?.value || null;
      payload.limite_operador_dias = document.getElementById('rec-f-limite-dias')?.value || null;
      const override = Boolean(document.getElementById('rec-f-override-check')?.checked);
      if (override) {
        payload.proxima_alerta_fecha = document.getElementById('rec-f-prox-override')?.value || null;
        payload.urgente_desde_fecha = document.getElementById('rec-f-urg-override')?.value || null;
        payload.limite_referencia_fecha = document.getElementById('rec-f-lim-override')?.value || null;
        payload.etiqueta_ciclo_actual = document.getElementById('rec-f-etiqueta-ciclo')?.value?.trim() || null;
      } else if (state.editandoItem?.id) {
        payload.proxima_alerta_fecha = null;
        payload.urgente_desde_fecha = null;
        payload.limite_referencia_fecha = null;
        payload.etiqueta_ciclo_actual = null;
      }
    } else {
      payload.proxima_alerta_fecha = document.getElementById('rec-f-fecha-puntual')?.value || '';
      payload.urgente_desde_fecha = document.getElementById('rec-f-urg-puntual')?.value || null;
    }

    const esEdicion = Boolean(state.editandoItem?.id);
    const url = esEdicion
      ? `/api/sistema/recordatorios-operativos/${Number(state.editandoItem.id)}`
      : '/api/sistema/recordatorios-operativos';
    const method = esEdicion ? 'PUT' : 'POST';

    try {
      const r = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo guardar.');

      state.mostrandoFormulario = false;
      state.editandoItem = null;
      await Promise.all([cargarDatosModal(), window.consultarRecordatoriosOperativosPizarra()]);
      renderSlotPizarraEnVivo();
      Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'success',
        title: esEdicion ? 'Recordatorio actualizado' : 'Recordatorio creado',
        showConfirmButton: false,
        timer: 2200
      });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  window.cambiarEstadoRecordatorio = async function (id, nuevoEstado) {
    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(id)}/estado`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ estado: nuevoEstado })
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo actualizar estado.');
      await Promise.all([cargarDatosModal(), window.consultarRecordatoriosOperativosPizarra()]);
      renderSlotPizarraEnVivo();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  window.verHistorialRecordatorio = async function (id) {
    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(id)}/historial`);
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo cargar historial.');
      const hist = Array.isArray(json.historial) ? json.historial : [];
      const rows = hist.length > 0
        ? hist.map((h) => `
          <div style="border-bottom:1px solid #e2e8f0;padding:7px 2px;font-size:0.82rem;text-align:left;">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <strong>${esc(ACCION_LOG_LABEL[h.accion] || h.accion)}</strong>
              <span style="color:#64748b;font-size:0.75rem;">${esc(formatearDateTimeAr(h.created_at))}</span>
            </div>
            ${h.fecha_efectiva ? `<div style="color:#334155;">Fecha efectiva: <strong>${esc(formatearFechaAr(h.fecha_efectiva))}</strong>${h.proxima_alerta_resultante ? ` → Próximo aviso: <strong>${esc(formatearFechaAr(h.proxima_alerta_resultante))}</strong>` : ''}</div>` : ''}
            ${h.pospuesto_hasta_resultante ? `<div style="color:#92400e;">Pospuesto hasta: <strong>${esc(formatearDateTimeAr(h.pospuesto_hasta_resultante))}</strong></div>` : ''}
            ${h.nota ? `<div style="color:#475569;margin-top:2px;">${esc(h.nota)}</div>` : ''}
          </div>
        `).join('')
        : '<div style="padding:14px;color:#64748b;">Sin eventos registrados todavía.</div>';

      Swal.fire({
        title: `📜 Historial — ${esc(json.item?.titulo || '')}`,
        html: `<div style="max-height:55vh;overflow-y:auto;">${rows}</div>`,
        width: 580,
        confirmButtonText: 'Cerrar'
      });
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };

  window.eliminarRecordatorio = async function (id) {
    const item = state.listaCompleta.find((x) => Number(x.id) === Number(id));
    if (!item) return;
    const esCritico = item.prioridad === 'CRITICA';

    const rConf = await Swal.fire({
      title: esCritico ? '⚠️ Eliminar resguardo CRÍTICO' : '¿Eliminar recordatorio?',
      html: esCritico
        ? `<div style="text-align:left;font-size:0.88rem;color:#991b1b;">
             Estás por eliminar definitivamente <strong>${esc(item.titulo)}</strong>, marcado como <strong>Crítico</strong>.<br><br>
             Si solo querés silenciarlo temporalmente, conviene usar <strong>Pausar</strong> en su lugar.
           </div>`
        : `Se eliminará <strong>${esc(item.titulo)}</strong> y su historial.`,
      icon: esCritico ? 'warning' : 'question',
      showCancelButton: true,
      confirmButtonText: esCritico ? 'Sí, eliminar definitivamente' : 'Eliminar',
      cancelButtonText: 'Cancelar',
      confirmButtonColor: '#dc2626'
    });
    if (!rConf.isConfirmed) return;

    try {
      const r = await fetch(`/api/sistema/recordatorios-operativos/${Number(id)}`, { method: 'DELETE' });
      const json = await r.json().catch(() => ({}));
      if (!r.ok || !json.success) throw new Error(json.error || 'No se pudo eliminar.');
      await Promise.all([cargarDatosModal(), window.consultarRecordatoriosOperativosPizarra()]);
      renderSlotPizarraEnVivo();
    } catch (err) {
      Swal.fire('Error', err.message, 'error');
    }
  };
})();
