import React from 'react';

const CHUNK_RELOAD_KEY = 'b2b_chunk_reload_ts';
const CHUNK_RELOAD_WINDOW_MS = 15000;

function esErrorDeChunkDesactualizado(error) {
  const msg = String(error?.message || error || '');
  const name = String(error?.name || '');
  return (
    name === 'ChunkLoadError' ||
    msg.includes('Failed to fetch dynamically imported module') ||
    msg.includes('Importing a module script failed') ||
    msg.includes('ChunkLoadError')
  );
}

export default class PortalErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: String(error?.message || 'Error inesperado al renderizar la vista.')
    };
  }

  componentDidCatch(error, info) {
    console.error('🛡️ [PortalErrorBoundary] Error capturado:', error, info?.componentStack || '');

    if (esErrorDeChunkDesactualizado(error)) {
      try {
        const lastReloadRaw = sessionStorage.getItem(CHUNK_RELOAD_KEY);
        const lastReloadTs = lastReloadRaw ? Number(lastReloadRaw) : 0;
        const now = Date.now();
        if (!Number.isFinite(lastReloadTs) || now - lastReloadTs > CHUNK_RELOAD_WINDOW_MS) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
          window.location.reload();
        }
      } catch {
        // Ignorar errores de sessionStorage y mostrar UI de recuperación
      }
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleVolverInicio = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof this.props.onGoHome === 'function') {
      this.props.onGoHome();
    } else {
      window.location.hash = '';
      window.location.pathname = '/';
    }
  };

  handleRecargar = () => {
    window.location.reload();
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        role="alert"
        style={{
          minHeight: '55vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '2rem 1rem'
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: '460px',
            background: 'rgba(15, 23, 42, 0.92)',
            border: '1px solid rgba(255, 255, 255, 0.12)',
            borderRadius: '16px',
            padding: '2rem 1.75rem',
            boxShadow: '0 20px 50px rgba(0, 0, 0, 0.55)',
            textAlign: 'center',
            color: '#f8fafc',
            backdropFilter: 'blur(12px)'
          }}
        >
          <div style={{ fontSize: '2.2rem', marginBottom: '0.75rem', lineHeight: 1 }}>⚠️</div>
          <h2 style={{ margin: '0 0 0.55rem 0', fontSize: '1.25rem', fontWeight: 800, color: '#f8fafc' }}>
            Hubo un inconveniente al mostrar esta sección
          </h2>
          <p style={{ margin: '0 0 1.25rem 0', fontSize: '0.9rem', color: '#cbd5e1', lineHeight: 1.5 }}>
            No te preocupes: tus datos y pedidos están resguardados. Podés volver al inicio o recargar el portal para continuar.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.65rem', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={this.handleVolverInicio}
              style={{
                background: 'linear-gradient(135deg, #8e4785 0%, #6d28d9 100%)',
                color: '#ffffff',
                border: 'none',
                borderRadius: '10px',
                padding: '0.68rem 1.15rem',
                fontWeight: 700,
                fontSize: '0.88rem',
                cursor: 'pointer'
              }}
            >
              Volver al Inicio
            </button>
            <button
              type="button"
              onClick={this.handleRecargar}
              style={{
                background: 'rgba(255, 255, 255, 0.06)',
                color: '#f8fafc',
                border: '1px solid rgba(255, 255, 255, 0.16)',
                borderRadius: '10px',
                padding: '0.68rem 1.15rem',
                fontWeight: 700,
                fontSize: '0.88rem',
                cursor: 'pointer'
              }}
            >
              Recargar Portal
            </button>
          </div>
        </div>
      </div>
    );
  }
}
